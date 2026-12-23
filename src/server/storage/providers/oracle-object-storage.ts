import { Readable } from "node:stream";
import * as common from "oci-common";
import * as os from "oci-objectstorage";
import { z } from "zod";
import { hexToBase64, isSha256Hex } from "../checksum";
import { assertCapability, codeFromHttpStatus, redact, StorageError } from "../errors";
import { envPrefix, requireEnv, type ProviderKindDefinition } from "../registry";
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
  UsageReport,
} from "../types";

const GiB = 1024 ** 3;
const MiB = 1024 ** 2;

/**
 * Limits from OCI Object Storage documentation.
 * Browser multipart via signed URLs is not offered here: OCI uses pre-authenticated
 * requests (PARs) rather than per-part presigning. PAR-based multipart is planned.
 */
export const OCI_CAPABILITIES: ProviderCapabilities = {
  multipartUpload: true,
  resumableUpload: true,
  signedSingleUpload: true, // object-scoped write PAR
  signedPartUpload: false,
  signedDownload: true, // object-scoped read PAR
  rangeReads: true,
  conditionalWrite: true,
  serverChecksumSha256: true,
  usageReporting: true, // GetBucket approximateSize / approximateCount
  maxObjectSizeBytes: 10 * 1024 * GiB,
  minPartSizeBytes: 10 * MiB,
  maxPartSizeBytes: 50 * GiB,
  maxParts: 10_000,
};

export const ociSettingsSchema = z.object({
  region: z.string().regex(/^[a-z]{2,}-[a-z]+-\d+$/, "OCI region id, e.g. ap-mumbai-1"),
  namespace: z.string().min(1),
  bucket: z.string().min(1).max(256),
});
export type OciSettings = z.infer<typeof ociSettingsSchema>;

export interface OciCredentials {
  tenancyOcid: string;
  userOcid: string;
  fingerprint: string;
  /** PEM. Env vars may store it with literal "\n" — those are converted. */
  privateKey: string;
  passphrase?: string;
}

function mapError(err: unknown, providerId: string, what: string): StorageError {
  if (err instanceof StorageError) return err;
  const status = err instanceof common.OciError ? err.statusCode : undefined;
  const service = err instanceof common.OciError ? err.serviceCode : undefined;
  let code = codeFromHttpStatus(status);
  if (service === "IfNoneMatchFailed" || service === "IfMatchFailed") code = "CONFLICT";
  const detail = err instanceof Error ? redact(err.message).slice(0, 200) : "";
  return new StorageError(code, `OCI ${what} failed (${service ?? (err instanceof Error ? err.name : "Error")}${status ? ` ${status}` : ""})${detail ? `: ${detail}` : ""}`, {
    providerId,
    status,
    cause: err,
  });
}

function stripMetaPrefix(meta: Record<string, string> | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(meta ?? {})) out[k.replace(/^opc-meta-/i, "")] = v;
  return out;
}

function toWebStream(value: Readable | ReadableStream): ReadableStream<Uint8Array> {
  return value instanceof Readable ? (Readable.toWeb(value) as ReadableStream<Uint8Array>) : (value as ReadableStream<Uint8Array>);
}

export class OracleObjectStorageProvider implements StorageProvider {
  readonly kind = "oracle-object-storage";
  readonly capabilities = OCI_CAPABILITIES;
  private client: os.ObjectStorageClient;
  private ns: string;
  private bucket: string;
  private region: string;

  constructor(readonly id: string, settings: OciSettings, creds: OciCredentials) {
    this.ns = settings.namespace;
    this.bucket = settings.bucket;
    this.region = settings.region;
    const auth = new common.SimpleAuthenticationDetailsProvider(
      creds.tenancyOcid,
      creds.userOcid,
      creds.fingerprint,
      creds.privateKey.replace(/\\n/g, "\n"),
      creds.passphrase ?? null,
      common.Region.fromRegionId(settings.region),
    );
    this.client = new os.ObjectStorageClient({ authenticationDetailsProvider: auth });
    this.client.regionId = settings.region;
  }

  private base() {
    return { namespaceName: this.ns, bucketName: this.bucket };
  }

  async healthCheck(): Promise<HealthStatus> {
    const started = Date.now();
    try {
      await this.client.getBucket(this.base());
      return { healthy: true, latencyMs: Date.now() - started, checkedAt: new Date().toISOString(), message: "bucket reachable" };
    } catch (err) {
      const e = mapError(err, this.id, "health check");
      return { healthy: false, latencyMs: Date.now() - started, checkedAt: new Date().toISOString(), message: `${e.code}: ${e.message}` };
    }
  }

