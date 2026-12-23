import "server-only";
import { z } from "zod";
import { createAdminClient } from "@/lib/supabase/admin";
import { getStorage, originalObjectKey, StorageError, verifyObject } from "@/server/storage";
import type { MultipartUploadRef, StorageProvider } from "@/server/storage";
import { isMissingSchema } from "@/server/sorting";

/** Files up to this size go up in one signed PUT; bigger ones use multipart. */
const SINGLE_PUT_MAX = 64 * 1024 * 1024;
const DEFAULT_PART_SIZE = 16 * 1024 * 1024;
/** Download-and-hash every byte up to this size; above it, rely on size + provider-validated checksums. */
const FULL_VERIFY_MAX = 256 * 1024 * 1024;
const SIGNED_URL_TTL = 60 * 60; // 1 hour

export const startUploadSchema = z.object({
  albumId: z.uuid(),
  filename: z.string().min(1).max(512),
  sizeBytes: z.number().int().positive(),
  mimeType: z.string().max(200).default("application/octet-stream"),
  sha256: z.string().regex(/^[0-9a-f]{64}$/),
  takenAt: z.iso.datetime().optional(),
  // Details read in the browser (EXIF, first frame). Optional: uploads work without them.
  details: z
    .object({
      width: z.number().int().positive().max(100_000).optional(),
      height: z.number().int().positive().max(100_000).optional(),
      durationMs: z.number().int().nonnegative().max(2 ** 31 - 1).optional(),
      phash: z.string().regex(/^[0-9a-f]{16}$/).optional(),
      cameraMake: z.string().trim().max(100).optional(),
      cameraModel: z.string().trim().max(100).optional(),
      lens: z.string().trim().max(200).optional(),
      latitude: z.number().min(-90).max(90).optional(),
      longitude: z.number().min(-180).max(180).optional(),
    })
    .optional(),
});
export type StartUploadInput = z.infer<typeof startUploadSchema>;

export type StartUploadResult =
  | { status: "duplicate"; mediaId: string }
  | { status: "single"; jobId: string; url: string; headers: Record<string, string> }
  | { status: "multipart"; jobId: string; partSize: number; totalParts: number; uploadedParts: number[] };

interface JobRow {
  id: string;
  owner_id: string;
  media_id: string;
  provider_id: string;
  object_key: string;
  mode: "single" | "multipart";
  provider_upload_id: string | null;
  part_size_bytes: number | null;
  total_parts: number | null;
  expected_size: number;
  expected_sha256: string;
  status: string;
}

/** The album's creator, or anyone on the trip it belongs to (mirrors public.can_use_album). */
export async function canUseAlbum(userId: string, albumId: string): Promise<boolean> {
  const db = createAdminClient();
  const { data: album } = await db.from("albums").select("owner_id, trip_id").eq("id", albumId).maybeSingle();
  if (!album) return false;
  if (album.owner_id === userId) return true;
  if (!album.trip_id) return false;
  const { data: member } = await db
    .from("trip_members")
    .select("user_id")
    .eq("trip_id", album.trip_id)
    .eq("user_id", userId)
    .maybeSingle();
  return Boolean(member);
}

/** Overridable for tests; production uses the defaults. */
export interface UploadTuning {
  singlePutMax?: number;
  partSize?: number;
}

function planParts(size: number, provider: StorageProvider, preferred = DEFAULT_PART_SIZE) {
  const caps = provider.capabilities;
  let partSize = Math.max(preferred, caps.minPartSizeBytes);
  while (Math.ceil(size / partSize) > caps.maxParts) partSize *= 2;
  return { partSize, totalParts: Math.ceil(size / partSize) };
}

