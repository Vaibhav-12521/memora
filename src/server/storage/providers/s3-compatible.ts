import {
  AbortMultipartUploadCommand,
  CompleteMultipartUploadCommand,
  CreateMultipartUploadCommand,
  DeleteObjectCommand,
  GetObjectCommand,
  HeadBucketCommand,
  HeadObjectCommand,
  ListPartsCommand,
  PutObjectCommand,
  S3Client,
  S3ServiceException,
  UploadPartCommand,
} from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import { hexToBase64, isSha256Hex } from "../checksum";
import { assertCapability, codeFromHttpStatus, redact, StorageError } from "../errors";
import type {
  ByteRange,
  CreateMultipartInput,
  HealthStatus,
  MultipartUploadRef,
  ObjectBody,
  ObjectInfo,
  ProviderCapabilities,
  PutObjectInput,
  PutObjectResult,
  SignedDownloadOptions,
  SignedUploadOptions,
  SignedUrl,
  StorageProvider,
  UploadedPart,
} from "../types";

export interface S3CompatibleOptions {
  kind: string;
  /** Short name used in error messages, e.g. "R2", "B2". */
  label: string;
  endpoint: string;
  region: string;
  bucket: string;
  credentials: { accessKeyId: string; secretAccessKey: string };
  capabilities: ProviderCapabilities;
  forcePathStyle?: boolean;
}

/**
 * Shared implementation for any S3-compatible object store (Cloudflare R2,
 * Backblaze B2, JioCloud Enterprise, Wasabi, MinIO...). Behaviour that differs
 * between services is driven by `capabilities`, not by vendor checks:
 *  - conditionalWrite=false → existence is checked with HEAD before writing
 *  - serverChecksumSha256=false → no x-amz-checksum-sha256 is sent; the SHA-256 is
 *    still stored in metadata and verified after upload.
 */
export class S3CompatibleProvider implements StorageProvider {
  readonly kind: string;
  readonly capabilities: ProviderCapabilities;
  protected client: S3Client;
  protected bucket: string;
  private label: string;

  constructor(readonly id: string, opts: S3CompatibleOptions) {
    this.kind = opts.kind;
    this.label = opts.label;
    this.capabilities = opts.capabilities;
    this.bucket = opts.bucket;
    this.client = new S3Client({
      region: opts.region,
      endpoint: opts.endpoint,
      credentials: opts.credentials,
      forcePathStyle: opts.forcePathStyle,
      // Only send checksums we ask for explicitly; several S3-compatible services
      // reject the SDK's newer default checksum headers.
      requestChecksumCalculation: "WHEN_REQUIRED",
      responseChecksumValidation: "WHEN_REQUIRED",
      maxAttempts: 1, // the router owns retries
    });
  }

  protected mapError(err: unknown, what: string): StorageError {
    if (err instanceof StorageError) return err;
    const status = err instanceof S3ServiceException ? err.$metadata?.httpStatusCode : undefined;
    const name = err instanceof Error ? err.name : "Error";
    let code = codeFromHttpStatus(status);
    if (name === "PreconditionFailed") code = "CONFLICT";
    if (name === "NoSuchKey" || name === "NotFound" || name === "NoSuchUpload") code = "NOT_FOUND";
    if (name === "NoSuchBucket") code = "NOT_CONFIGURED";
    if (name === "BadDigest" || name === "XAmzContentChecksumMismatch" || name === "InvalidDigest") code = "CHECKSUM_MISMATCH";
    if (name === "InvalidAccessKeyId" || name === "SignatureDoesNotMatch" || name === "AccessDenied") code = "AUTH";
    const detail = err instanceof Error ? redact(err.message).slice(0, 200) : "";
    return new StorageError(code, `${this.label} ${what} failed (${name}${status ? ` ${status}` : ""})${detail ? `: ${detail}` : ""}`, {
      providerId: this.id,
      status,
      cause: err,
    });
  }

  private expiry(seconds: number): string {
    return new Date(Date.now() + seconds * 1000).toISOString();
  }

  async healthCheck(): Promise<HealthStatus> {
    const started = Date.now();
    try {
      await this.client.send(new HeadBucketCommand({ Bucket: this.bucket }));
      return { healthy: true, latencyMs: Date.now() - started, checkedAt: new Date().toISOString(), message: "bucket reachable" };
    } catch (err) {
      const e = this.mapError(err, "health check");
      return { healthy: false, latencyMs: Date.now() - started, checkedAt: new Date().toISOString(), message: `${e.code}: ${e.message}` };
    }
  }