  async putObject(input: PutObjectInput): Promise<PutObjectResult> {
    if (!isSha256Hex(input.sha256)) throw new StorageError("INVALID", "sha256 must be 64 lowercase hex chars", { providerId: this.id });
    try {
      const res = await this.client.putObject({
        ...this.base(),
        objectName: input.key,
        putObjectBody: Buffer.from(input.body.buffer, input.body.byteOffset, input.body.byteLength),
        contentLength: input.body.byteLength,
        contentType: input.contentType,
        opcChecksumAlgorithm: os.models.ChecksumAlgorithm.Sha256,
        opcContentSha256: hexToBase64(input.sha256),
        opcMeta: { ...input.metadata, sha256: input.sha256 },
        ifNoneMatch: input.ifNotExists === false ? undefined : "*",
      });
      return { key: input.key, etag: res.eTag, sizeBytes: input.body.byteLength };
    } catch (err) {
      const e = mapError(err, this.id, "put");
      if (e.status === 400 && /sha256|checksum|digest/i.test(e.message)) {
        throw new StorageError("CHECKSUM_MISMATCH", e.message, { providerId: this.id, cause: err });
      }
      throw e;
    }
  }

  async headObject(key: string): Promise<ObjectInfo | null> {
    try {
      const res = await this.client.headObject({ ...this.base(), objectName: key });
      const metadata = stripMetaPrefix(res.opcMeta);
      return {
        key,
        sizeBytes: res.contentLength,
        contentType: res.contentType,
        etag: res.eTag,
        lastModified: res.lastModified ? new Date(res.lastModified).toISOString() : undefined,
        sha256: metadata.sha256,
        metadata,
      };
    } catch (err) {
      const e = mapError(err, this.id, "head");
      if (e.code === "NOT_FOUND") return null;
      throw e;
    }
  }

  async getObject(key: string, range?: ByteRange): Promise<ObjectBody> {
    try {
      const res = await this.client.getObject({
        ...this.base(),
        objectName: key,
        range: range ? new common.Range(range.start, range.end ?? null, null) : undefined,
      });
      const metadata = stripMetaPrefix(res.opcMeta);
      return {
        info: {
          key,
          sizeBytes: res.contentLength,
          contentType: res.contentType,
          etag: res.eTag,
          lastModified: res.lastModified ? new Date(res.lastModified).toISOString() : undefined,
          sha256: metadata.sha256,
          metadata,
        },
        body: toWebStream(res.value),
      };
    } catch (err) {
      throw mapError(err, this.id, "get");
    }
  }

  async deleteObject(key: string): Promise<void> {
    try {
      await this.client.deleteObject({ ...this.base(), objectName: key });
    } catch (err) {
      const e = mapError(err, this.id, "delete");
      if (e.code !== "NOT_FOUND") throw e;
    }
  }

  /** Object-scoped PAR. PARs expire on their own; OCI caps how many may exist per bucket. */
  private async par(
    key: string,
    accessType: os.models.CreatePreauthenticatedRequestDetails.AccessType,
    expiresInSeconds: number,
  ): Promise<{ url: string; expiresAt: string }> {
    const timeExpires = new Date(Date.now() + expiresInSeconds * 1000);
    const res = await this.client.createPreauthenticatedRequest({
      ...this.base(),
      createPreauthenticatedRequestDetails: {
        name: `memora-${accessType === os.models.CreatePreauthenticatedRequestDetails.AccessType.ObjectRead ? "r" : "w"}-${Date.now()}`,
        objectName: key,
        accessType,
        timeExpires,
      },
    });
    const pr = res.preauthenticatedRequest;
    const url = pr.fullPath ?? `https://objectstorage.${this.region}.oraclecloud.com${pr.accessUri}`;
    return { url, expiresAt: timeExpires.toISOString() };
  }

  async createSignedDownloadUrl(key: string, opts: SignedDownloadOptions): Promise<SignedUrl> {
    try {
      const { url, expiresAt } = await this.par(key, os.models.CreatePreauthenticatedRequestDetails.AccessType.ObjectRead, opts.expiresInSeconds);
      // PAR GETs honour httpResponseContentDisposition as a query parameter.
      const finalUrl = opts.downloadFilename
        ? `${url}?httpResponseContentDisposition=${encodeURIComponent(`attachment; filename*=UTF-8''${encodeURIComponent(opts.downloadFilename)}`)}`
        : url;
      return { url: finalUrl, method: "GET", headers: {}, expiresAt };
    } catch (err) {
      throw mapError(err, this.id, "sign download");
    }
  }

  async createSignedUploadUrl(key: string, opts: SignedUploadOptions): Promise<SignedUrl> {
    assertCapability(this, "signedSingleUpload");
    try {
      const { url, expiresAt } = await this.par(key, os.models.CreatePreauthenticatedRequestDetails.AccessType.ObjectWrite, opts.expiresInSeconds);
      return { url, method: "PUT", headers: { "Content-Type": opts.contentType }, expiresAt };
    } catch (err) {
      throw mapError(err, this.id, "sign upload");
    }
  }

