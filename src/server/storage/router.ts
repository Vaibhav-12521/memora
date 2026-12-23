import { sha256Hex } from "./checksum";
import { isStorageError, StorageError } from "./errors";
import { HealthTracker } from "./health";
import { assertSafeKey } from "./keys";
import type { StorageProviderRegistry } from "./registry";
import { withRetry, type RetryOptions } from "./retry";
import type {
  Capability,
  ProviderInstanceConfig,
  PutObjectInput,
  PutObjectResult,
  SignedDownloadOptions,
  SignedUrl,
  StorageProvider,
} from "./types";

export type RoutingOperation = "upload" | "download" | "replicate";

export interface CandidateVerdict {
  providerId: string;
  accepted: boolean;
  reason: string;
}

/** A record of why a provider was (or wasn't) chosen. Stored with the upload job. */
export interface RoutingDecision {
  operation: RoutingOperation;
  /** Providers that passed every check, best first. */
  eligible: string[];
  candidates: CandidateVerdict[];
  /** Filled in once an attempt succeeds. */
  selected?: string;
  attempts: { providerId: string; ok: boolean; error?: string }[];
  request: { sizeBytes?: number; requires: Capability[] };
  decidedAt: string;
}

export interface DecisionSink {
  record(decision: RoutingDecision): void | Promise<void>;
}

export interface UploadRouteRequest {
  sizeBytes: number;
  /** Capabilities the caller needs, e.g. ["signedPartUpload"] for browser multipart. */
  requires?: Capability[];
  /** Providers to skip (e.g. the one already holding the primary copy). */
  exclude?: string[];
  operation?: "upload" | "replicate";
}

export interface ReplicaLocation {
  providerId: string;
  key: string;
  /** Only verified replicas are served. */
  verified: boolean;
}

export interface StorageRouterOptions {
  health?: HealthTracker;
  sink?: DecisionSink;
  retry?: RetryOptions;
}

const UPLOAD_ROLES = new Set<ProviderInstanceConfig["role"]>(["primary", "secondary"]);
const REPLICA_ROLES = new Set<ProviderInstanceConfig["role"]>(["primary", "secondary", "backup", "archive"]);

/** Errors after which we try the next provider instead of giving up. */
function shouldFailOver(err: unknown): boolean {
  if (!isStorageError(err)) return true;
  return ["UNAVAILABLE", "AUTH", "QUOTA", "NOT_CONFIGURED", "UNKNOWN"].includes(err.code);
}

function safeMessage(err: unknown): string {
  if (isStorageError(err)) return `${err.code}: ${err.message}`;
  return err instanceof Error ? err.message : "unknown error";
}

/**
 * Chooses providers for uploads, replicas and downloads.
 *
 * Upload routing order of checks, per provider (lowest priority number first):
 *   status active → accepts new uploads → role allows it → required capabilities
 *   → size limit → circuit closed → health check passes.
 * Every verdict is recorded in the RoutingDecision.
 */
export class StorageRouter {
  readonly registry: StorageProviderRegistry;
  readonly health: HealthTracker;
  private sink?: DecisionSink;
  private retry: RetryOptions;

  constructor(registry: StorageProviderRegistry, opts: StorageRouterOptions = {}) {
    this.registry = registry;
    this.health = opts.health ?? new HealthTracker();
    this.sink = opts.sink;
    this.retry = opts.retry ?? {};
  }

  async planUpload(req: UploadRouteRequest): Promise<RoutingDecision> {
    const operation = req.operation ?? "upload";
    const requires = req.requires ?? [];
    const roles = operation === "upload" ? UPLOAD_ROLES : REPLICA_ROLES;
    const candidates: CandidateVerdict[] = [];
    const eligible: string[] = [];

    for (const { config, provider } of this.registry.list()) {
      const reject = (reason: string) => candidates.push({ providerId: config.id, accepted: false, reason });
      if (req.exclude?.includes(config.id)) { reject("excluded by caller"); continue; }
      if (config.status !== "active") { reject(`status is ${config.status}`); continue; }
      if (!config.acceptsNewUploads) { reject("not accepting new uploads"); continue; }
      if (!roles.has(config.role)) { reject(`role ${config.role} not used for ${operation}`); continue; }
      const missing = requires.filter((c) => !provider.capabilities[c]);
      if (missing.length) { reject(`missing capability: ${missing.join(", ")}`); continue; }
      if (req.sizeBytes > provider.capabilities.maxObjectSizeBytes) { reject("object larger than provider limit"); continue; }
      if (this.health.isCircuitOpen(config.id)) { reject("circuit open after repeated failures"); continue; }
      const h = await this.health.check(provider);
      if (!h.healthy) { reject(`unhealthy: ${h.message ?? "check failed"}`); continue; }
      candidates.push({ providerId: config.id, accepted: true, reason: `priority ${config.priority}, ${config.role}` });
      eligible.push(config.id);
    }

    return {
      operation,
      eligible,
      candidates,
      attempts: [],
      request: { sizeBytes: req.sizeBytes, requires },
      decidedAt: new Date().toISOString(),
    };
  }