  async putObject(input: PutObjectInput): Promise<PutObjectResult> {
    if (!isSha256Hex(input.sha256)) throw new StorageError("INVALID", "sha256 must be 64 lowercase hex chars", { providerId: this.id });
    const ifNotExists = input.ifNotExists !== false;
    if (ifNotExists && !this.capabilities.conditionalWrite && (await this.headObject(input.key))) {
      // Best effort without server-side conditional writes. Keys are unique per media id,
      // so two writers racing on the same key would be uploading the same file.
      throw new StorageError("CONFLICT", "object exists", { providerId: this.id });
    }
    try {
      const res = await this.client.send(
        new PutObjectCommand({
          Bucket: this.bucket,
          Key: input.key,
          Body: input.body,
          ContentLength: input.body.byteLength,
          ContentType: input.contentType,
          ChecksumSHA256: this.capabilities.serverChecksumSha256 ? hexToBase64(input.sha256) : undefined,
          Metadata: { ...input.metadata, sha256: input.sha256 },
          IfNoneMatch: ifNotExists && this.capabilities.conditionalWrite ? "*" : undefined,
        }),
      );
      return { key: input.key, etag: res.ETag, sizeBytes: input.body.byteLength };
    } catch (err) {
      const e = this.mapError(err, "put");
      if (e.status === 400 && /checksum|digest/i.test(e.message)) {
        throw new StorageError("CHECKSUM_MISMATCH", e.message, { providerId: this.id, cause: err });
      }
      throw e;
    }
  }

  async headObject(key: string): Promise<ObjectInfo | null> {
    try {
      const res = await this.client.send(
        new HeadObjectCommand({
          Bucket: this.bucket,
          Key: key,
          ChecksumMode: this.capabilities.serverChecksumSha256 ? "ENABLED" : undefined,
        }),
      );
      const metadata = res.Metadata ?? {};
      const fromChecksum =
        res.ChecksumSHA256 && !res.ChecksumSHA256.includes("-")
          ? Buffer.from(res.ChecksumSHA256, "base64").toString("hex")
          : undefined;
      return {
        key,
        sizeBytes: res.ContentLength ?? 0,
        contentType: res.ContentType,
        etag: res.ETag,
        lastModified: res.LastModified?.toISOString(),
        sha256: metadata.sha256 ?? fromChecksum,
        metadata,
      };
    } catch (err) {
      const e = this.mapError(err, "head");
      if (e.code === "NOT_FOUND") return null;
      throw e;
    }
  }

  async getObject(key: string, range?: ByteRange): Promise<ObjectBody> {
    try {
      const res = await this.client.send(
        new GetObjectCommand({
          Bucket: this.bucket,
          Key: key,
          Range: range ? `bytes=${range.start}-${range.end ?? ""}` : undefined,
        }),
      );
      if (!res.Body) throw new StorageError("UNKNOWN", "empty body", { providerId: this.id });
      return {
        info: {
          key,
          sizeBytes: res.ContentLength ?? 0,
          contentType: res.ContentType,
          etag: res.ETag,
          lastModified: res.LastModified?.toISOString(),
          sha256: res.Metadata?.sha256,
          metadata: res.Metadata ?? {},
        },
        body: res.Body.transformToWebStream() as ReadableStream<Uint8Array>,
      };
    } catch (err) {
      throw this.mapError(err, "get");
    }
  }

  async deleteObject(key: string): Promise<void> {
    try {
      await this.client.send(new DeleteObjectCommand({ Bucket: this.bucket, Key: key }));
    } catch (err) {
      const e = this.mapError(err, "delete");
      if (e.code !== "NOT_FOUND") throw e;
    }
  }

  async createSignedDownloadUrl(key: string, opts: SignedDownloadOptions): Promise<SignedUrl> {
    const disposition = opts.downloadFilename
      ? `attachment; filename*=UTF-8''${encodeURIComponent(opts.downloadFilename)}`
      : undefined;
    try {
      const url = await getSignedUrl(
        this.client,
        new GetObjectCommand({ Bucket: this.bucket, Key: key, ResponseContentDisposition: disposition }),
        { expiresIn: opts.expiresInSeconds },
      );
      return { url, method: "GET", headers: {}, expiresAt: this.expiry(opts.expiresInSeconds) };
    } catch (err) {
      throw this.mapError(err, "sign download");
    }
  }

