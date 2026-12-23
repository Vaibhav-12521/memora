import { createHmac, randomUUID } from "node:crypto";
import { sha256Hex } from "../checksum";
import { assertCapability, StorageError } from "../errors";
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

/**
 * In-memory provider. Used by tests (it is the reference implementation the
 * conformance suite is checked against) and for local development without cloud
 * credentials. Data is lost when the process exits — never use it in production.
 */
export const MEMORY_CAPABILITIES: ProviderCapabilities = {
  multipartUpload: true,
  resumableUpload: true,
  signedSingleUpload: true,
  signedPartUpload: true,
  signedDownload: true,
  rangeReads: true,
  conditionalWrite: true,
  serverChecksumSha256: true,
  usageReporting: true,
  maxObjectSizeBytes: 64 * 1024 * 1024,
  minPartSizeBytes: 5 * 1024 * 1024,
  maxPartSizeBytes: 64 * 1024 * 1024,
  maxParts: 10_000,
};

interface StoredObject {
  body: Uint8Array;
  contentType: string;
  metadata: Record<string, string>;
  etag: string;
  lastModified: string;
}

interface PendingMultipart {
  key: string;
  contentType: string;
  metadata: Record<string, string>;
  parts: Map<number, { body: Uint8Array; etag: string }>;
}

export class MemoryStorageProvider implements StorageProvider {
  readonly kind = "memory";
  readonly capabilities: ProviderCapabilities;
  private objects = new Map<string, StoredObject>();
  private uploads = new Map<string, PendingMultipart>();
  private signingKey = randomUUID();
  /** Flip to simulate an outage. */
  healthy = true;

  constructor(readonly id: string, capabilities: Partial<ProviderCapabilities> = {}) {
    this.capabilities = { ...MEMORY_CAPABILITIES, ...capabilities };
  }

  async healthCheck(): Promise<HealthStatus> {
    return { healthy: this.healthy, latencyMs: 0, checkedAt: new Date().toISOString(), message: this.healthy ? "ok" : "simulated outage" };
  }

  private down(): void {
    if (!this.healthy) throw new StorageError("UNAVAILABLE", "simulated outage", { providerId: this.id });
  }

  private info(key: string, o: StoredObject): ObjectInfo {
    return {
      key,
      sizeBytes: o.body.byteLength,
      contentType: o.contentType,
      etag: o.etag,
      lastModified: o.lastModified,
      sha256: o.metadata.sha256,
      metadata: { ...o.metadata },
    };
  }

  async putObject(input: PutObjectInput): Promise<PutObjectResult> {
    this.down();
    if (input.body.byteLength > this.capabilities.maxObjectSizeBytes) {
      throw new StorageError("INVALID", "object too large", { providerId: this.id });
    }
    if (sha256Hex(input.body) !== input.sha256) {
      throw new StorageError("CHECKSUM_MISMATCH", "body does not match sha256", { providerId: this.id });
    }
    if ((input.ifNotExists ?? true) && this.objects.has(input.key)) {
      throw new StorageError("CONFLICT", "object exists", { providerId: this.id });
    }
    const etag = `"${input.sha256.slice(0, 32)}"`;
    this.objects.set(input.key, {
      body: new Uint8Array(input.body),
      contentType: input.contentType,
      metadata: { ...input.metadata, sha256: input.sha256 },
      etag,
      lastModified: new Date().toISOString(),
    });
    return { key: input.key, etag, sizeBytes: input.body.byteLength };
  }

  async headObject(key: string): Promise<ObjectInfo | null> {
    this.down();
    const o = this.objects.get(key);
    return o ? this.info(key, o) : null;
  }

  async getObject(key: string, range?: ByteRange): Promise<ObjectBody> {
    this.down();
    const o = this.objects.get(key);
    if (!o) throw new StorageError("NOT_FOUND", "object not found", { providerId: this.id });
    const end = range?.end !== undefined ? range.end + 1 : o.body.byteLength;
    const slice = range ? o.body.slice(range.start, end) : o.body.slice();
    return {
      info: this.info(key, o),
      body: new ReadableStream<Uint8Array>({
        start(c) {
          c.enqueue(slice);
          c.close();
        },
      }),
    };
  }

  async deleteObject(key: string): Promise<void> {
    this.down();
    this.objects.delete(key);
  }

  private sign(method: string, key: string, expiresAt: number, extra = ""): string {
    const sig = createHmac("sha256", this.signingKey).update(`${method}\n${key}\n${expiresAt}\n${extra}`).digest("hex");
    const q = new URLSearchParams({ expires: String(expiresAt), sig });
    if (extra) q.set("x", extra);
    return `memory://${this.id}/${encodeURIComponent(key)}?${q}`;
  }

