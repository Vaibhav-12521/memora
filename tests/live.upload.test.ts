/**
 * End-to-end upload flow against the REAL Supabase project and storage in .env.local.
 *   npm run test:live
 * Creates a throwaway user + album, uploads, then deletes the user, its rows and its objects.
 */
import { randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createAdminClient } from "@/lib/supabase/admin";
import { sha256Hex } from "@/server/storage/checksum";
import { getStorage } from "@/server/storage";
import { completeUpload, signParts, startUpload } from "@/server/uploads";

const live =
  process.env.MEMORA_LIVE_TESTS === "1" && !!process.env.SUPABASE_SECRET_KEY && !!process.env.NEXT_PUBLIC_SUPABASE_URL;
const MiB = 1024 * 1024;

describe.skipIf(!live)("upload flow (LIVE: Supabase + storage)", () => {
  const db = live ? createAdminClient() : (null as never);
  let userId = "";
  let albumId = "";
  const objects: { providerId: string; key: string }[] = [];

  beforeAll(async () => {
    const { data, error } = await db.auth.admin.createUser({ email: `memora-test-${randomUUID()}@example.com`, email_confirm: true });
    if (error) throw error;
    userId = data.user.id;
    const { data: album, error: aErr } = await db.from("albums").insert({ owner_id: userId, title: "Live test" }).select("id").single();
    if (aErr) throw aErr;
    albumId = album.id;
  }, 30_000);

  afterAll(async () => {
    const { data: reps } = await db.from("media_replicas").select("provider_id, object_key, media!inner(owner_id)").eq("media.owner_id", userId);
    for (const r of reps ?? []) objects.push({ providerId: r.provider_id, key: r.object_key });
    const { data: jobs } = await db.from("upload_jobs").select("provider_id, object_key").eq("owner_id", userId);
    for (const j of jobs ?? []) if (j.object_key) objects.push({ providerId: j.provider_id, key: j.object_key });
    const { registry } = getStorage();
    for (const o of objects) if (registry.has(o.providerId)) await registry.get(o.providerId).deleteObject(o.key).catch(() => {});
    if (userId) await db.auth.admin.deleteUser(userId); // cascades profile, album, media, jobs
  }, 60_000);

  it("single upload: browser PUT → verify (full) → media ready with a verified primary replica", async () => {
    const body = randomBytes(200 * 1024);
    const sha256 = sha256Hex(body);
    const start = await startUpload(userId, { albumId, filename: "IMG_0001.JPG", sizeBytes: body.length, mimeType: "image/jpeg", sha256 });
    expect(start.status).toBe("single");
    if (start.status !== "single") return;

    const res = await fetch(start.url, { method: "PUT", headers: start.headers, body });
    expect(res.status, await res.text()).toBeLessThan(300);

    const done = await completeUpload(userId, start.jobId);
    expect(done).toMatchObject({ verified: true, verifyMode: "full" });
    const { data: media } = await db.from("media").select("status, media_replicas(is_primary, verified_at, verify_mode)").eq("id", done.mediaId).single();
    expect(media?.status).toBe("ready");
    expect(media?.media_replicas).toEqual([expect.objectContaining({ is_primary: true, verify_mode: "full" })]);

    const { data: usage } = await db.from("storage_usage").select("bytes, object_count").eq("owner_id", userId);
    expect(usage).toEqual([{ bytes: body.length, object_count: 1 }]);

    // Uploading the same bytes again is recognised, not stored twice.
    const again = await startUpload(userId, { albumId, filename: "copy.jpg", sizeBytes: body.length, mimeType: "image/jpeg", sha256 });
    expect(again).toEqual({ status: "duplicate", mediaId: done.mediaId });
  }, 60_000);

  it("storage refuses a body that doesn't match the declared checksum; nothing becomes ready", async () => {
    const body = randomBytes(64 * 1024);
    const claimed = sha256Hex(randomBytes(16));
    const start = await startUpload(userId, { albumId, filename: "tampered.jpg", sizeBytes: body.length, mimeType: "image/jpeg", sha256: claimed });
    if (start.status !== "single") throw new Error("expected single");
    const res = await fetch(start.url, { method: "PUT", headers: start.headers, body });
    expect(res.status).toBeGreaterThanOrEqual(400);
    await expect(completeUpload(userId, start.jobId)).rejects.toThrow();
    const { data: job } = await db.from("upload_jobs").select("status, media(status)").eq("id", start.jobId).single();
    expect(job?.status).toBe("failed");
  }, 60_000);

  it("multipart: signed parts, resume after an interruption, complete → verified", async () => {
    const body = randomBytes(11 * MiB);
    const sha256 = sha256Hex(body);
    const input = { albumId, filename: "VID_0001.MOV", sizeBytes: body.length, mimeType: "video/quicktime", sha256 };
    const tuning = { singlePutMax: MiB, partSize: 5 * MiB };

    const start = await startUpload(userId, input, tuning);
    if (start.status !== "multipart") throw new Error("expected multipart");
    expect(start.totalParts).toBe(3);

    const putPart = async (n: number) => {
      const [signed] = await signParts(userId, start.jobId, [n]);
      const from = (n - 1) * start.partSize;
      const res = await fetch(signed.url, { method: "PUT", headers: signed.headers, body: body.subarray(from, from + start.partSize) });
      expect(res.status, await res.text()).toBeLessThan(300);
    };

    await putPart(1);
    // "Browser closed" — starting again resumes the same job and reports part 1 as done.
    const resumed = await startUpload(userId, input, tuning);
    expect(resumed).toMatchObject({ status: "multipart", jobId: start.jobId, uploadedParts: [1] });

    // Completing early is refused but the job stays open.
    await expect(completeUpload(userId, start.jobId)).rejects.toThrow(/parts uploaded/);

    await putPart(2);
    await putPart(3);
    const done = await completeUpload(userId, start.jobId);
    expect(done).toMatchObject({ verified: true, verifyMode: "full" });
  }, 180_000);

  it("another user cannot touch this user's upload", async () => {
    const body = randomBytes(1024);
    const start = await startUpload(userId, { albumId, filename: "x.jpg", sizeBytes: body.length, mimeType: "image/jpeg", sha256: sha256Hex(body) });
    if (start.status !== "single") throw new Error("expected single");
    await expect(completeUpload(randomUUID(), start.jobId)).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(startUpload(randomUUID(), { albumId, filename: "x.jpg", sizeBytes: 1, mimeType: "image/jpeg", sha256: sha256Hex(body) })).rejects.toMatchObject({ code: "INVALID" });
  }, 60_000);
});