  /**
   * Browser PUTs straight to storage. With server checksum support and a `sha256`,
   * the client must send `x-amz-checksum-sha256`, and storage rejects a body that doesn't match.
   */
  async createSignedUploadUrl(key: string, opts: SignedUploadOptions & { sha256?: string }): Promise<SignedUrl> {
    assertCapability(this, "signedSingleUpload");
    const headers: Record<string, string> = { "Content-Type": opts.contentType };
    const checksum = opts.sha256 && this.capabilities.serverChecksumSha256 ? hexToBase64(opts.sha256) : undefined;
    const conditional = this.capabilities.conditionalWrite;
    if (checksum) headers["x-amz-checksum-sha256"] = checksum;
    if (conditional) headers["If-None-Match"] = "*";
    try {
      const url = await getSignedUrl(
        this.client,
        new PutObjectCommand({
          Bucket: this.bucket,
          Key: key,
          ContentType: opts.contentType,
          ContentLength: opts.contentLength,
          ChecksumSHA256: checksum,
          IfNoneMatch: conditional ? "*" : undefined,
        }),
        {
          expiresIn: opts.expiresInSeconds,
          unhoistableHeaders: new Set(["x-amz-checksum-sha256", "if-none-match"]),
        },
      );
      return { url, method: "PUT", headers, expiresAt: this.expiry(opts.expiresInSeconds) };
    } catch (err) {
      throw this.mapError(err, "sign upload");
    }
  }

  async createMultipartUpload(input: CreateMultipartInput): Promise<MultipartUploadRef> {
    try {
      const res = await this.client.send(
        new CreateMultipartUploadCommand({ Bucket: this.bucket, Key: input.key, ContentType: input.contentType, Metadata: input.metadata }),
      );
      if (!res.UploadId) throw new StorageError("UNKNOWN", "no upload id returned", { providerId: this.id });
      return { key: input.key, uploadId: res.UploadId };
    } catch (err) {
      throw this.mapError(err, "create multipart");
    }
  }

  async uploadPart(ref: MultipartUploadRef, partNumber: number, body: Uint8Array): Promise<UploadedPart> {
    try {
      const res = await this.client.send(
        new UploadPartCommand({
          Bucket: this.bucket,
          Key: ref.key,
          UploadId: ref.uploadId,
          PartNumber: partNumber,
          Body: body,
          ContentLength: body.byteLength,
        }),
      );
      if (!res.ETag) throw new StorageError("UNKNOWN", "no etag returned for part", { providerId: this.id });
      return { partNumber, etag: res.ETag, sizeBytes: body.byteLength };
    } catch (err) {
      throw this.mapError(err, "upload part");
    }
  }

  async createSignedPartUrl(
    ref: MultipartUploadRef,
    partNumber: number,
    opts: { expiresInSeconds: number; contentLength: number },
  ): Promise<SignedUrl> {
    assertCapability(this, "signedPartUpload");
    try {
      const url = await getSignedUrl(
        this.client,
        new UploadPartCommand({
          Bucket: this.bucket,
          Key: ref.key,
          UploadId: ref.uploadId,
          PartNumber: partNumber,
          ContentLength: opts.contentLength,
        }),
        { expiresIn: opts.expiresInSeconds },
      );
      return { url, method: "PUT", headers: {}, expiresAt: this.expiry(opts.expiresInSeconds) };
    } catch (err) {
      throw this.mapError(err, "sign part");
    }
  }

  async listParts(ref: MultipartUploadRef): Promise<UploadedPart[]> {
    const parts: UploadedPart[] = [];
    let marker: string | undefined;
    try {
      do {
        const res = await this.client.send(
          new ListPartsCommand({ Bucket: this.bucket, Key: ref.key, UploadId: ref.uploadId, PartNumberMarker: marker }),
        );
        for (const p of res.Parts ?? []) {
          if (p.PartNumber && p.ETag) parts.push({ partNumber: p.PartNumber, etag: p.ETag, sizeBytes: p.Size });
        }
        marker = res.IsTruncated ? res.NextPartNumberMarker : undefined;
      } while (marker);
      return parts;
    } catch (err) {
      throw this.mapError(err, "list parts");
    }
  }

  async completeMultipartUpload(ref: MultipartUploadRef, parts: UploadedPart[]): Promise<PutObjectResult> {
    const sorted = [...parts].sort((a, b) => a.partNumber - b.partNumber);
    try {
      const res = await this.client.send(
        new CompleteMultipartUploadCommand({
          Bucket: this.bucket,
          Key: ref.key,
          UploadId: ref.uploadId,
          MultipartUpload: { Parts: sorted.map((p) => ({ PartNumber: p.partNumber, ETag: p.etag })) },
        }),
      );
      const head = await this.headObject(ref.key);
      return { key: ref.key, etag: res.ETag, sizeBytes: head?.sizeBytes ?? 0 };
    } catch (err) {
      throw this.mapError(err, "complete multipart");
    }
  }

  async abortMultipartUpload(ref: MultipartUploadRef): Promise<void> {
    try {
      await this.client.send(new AbortMultipartUploadCommand({ Bucket: this.bucket, Key: ref.key, UploadId: ref.uploadId }));
    } catch (err) {
      const e = this.mapError(err, "abort multipart");
      if (e.code !== "NOT_FOUND") throw e;
    }
  }
}
