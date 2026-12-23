import { StorageError } from "./errors";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Make a user-supplied filename safe to use as the last segment of an object key.
 * Keeps the extension, drops path separators and control characters, caps length.
 * The original filename is stored in the database untouched.
 */
export function sanitizeFilename(name: string): string {
  const base = name.split(/[\\/]/).pop() ?? "";
  const cleaned = base
    .normalize("NFKC")
    .replace(/[\u0000-\u001f\u007f]/g, "")
    .replace(/[^\p{L}\p{N}._\- ]/gu, "_")
    .replace(/\s+/g, "_")
    .replace(/^\.+/, "")
    .slice(-120);
  return cleaned || "file";
}

/**
 * Deterministic key for an original. The same media id always maps to the same key,
 * which is what makes retried uploads idempotent (conditional write + checksum compare).
 * Keys never contain anything secret and never depend on the provider.
 */
export function originalObjectKey(ownerId: string, mediaId: string, filename: string): string {
  if (!UUID.test(ownerId) || !UUID.test(mediaId)) {
    throw new StorageError("INVALID", "ownerId and mediaId must be UUIDs");
  }
  return `u/${ownerId.toLowerCase()}/m/${mediaId.toLowerCase()}/original/${sanitizeFilename(filename)}`;
}

export type PreviewVariant = "thumb" | "display";

/** Small JPEG previews live next to the original; they are made by the browser, never replace it. */
export function previewObjectKey(ownerId: string, mediaId: string, variant: PreviewVariant): string {
  if (!UUID.test(ownerId) || !UUID.test(mediaId)) {
    throw new StorageError("INVALID", "ownerId and mediaId must be UUIDs");
  }
  return `u/${ownerId.toLowerCase()}/m/${mediaId.toLowerCase()}/preview/${variant}.jpg`;
}

/** Reject keys that could escape a prefix or confuse a provider. */
export function assertSafeKey(key: string): void {
  if (!key || key.length > 1024 || key.startsWith("/") || key.split("/").some((s) => s === ".." || s === ".")) {
    throw new StorageError("INVALID", "Unsafe object key");
  }
}
