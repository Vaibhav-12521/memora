/**
 * Memora storage contracts.
 *
 * Every cloud storage backend is an implementation of `StorageProvider`.
 * Nothing outside `src/server/storage/providers/*` may import a cloud SDK —
 * the rest of the app talks only to these interfaces, the registry and the router.
 * Adding a provider = one adapter file + one `registerProviderKind()` call.
 */

/** What a provider can do. The router uses this to decide where a request may go. */
export interface ProviderCapabilities {
  /** Server-side multipart upload (create / uploadPart / complete / abort). */
  multipartUpload: boolean;
  /** Parts of an in-progress multipart upload can be listed, so an upload can resume. */
  resumableUpload: boolean;
  /** The browser can PUT a whole object straight to storage with a signed URL. */
  signedSingleUpload: boolean;
  /** The browser can PUT individual multipart parts with signed URLs. */
  signedPartUpload: boolean;
  /** Short-lived signed GET URLs for private objects. */
  signedDownload: boolean;
  /** Byte-range reads (video seeking, resumable downloads). */
  rangeReads: boolean;
  /** Atomic "create only if absent" writes (used for idempotent uploads). */
  conditionalWrite: boolean;
  /** The provider validates a SHA-256 we send with the body. */
  serverChecksumSha256: boolean;
  /** The provider can report bucket usage (bytes / object count). */
  usageReporting: boolean;
  maxObjectSizeBytes: number;
  minPartSizeBytes: number;
  maxPartSizeBytes: number;
  maxParts: number;
}

export type Capability = keyof {
  [K in keyof ProviderCapabilities as ProviderCapabilities[K] extends boolean ? K : never]: true;
};

export type ProviderRole = "primary" | "secondary" | "backup" | "archive";

export type ProviderStatus =
  | "active" // takes new uploads and serves reads
  | "draining" // serves reads, no new uploads (being migrated away from)
  | "disabled" // nothing routed to it
  | "removed"; // kept for history only

export interface HealthStatus {
  healthy: boolean;
  latencyMs: number;
  checkedAt: string; // ISO
  /** Safe, non-secret message. Never includes credentials or signed URLs. */
  message?: string;
}

export interface ObjectInfo {
  key: string;
  sizeBytes: number;
  contentType?: string;
  etag?: string;
  lastModified?: string;
  /** SHA-256 (hex) recorded in object metadata at upload time, if present. */
  sha256?: string;
  metadata: Record<string, string>;
}

export interface PutObjectInput {
  key: string;
  body: Uint8Array;
  contentType: string;
  /** Hex SHA-256 of `body`. Required: originals are always checksummed. */
  sha256: string;
  metadata?: Record<string, string>;
  /** Fail with CONFLICT instead of overwriting an existing object. Default true. */
  ifNotExists?: boolean;
}

export interface PutObjectResult {
  key: string;
  etag?: string;
  sizeBytes: number;
}

export interface SignedUrl {
  url: string;
  method: "GET" | "PUT";
  /** Headers the client must send exactly (e.g. Content-Type) for the signature to hold. */
  headers: Record<string, string>;
  expiresAt: string; // ISO
}

export interface SignedDownloadOptions {
  expiresInSeconds: number;
  /** Suggested filename for Content-Disposition: attachment. */
  downloadFilename?: string;
}

export interface SignedUploadOptions {
  expiresInSeconds: number;
  contentType: string;
  contentLength: number;
}

export interface MultipartUploadRef {
  key: string;
  uploadId: string;
}

export interface UploadedPart {
  partNumber: number; // 1-based
  etag: string;
  sizeBytes?: number;
}

export interface CreateMultipartInput {
  key: string;
  contentType: string;
  metadata?: Record<string, string>;
}

export interface UsageReport {
  bytes: number;
  objectCount: number;
  measuredAt: string;
}

export interface ObjectBody {
  info: ObjectInfo;
  body: ReadableStream<Uint8Array>;
}

export interface ByteRange {
  start: number;
  /** Inclusive. */
  end?: number;
}

/**
 * The adapter contract. Implementations must:
 *  - map SDK errors to `StorageError` (see errors.ts),
 *  - never log credentials or signed URLs,
 *  - never make buckets or objects public.
 * Optional methods are gated by `capabilities`; the router never calls a method
 * whose capability is false. Call `assertCapability()` inside them anyway.
 */
export interface StorageProvider {
  /** Instance id, unique across the deployment, e.g. "r2-primary". Stored in the DB. */
  readonly id: string;
  /** Adapter kind, e.g. "cloudflare-r2". */
  readonly kind: string;
  readonly capabilities: ProviderCapabilities;

  healthCheck(): Promise<HealthStatus>;

  putObject(input: PutObjectInput): Promise<PutObjectResult>;
  /** Returns null when the object does not exist. */
  headObject(key: string): Promise<ObjectInfo | null>;
  getObject(key: string, range?: ByteRange): Promise<ObjectBody>;
  /** Deleting a missing object is not an error. */
  deleteObject(key: string): Promise<void>;

  createSignedDownloadUrl(key: string, opts: SignedDownloadOptions): Promise<SignedUrl>;
  createSignedUploadUrl?(key: string, opts: SignedUploadOptions): Promise<SignedUrl>;

  createMultipartUpload?(input: CreateMultipartInput): Promise<MultipartUploadRef>;
  uploadPart?(ref: MultipartUploadRef, partNumber: number, body: Uint8Array): Promise<UploadedPart>;
  createSignedPartUrl?(
    ref: MultipartUploadRef,
    partNumber: number,
    opts: { expiresInSeconds: number; contentLength: number },
  ): Promise<SignedUrl>;
  listParts?(ref: MultipartUploadRef): Promise<UploadedPart[]>;
  completeMultipartUpload?(ref: MultipartUploadRef, parts: UploadedPart[]): Promise<PutObjectResult>;
  abortMultipartUpload?(ref: MultipartUploadRef): Promise<void>;

  getUsage?(): Promise<UsageReport>;
}

/** Non-secret instance settings (safe to store in `storage_providers`). */
export interface ProviderInstanceConfig {
  id: string;
  kind: string;
  displayName: string;
  role: ProviderRole;
  /** Lower = preferred. */
  priority: number;
  status: ProviderStatus;
  acceptsNewUploads: boolean;
  /** Kind-specific non-secret settings (bucket, region, namespace...). */
  settings: Record<string, unknown>;
}

/** Upload lifecycle. An upload is `completed` only after verification passes. */
export type UploadStatus =
  | "pending"
  | "uploading"
  | "uploaded" // bytes are in storage, not yet verified
  | "verifying"
  | "completed"
  | "failed"
  | "aborted"
  | "expired";