  /** Test helper: is this a valid, unexpired URL produced by this provider? */
  verifySignedUrl(url: string, method: "GET" | "PUT", now = Date.now()): boolean {
    const u = new URL(url);
    const key = decodeURIComponent(u.pathname.replace(/^\//, ""));
    const expires = Number(u.searchParams.get("expires"));
    const extra = u.searchParams.get("x") ?? "";
    if (!Number.isFinite(expires) || expires < now) return false;
    return this.sign(method, key, expires, extra) === url;
  }

  async createSignedDownloadUrl(key: string, opts: SignedDownloadOptions): Promise<SignedUrl> {
    this.down();
    const expiresAt = Date.now() + opts.expiresInSeconds * 1000;
    return { url: this.sign("GET", key, expiresAt), method: "GET", headers: {}, expiresAt: new Date(expiresAt).toISOString() };
  }

  async createSignedUploadUrl(key: string, opts: SignedUploadOptions): Promise<SignedUrl> {
    assertCapability(this, "signedSingleUpload");
    this.down();
    const expiresAt = Date.now() + opts.expiresInSeconds * 1000;
    return {
      url: this.sign("PUT", key, expiresAt),
      method: "PUT",
      headers: { "Content-Type": opts.contentType },
      expiresAt: new Date(expiresAt).toISOString(),
    };
  }

  async createMultipartUpload(input: CreateMultipartInput): Promise<MultipartUploadRef> {
    assertCapability(this, "multipartUpload");
    this.down();
    const uploadId = randomUUID();
    this.uploads.set(uploadId, { key: input.key, contentType: input.contentType, metadata: { ...input.metadata }, parts: new Map() });
    return { key: input.key, uploadId };
  }

  private pending(ref: MultipartUploadRef): PendingMultipart {
    const u = this.uploads.get(ref.uploadId);
    if (!u || u.key !== ref.key) throw new StorageError("NOT_FOUND", "multipart upload not found", { providerId: this.id });
    return u;
  }

  async uploadPart(ref: MultipartUploadRef, partNumber: number, body: Uint8Array): Promise<UploadedPart> {
    this.down();
    const u = this.pending(ref);
    if (partNumber < 1 || partNumber > this.capabilities.maxParts) {
      throw new StorageError("INVALID", "part number out of range", { providerId: this.id });
    }
    const etag = `"${sha256Hex(body).slice(0, 32)}"`;
    u.parts.set(partNumber, { body: new Uint8Array(body), etag });
    return { partNumber, etag, sizeBytes: body.byteLength };
  }

  async createSignedPartUrl(
    ref: MultipartUploadRef,
    partNumber: number,
    opts: { expiresInSeconds: number; contentLength: number },
  ): Promise<SignedUrl> {
    this.down();
    this.pending(ref);
    const expiresAt = Date.now() + opts.expiresInSeconds * 1000;
    return {
      url: this.sign("PUT", ref.key, expiresAt, `${ref.uploadId}:${partNumber}`),
      method: "PUT",
      headers: {},
      expiresAt: new Date(expiresAt).toISOString(),
    };
  }

  async listParts(ref: MultipartUploadRef): Promise<UploadedPart[]> {
    this.down();
    const u = this.pending(ref);
    return [...u.parts.entries()]
      .sort(([a], [b]) => a - b)
      .map(([partNumber, p]) => ({ partNumber, etag: p.etag, sizeBytes: p.body.byteLength }));
  }

  async completeMultipartUpload(ref: MultipartUploadRef, parts: UploadedPart[]): Promise<PutObjectResult> {
    this.down();
    const u = this.pending(ref);
    const sorted = [...parts].sort((a, b) => a.partNumber - b.partNumber);
    if (sorted.length === 0) throw new StorageError("INVALID", "no parts", { providerId: this.id });
    const chunks: Uint8Array[] = [];
    sorted.forEach((p, i) => {
      const stored = u.parts.get(p.partNumber);
      if (!stored || stored.etag !== p.etag) throw new StorageError("INVALID", `part ${p.partNumber} missing or etag mismatch`, { providerId: this.id });
      if (i < sorted.length - 1 && stored.body.byteLength < this.capabilities.minPartSizeBytes) {
        throw new StorageError("INVALID", `part ${p.partNumber} smaller than minimum`, { providerId: this.id });
      }
      chunks.push(stored.body);
    });
    const total = chunks.reduce((n, c) => n + c.byteLength, 0);
    const body = new Uint8Array(total);
    let off = 0;
    for (const c of chunks) { body.set(c, off); off += c.byteLength; }
    const etag = `"${sha256Hex(body).slice(0, 32)}-${sorted.length}"`;
    this.objects.set(ref.key, { body, contentType: u.contentType, metadata: u.metadata, etag, lastModified: new Date().toISOString() });
    this.uploads.delete(ref.uploadId);
    return { key: ref.key, etag, sizeBytes: total };
  }

  async abortMultipartUpload(ref: MultipartUploadRef): Promise<void> {
    this.down();
    this.uploads.delete(ref.uploadId);
  }

  async getUsage(): Promise<UsageReport> {
    let bytes = 0;
    for (const o of this.objects.values()) bytes += o.body.byteLength;
    return { bytes, objectCount: this.objects.size, measuredAt: new Date().toISOString() };
  }
}
