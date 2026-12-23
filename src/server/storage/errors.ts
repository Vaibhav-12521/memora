import type { Capability, StorageProvider } from "./types";

export type StorageErrorCode =
  | "NOT_FOUND"
  | "CONFLICT" // object already exists (conditional write lost)
  | "UNAVAILABLE" // network, 5xx, throttling — worth retrying
  | "AUTH" // bad / expired credentials, permission denied
  | "QUOTA" // bucket or account limit hit
  | "INVALID" // bad request (part too small, bad key...)
  | "UNSUPPORTED" // capability missing
  | "CHECKSUM_MISMATCH"
  | "NOT_CONFIGURED"
  | "NO_PROVIDER" // router found nothing eligible
  | "UNKNOWN";

const RETRYABLE: ReadonlySet<StorageErrorCode> = new Set(["UNAVAILABLE", "UNKNOWN"]);

export class StorageError extends Error {
  readonly code: StorageErrorCode;
  readonly providerId?: string;
  readonly retryable: boolean;
  readonly status?: number;

  constructor(
    code: StorageErrorCode,
    message: string,
    opts: { providerId?: string; status?: number; retryable?: boolean; cause?: unknown } = {},
  ) {
    super(message, { cause: opts.cause });
    this.name = "StorageError";
    this.code = code;
    this.providerId = opts.providerId;
    this.status = opts.status;
    this.retryable = opts.retryable ?? RETRYABLE.has(code);
  }

  /** Safe for logs and API responses: no cause chain, no SDK internals. */
  toJSON() {
    return { code: this.code, message: this.message, providerId: this.providerId, retryable: this.retryable };
  }
}

export function isStorageError(e: unknown): e is StorageError {
  return e instanceof StorageError;
}

/** Map an HTTP status (as most SDKs expose) to an error code. */
export function codeFromHttpStatus(status: number | undefined): StorageErrorCode {
  if (status === undefined) return "UNAVAILABLE"; // no response at all: network
  if (status === 404) return "NOT_FOUND";
  if (status === 409 || status === 412) return "CONFLICT";
  if (status === 401 || status === 403) return "AUTH";
  if (status === 507) return "QUOTA";
  if (status === 501) return "UNSUPPORTED"; // feature not implemented: retrying or failing over won't help
  if (status === 429 || status >= 500) return "UNAVAILABLE";
  if (status >= 400) return "INVALID";
  return "UNKNOWN";
}

export function assertCapability(provider: StorageProvider, cap: Capability): void {
  if (!provider.capabilities[cap]) {
    throw new StorageError("UNSUPPORTED", `Provider ${provider.id} does not support ${cap}`, {
      providerId: provider.id,
    });
  }
}

/**
 * Strip anything that looks like a credential or signature from a message
 * before it reaches a log line. Defence in depth: adapters should not put
 * secrets in messages to begin with.
 */
export function redact(text: string): string {
  return text
    .replace(/(X-Amz-(?:Signature|Credential|Security-Token)=)[^&\s"]+/gi, "$1[redacted]")
    .replace(/(\/p\/)[A-Za-z0-9_\-+=/%]{16,}(\/n\/)/g, "$1[redacted]$2") // OCI PAR path
    .replace(/(authorization["']?\s*[:=]\s*["']?)[^"',\s]+/gi, "$1[redacted]")
    .replace(/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g, "[redacted private key]");
}