  /**
   * Run `op` against eligible providers in order until one succeeds.
   * Each provider gets retries with backoff; failover happens on availability,
   * auth or quota errors. Client errors (INVALID, CHECKSUM_MISMATCH) stop immediately.
   */
  async executeWithFallback<T>(
    decision: RoutingDecision,
    op: (provider: StorageProvider) => Promise<T>,
  ): Promise<{ providerId: string; value: T; decision: RoutingDecision }> {
    try {
      if (decision.eligible.length === 0) {
        throw new StorageError("NO_PROVIDER", "No storage provider is available for this request");
      }
      let lastErr: unknown;
      for (const id of decision.eligible) {
        const provider = this.registry.get(id);
        try {
          const value = await withRetry(() => op(provider), this.retry);
          this.health.reportSuccess(id);
          decision.attempts.push({ providerId: id, ok: true });
          decision.selected = id;
          return { providerId: id, value, decision };
        } catch (err) {
          lastErr = err;
          decision.attempts.push({ providerId: id, ok: false, error: safeMessage(err) });
          if (!isStorageError(err) || err.code !== "CONFLICT") this.health.reportFailure(id);
          if (!shouldFailOver(err)) throw err;
        }
      }
      throw lastErr;
    } finally {
      await this.sink?.record(decision);
    }
  }

  /**
   * Store a small object (server-side path) with failover and idempotency:
   * if the deterministic key already exists with the same checksum, that counts as success.
   */
  async putWithFallback(
    input: PutObjectInput,
    req: Omit<UploadRouteRequest, "sizeBytes"> = {},
  ): Promise<{ providerId: string; result: PutObjectResult; decision: RoutingDecision }> {
    assertSafeKey(input.key);
    if (sha256Hex(input.body) !== input.sha256) {
      throw new StorageError("CHECKSUM_MISMATCH", "Body does not match the declared SHA-256");
    }
    const decision = await this.planUpload({ ...req, sizeBytes: input.body.byteLength });
    const { providerId, value } = await this.executeWithFallback(decision, (p) => putIdempotent(p, input));
    return { providerId, result: value, decision };
  }

  /** Verified replicas ordered for reading: active before draining, then by priority. */
  planDownload(replicas: ReplicaLocation[]): { ordered: ReplicaLocation[]; skipped: CandidateVerdict[] } {
    const skipped: CandidateVerdict[] = [];
    const usable: { r: ReplicaLocation; config: ProviderInstanceConfig }[] = [];
    for (const r of replicas) {
      if (!r.verified) { skipped.push({ providerId: r.providerId, accepted: false, reason: "replica not verified" }); continue; }
      if (!this.registry.has(r.providerId)) { skipped.push({ providerId: r.providerId, accepted: false, reason: "provider not configured" }); continue; }
      const config = this.registry.getConfig(r.providerId);
      if (config.status === "disabled" || config.status === "removed") {
        skipped.push({ providerId: r.providerId, accepted: false, reason: `status is ${config.status}` });
        continue;
      }
      if (this.health.isCircuitOpen(r.providerId)) { skipped.push({ providerId: r.providerId, accepted: false, reason: "circuit open" }); continue; }
      usable.push({ r, config });
    }
    usable.sort(
      (a, b) =>
        Number(a.config.status !== "active") - Number(b.config.status !== "active") ||
        a.config.priority - b.config.priority,
    );
    return { ordered: usable.map((u) => u.r), skipped };
  }

  /** Signed URL from the best available replica, falling back to the next one. */
  async signedDownload(
    replicas: ReplicaLocation[],
    opts: SignedDownloadOptions,
  ): Promise<{ providerId: string; url: SignedUrl; decision: RoutingDecision }> {
    const { ordered, skipped } = this.planDownload(replicas);
    const decision: RoutingDecision = {
      operation: "download",
      eligible: ordered.map((r) => r.providerId),
      candidates: [...ordered.map((r) => ({ providerId: r.providerId, accepted: true, reason: "verified replica" })), ...skipped],
      attempts: [],
      request: { requires: ["signedDownload"] },
      decidedAt: new Date().toISOString(),
    };
    const keyFor = new Map(ordered.map((r) => [r.providerId, r.key]));
    const { providerId, value } = await this.executeWithFallback(decision, (p) =>
      p.createSignedDownloadUrl(keyFor.get(p.id)!, opts),
    );
    return { providerId, url: value, decision };
  }
}

/** Conditional put; on CONFLICT, accept the existing object only if its checksum matches. */
export async function putIdempotent(provider: StorageProvider, input: PutObjectInput): Promise<PutObjectResult> {
  try {
    return await provider.putObject({ ...input, ifNotExists: input.ifNotExists ?? true });
  } catch (err) {
    if (!isStorageError(err) || err.code !== "CONFLICT") throw err;
    const existing = await provider.headObject(input.key);
    if (existing && existing.sha256 === input.sha256 && existing.sizeBytes === input.body.byteLength) {
      return { key: input.key, etag: existing.etag, sizeBytes: existing.sizeBytes };
    }
    throw new StorageError("CONFLICT", `A different object already exists at ${input.key}`, {
      providerId: provider.id,
      retryable: false,
    });
  }
}