/** Start (or resume) an upload. `userId` must come from a verified session. */
export async function startUpload(userId: string, input: StartUploadInput, tuning: UploadTuning = {}): Promise<StartUploadResult> {
  const db = createAdminClient();
  const { router, registry } = getStorage();

  if (!(await canUseAlbum(userId, input.albumId))) throw new StorageError("INVALID", "Album not found");

  // Same bytes already in this album (from anyone on the trip) → nothing to upload.
  const { data: dup } = await db
    .from("media")
    .select("id")
    .eq("album_id", input.albumId)
    .eq("sha256", input.sha256)
    .eq("status", "ready")
    .limit(1)
    .maybeSingle();
  if (dup) return { status: "duplicate", mediaId: dup.id };

  // Retrying the same file resumes the open job instead of starting over.
  const idempotencyKey = `${input.albumId}:${input.sha256}:${input.sizeBytes}`;
  const { data: existing } = await db
    .from("upload_jobs")
    .select("*")
    .eq("owner_id", userId)
    .eq("idempotency_key", idempotencyKey)
    .maybeSingle<JobRow>();
  if (existing && ["pending", "uploading", "uploaded"].includes(existing.status) && registry.has(existing.provider_id)) {
    return resumeJob(existing, input.mimeType);
  }
  // failed/aborted: start fresh (deleting the unfinished media row also removes its job)
  if (existing) await db.from("media").delete().eq("id", existing.media_id).neq("status", "ready");

  const multipart = input.sizeBytes > (tuning.singlePutMax ?? SINGLE_PUT_MAX);
  const decision = await router.planUpload({
    sizeBytes: input.sizeBytes,
    requires: multipart ? ["multipartUpload", "signedPartUpload"] : ["signedSingleUpload"],
  });
  const providerId = decision.eligible[0];
  if (!providerId) throw new StorageError("NO_PROVIDER", "No storage is available for this file right now");
  decision.selected = providerId;
  const provider = registry.get(providerId);

  const base = {
    owner_id: userId,
    album_id: input.albumId,
    original_filename: input.filename,
    mime_type: input.mimeType,
    size_bytes: input.sizeBytes,
    sha256: input.sha256,
    taken_at: input.takenAt ?? null,
    width: input.details?.width ?? null,
    height: input.details?.height ?? null,
    duration_ms: input.details?.durationMs ?? null,
    status: "uploading",
  };
  let { data: media, error: mediaErr } = await db
    .from("media")
    .insert({
      owner_id: userId,
      album_id: input.albumId,
      original_filename: input.filename,
      mime_type: input.mimeType,
      size_bytes: input.sizeBytes,
      sha256: input.sha256,
      taken_at: input.takenAt ?? null,
      width: input.details?.width ?? null,
      height: input.details?.height ?? null,
      duration_ms: input.details?.durationMs ?? null,
      phash: input.details?.phash ?? null,
      camera_make: input.details?.cameraMake || null,
      camera_model: input.details?.cameraModel || null,
      lens: input.details?.lens || null,
      latitude: input.details?.latitude ?? null,
      longitude: input.details?.longitude ?? null,
      status: "uploading",
    })
    .select("id")
    .single();
  if (mediaErr && isMissingSchema(mediaErr)) {
    // database not updated yet: keep the upload, skip the extra details
    ({ data: media, error: mediaErr } = await db.from("media").insert(base).select("id").single());
  }
  if (mediaErr || !media) throw new Error(`could not create media: ${mediaErr?.message}`);

  const key = originalObjectKey(userId, media.id, input.filename);
  let uploadId: string | null = null;
  let parts: { partSize: number; totalParts: number } | null = null;
  if (multipart) {
    const ref = await provider.createMultipartUpload!({ key, contentType: input.mimeType, metadata: { sha256: input.sha256 } });
    uploadId = ref.uploadId;
    parts = planParts(input.sizeBytes, provider, tuning.partSize);
  }

  const { data: job, error: jobErr } = await db
    .from("upload_jobs")
    .insert({
      owner_id: userId,
      media_id: media.id,
      idempotency_key: idempotencyKey,
      provider_id: providerId,
      object_key: key,
      mode: multipart ? "multipart" : "single",
      provider_upload_id: uploadId,
      part_size_bytes: parts?.partSize ?? null,
      total_parts: parts?.totalParts ?? null,
      expected_size: input.sizeBytes,
      expected_sha256: input.sha256,
      status: "uploading",
      routing_decision: decision,
    })
    .select("*")
    .single<JobRow>();
  if (jobErr || !job) throw new Error(`could not create upload job: ${jobErr?.message}`);

  return resumeJob(job, input.mimeType);
}

async function resumeJob(job: JobRow, mimeType: string): Promise<StartUploadResult> {
  const provider = getStorage().registry.get(job.provider_id);
  if (job.mode === "single") {
    const signed = await provider.createSignedUploadUrl!(job.object_key, {
      expiresInSeconds: SIGNED_URL_TTL,
      contentType: mimeType,
      contentLength: job.expected_size,
      sha256: job.expected_sha256,
    } as Parameters<NonNullable<StorageProvider["createSignedUploadUrl"]>>[1]);
    return { status: "single", jobId: job.id, url: signed.url, headers: signed.headers };
  }
  const listed = await provider.listParts!(ref(job));
  return {
    status: "multipart",
    jobId: job.id,
    partSize: job.part_size_bytes!,
    totalParts: job.total_parts!,
    uploadedParts: listed.map((p) => p.partNumber),
  };
}

