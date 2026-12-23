import { createHash } from "node:crypto";
import { StorageError } from "./errors";
import type { ObjectInfo, StorageProvider } from "./types";

export function sha256Hex(data: Uint8Array): string {
  return createHash("sha256").update(data).digest("hex");
}

export function hexToBase64(hex: string): string {
  return Buffer.from(hex, "hex").toString("base64");
}

export function isSha256Hex(value: string): boolean {
  return /^[0-9a-f]{64}$/.test(value);
}

export async function sha256OfStream(stream: ReadableStream<Uint8Array>): Promise<{ sha256: string; bytes: number }> {
  const hash = createHash("sha256");
  let bytes = 0;
  const reader = stream.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    hash.update(value);
    bytes += value.byteLength;
  }
  return { sha256: hash.digest("hex"), bytes };
}

export type VerifyMode =
  /** HEAD only: size + recorded checksum metadata. Cheap. */
  | "metadata"
  /** Download and hash every byte. Used for migrations and backup copies. */
  | "full";

export interface VerifyResult {
  ok: boolean;
  mode: VerifyMode;
  info?: ObjectInfo;
  actualSha256?: string;
  reason?: string;
}

/**
 * Confirm an object in storage is the one we meant to store.
 * Uploads are never marked complete, and migrations never switch metadata,
 * until this returns ok.
 */
export async function verifyObject(
  provider: StorageProvider,
  key: string,
  expected: { sizeBytes: number; sha256: string },
  mode: VerifyMode,
): Promise<VerifyResult> {
  const info = await provider.headObject(key);
  if (!info) return { ok: false, mode, reason: "object not found" };
  if (info.sizeBytes !== expected.sizeBytes) {
    return { ok: false, mode, info, reason: `size ${info.sizeBytes} != expected ${expected.sizeBytes}` };
  }
  if (mode === "metadata") {
    // Multipart uploads made by a browser can't carry a whole-object checksum header,
    // so metadata mode accepts a missing sha256 but rejects a different one.
    if (info.sha256 && info.sha256 !== expected.sha256) {
      return { ok: false, mode, info, reason: "recorded checksum differs" };
    }
    return { ok: true, mode, info };
  }
  const { body } = await provider.getObject(key);
  const { sha256, bytes } = await sha256OfStream(body);
  if (bytes !== expected.sizeBytes) return { ok: false, mode, info, actualSha256: sha256, reason: "streamed size differs" };
  if (sha256 !== expected.sha256) return { ok: false, mode, info, actualSha256: sha256, reason: "content checksum differs" };
  return { ok: true, mode, info, actualSha256: sha256 };
}

export function assertVerified(result: VerifyResult, providerId: string, key: string): void {
  if (!result.ok) {
    throw new StorageError("CHECKSUM_MISMATCH", `Verification failed for ${key}: ${result.reason}`, { providerId });
  }
}
