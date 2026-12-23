import "server-only";
import { createAdminClient } from "@/lib/supabase/admin";
import { getStorage, previewObjectKey, sha256Hex, StorageError } from "@/server/storage";
import type { PreviewVariant } from "@/server/storage";

export const PREVIEW_LIMITS: Record<PreviewVariant, number> = {
  thumb: 300 * 1024, // ~320px square
  display: 3 * 1024 * 1024, // ~1600px, only for formats a browser can't show (HEIC)
};

const isJpeg = (b: Uint8Array) => b.length > 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff;

/**
 * Store a browser-made JPEG preview next to a verified original.
 * Previews are conveniences: the original is never touched, and a missing preview only
 * means a placeholder tile.
 */
export async function savePreview(userId: string, mediaId: string, variant: PreviewVariant, body: Uint8Array) {
  if (body.byteLength === 0 || body.byteLength > PREVIEW_LIMITS[variant]) throw new StorageError("INVALID", "Preview is too large");
  if (!isJpeg(body)) throw new StorageError("INVALID", "Preview must be a JPEG");

  const db = createAdminClient();
  // selecting a preview column also confirms the database has been updated for previews
  const { data: media } = await db
    .from("media")
    .select("id, status, thumb_provider_id")
    .eq("id", mediaId)
    .eq("owner_id", userId)
    .maybeSingle();
  if (!media || media.status !== "ready") throw new StorageError("NOT_FOUND", "Media not found");

  const key = previewObjectKey(userId, mediaId, variant);
  // A newer preview replaces an older one; previews aren't originals, so overwriting is fine.
  const { providerId } = await getStorage().router.putWithFallback(
    { key, body, contentType: "image/jpeg", sha256: sha256Hex(body), ifNotExists: false },
    { requires: ["signedDownload"] },
  );
  const column = variant === "thumb" ? "thumb_provider_id" : "display_provider_id";
  const { error } = await db.from("media").update({ [column]: providerId }).eq("id", mediaId);
  if (error) throw new Error(error.message);
  return { variant, stored: true };
}

/** Short-lived URL for a preview, or null if there isn't one. */
export async function signPreview(ownerId: string, mediaId: string, variant: PreviewVariant, providerId: string | null) {
  if (!providerId) return null;
  try {
    const { url } = await getStorage().router.signedDownload(
      [{ providerId, key: previewObjectKey(ownerId, mediaId, variant), verified: true }],
      { expiresInSeconds: 3600 },
    );
    return url.url;
  } catch {
    return null;
  }
}