function ref(job: JobRow): MultipartUploadRef {
  return { key: job.object_key, uploadId: job.provider_upload_id! };
}

async function loadJob(userId: string, jobId: string): Promise<JobRow> {
  const { data } = await createAdminClient()
    .from("upload_jobs")
    .select("*")
    .eq("id", jobId)
    .eq("owner_id", userId)
    .maybeSingle<JobRow>();
  if (!data) throw new StorageError("NOT_FOUND", "Upload not found");
  return data;
}

/** Signed URLs for multipart parts (1-based part numbers). */
export async function signParts(userId: string, jobId: string, partNumbers: number[]) {
  const job = await loadJob(userId, jobId);
  if (job.mode !== "multipart" || job.status !== "uploading") throw new StorageError("INVALID", "Upload is not accepting parts");
  const provider = getStorage().registry.get(job.provider_id);
  const total = job.total_parts!;
  const partSize = job.part_size_bytes!;
  return Promise.all(
    partNumbers.map(async (n) => {
      if (!Number.isInteger(n) || n < 1 || n > total) throw new StorageError("INVALID", `bad part number ${n}`);
      const contentLength = n < total ? partSize : job.expected_size - partSize * (total - 1);
      const signed = await provider.createSignedPartUrl!(ref(job), n, { expiresInSeconds: SIGNED_URL_TTL, contentLength });
      return { partNumber: n, url: signed.url, headers: signed.headers };
    }),
  );
}

/**
 * Finish an upload. Parts are taken from the provider (not from the browser),
 * the object is verified, and only then is the media marked ready.
 */
export async function completeUpload(userId: string, jobId: string) {
  const db = createAdminClient();
  const job = await loadJob(userId, jobId);
  if (job.status === "completed") return { mediaId: job.media_id, verified: true };
  const provider = getStorage().registry.get(job.provider_id);

  await db.from("upload_jobs").update({ status: "verifying", attempts: 1 }).eq("id", job.id);
  try {
    if (job.mode === "multipart") {
      const parts = await provider.listParts!(ref(job));
      if (parts.length !== job.total_parts) {
        throw new StorageError("INVALID", `only ${parts.length} of ${job.total_parts} parts uploaded`);
      }
      await provider.completeMultipartUpload!(ref(job), parts);
    }
    const mode = job.expected_size <= FULL_VERIFY_MAX ? "full" : "metadata";
    const result = await verifyObject(provider, job.object_key, { sizeBytes: job.expected_size, sha256: job.expected_sha256 }, mode);
    if (!result.ok) throw new StorageError("CHECKSUM_MISMATCH", `verification failed: ${result.reason}`);

    const now = new Date().toISOString();
    const { error: repErr } = await db.from("media_replicas").upsert({
      media_id: job.media_id,
      provider_id: job.provider_id,
      object_key: job.object_key,
      is_primary: true,
      verified_at: now,
      verify_mode: mode,
    });
    if (repErr) throw new Error(repErr.message);
    await db.from("media").update({ status: "ready" }).eq("id", job.media_id);
    await db.from("upload_jobs").update({ status: "completed", completed_at: now, last_error: null }).eq("id", job.id);
    return { mediaId: job.media_id, verified: true, verifyMode: mode };
  } catch (err) {
    const message = err instanceof StorageError ? `${err.code}: ${err.message}` : "verification error";
    const keepGoing = err instanceof StorageError && err.code === "INVALID"; // missing parts: client can still send them
    await db.from("upload_jobs").update({ status: keepGoing ? "uploading" : "failed", last_error: message }).eq("id", job.id);
    if (!keepGoing) {
      await db.from("media").update({ status: "failed" }).eq("id", job.media_id);
      await provider.deleteObject(job.object_key).catch(() => undefined); // never keep unverified bytes
    }
    throw err;
  }
}

export async function abortUpload(userId: string, jobId: string) {
  const db = createAdminClient();
  const job = await loadJob(userId, jobId);
  if (job.status === "completed") return;
  const provider = getStorage().registry.get(job.provider_id);
  if (job.mode === "multipart") await provider.abortMultipartUpload!(ref(job)).catch(() => undefined);
  else await provider.deleteObject(job.object_key).catch(() => undefined);
  await db.from("upload_jobs").update({ status: "aborted" }).eq("id", job.id);
  await db.from("media").delete().eq("id", job.media_id).eq("status", "uploading");
}