  async createMultipartUpload(input: CreateMultipartInput): Promise<MultipartUploadRef> {
    try {
      const res = await this.client.createMultipartUpload({
        ...this.base(),
        createMultipartUploadDetails: { object: input.key, contentType: input.contentType, metadata: input.metadata },
      });
      return { key: input.key, uploadId: res.multipartUpload.uploadId };
    } catch (err) {
      throw mapError(err, this.id, "create multipart");
    }
  }

  async uploadPart(ref: MultipartUploadRef, partNumber: number, body: Uint8Array): Promise<UploadedPart> {
    try {
      const res = await this.client.uploadPart({
        ...this.base(),
        objectName: ref.key,
        uploadId: ref.uploadId,
        uploadPartNum: partNumber,
        contentLength: body.byteLength,
        uploadPartBody: Buffer.from(body.buffer, body.byteOffset, body.byteLength),
      });
      return { partNumber, etag: res.eTag, sizeBytes: body.byteLength };
    } catch (err) {
      throw mapError(err, this.id, "upload part");
    }
  }

  async listParts(ref: MultipartUploadRef): Promise<UploadedPart[]> {
    const parts: UploadedPart[] = [];
    let page: string | undefined;
    try {
      do {
        const res = await this.client.listMultipartUploadParts({ ...this.base(), objectName: ref.key, uploadId: ref.uploadId, page });
        for (const p of res.items) parts.push({ partNumber: p.partNumber, etag: p.etag, sizeBytes: p.size });
        page = res.opcNextPage || undefined;
      } while (page);
      return parts.sort((a, b) => a.partNumber - b.partNumber);
    } catch (err) {
      throw mapError(err, this.id, "list parts");
    }
  }

  async completeMultipartUpload(ref: MultipartUploadRef, parts: UploadedPart[]): Promise<PutObjectResult> {
    const sorted = [...parts].sort((a, b) => a.partNumber - b.partNumber);
    try {
      await this.client.commitMultipartUpload({
        ...this.base(),
        objectName: ref.key,
        uploadId: ref.uploadId,
        commitMultipartUploadDetails: { partsToCommit: sorted.map((p) => ({ partNum: p.partNumber, etag: p.etag })) },
      });
      const head = await this.headObject(ref.key);
      return { key: ref.key, etag: head?.etag, sizeBytes: head?.sizeBytes ?? 0 };
    } catch (err) {
      throw mapError(err, this.id, "complete multipart");
    }
  }

  async abortMultipartUpload(ref: MultipartUploadRef): Promise<void> {
    try {
      await this.client.abortMultipartUpload({ ...this.base(), objectName: ref.key, uploadId: ref.uploadId });
    } catch (err) {
      const e = mapError(err, this.id, "abort multipart");
      if (e.code !== "NOT_FOUND") throw e;
    }
  }

  async getUsage(): Promise<UsageReport> {
    try {
      const res = await this.client.getBucket({
        ...this.base(),
        fields: [os.requests.GetBucketRequest.Fields.ApproximateSize, os.requests.GetBucketRequest.Fields.ApproximateCount],
      });
      return {
        bytes: res.bucket.approximateSize ?? 0,
        objectCount: res.bucket.approximateCount ?? 0,
        measuredAt: new Date().toISOString(),
      };
    } catch (err) {
      throw mapError(err, this.id, "usage");
    }
  }
}

export const oracleObjectStorageKind: ProviderKindDefinition<OciSettings> = {
  kind: "oracle-object-storage",
  displayName: "Oracle Cloud Object Storage",
  capabilities: OCI_CAPABILITIES,
  settingsSchema: ociSettingsSchema,
  secretEnvNames: (id) => {
    const p = envPrefix(id);
    return [`${p}_TENANCY_OCID`, `${p}_USER_OCID`, `${p}_FINGERPRINT`, `${p}_PRIVATE_KEY`];
  },
  create(config, env) {
    const p = envPrefix(config.id);
    return new OracleObjectStorageProvider(config.id, config.settings, {
      tenancyOcid: requireEnv(env, `${p}_TENANCY_OCID`, config.id),
      userOcid: requireEnv(env, `${p}_USER_OCID`, config.id),
      fingerprint: requireEnv(env, `${p}_FINGERPRINT`, config.id),
      privateKey: requireEnv(env, `${p}_PRIVATE_KEY`, config.id),
      passphrase: env[`${p}_PRIVATE_KEY_PASSPHRASE`] || undefined,
    });
  },
};
