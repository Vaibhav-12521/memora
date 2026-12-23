/**
 * Previews + sorting against the REAL Supabase project and storage in .env.local.
 *   npm run test:live
 * Signs in as a throwaway user (so row-level security applies), uploads tiny files,
 * stores previews, sorts, moves, exports; then deletes the user, its rows and its objects.
 */
import { randomBytes, randomUUID } from "node:crypto";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createAdminClient } from "@/lib/supabase/admin";
import { sha256Hex } from "@/server/storage/checksum";
import { getStorage, previewObjectKey } from "@/server/storage";
import { savePreview, signPreview } from "@/server/previews";
import { clearDuplicate, moveMedia, sortAlbum } from "@/server/sorting";
import { completeUpload, startUpload, type StartUploadInput } from "@/server/uploads";

const live =
  process.env.MEMORA_LIVE_TESTS === "1" &&
  !!process.env.SUPABASE_SECRET_KEY &&
  !!process.env.NEXT_PUBLIC_SUPABASE_URL &&
  !!process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;

// smallest valid JPEG (1×1)
const JPEG = Buffer.from(
  "/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////wgALCAABAAEBAREA/8QAFBABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQABPxA=",
  "base64",
);

describe.skipIf(!live)("previews + sorting (LIVE: Supabase + storage)", () => {
  const admin = live ? createAdminClient() : (null as never);
  let user: SupabaseClient;
  let userId = "";
  let albumId = "";

  async function upload(filename: string, mimeType: string, details: StartUploadInput["details"] = {}, body = randomBytes(2048)) {
    const start = await startUpload(userId, { albumId, filename, sizeBytes: body.length, mimeType, sha256: sha256Hex(body), details });
    if (start.status !== "single") throw new Error(`expected single upload, got ${start.status}`);
    const res = await fetch(start.url, { method: "PUT", headers: start.headers, body });
    expect(res.status).toBeLessThan(300);
    return (await completeUpload(userId, start.jobId)).mediaId;
  }

  beforeAll(async () => {
    const email = `memora-test-${randomUUID()}@example.com`;
    const { data, error } = await admin.auth.admin.createUser({ email, email_confirm: true });
    if (error) throw error;
    userId = data.user.id;
    const link = await admin.auth.admin.generateLink({ type: "magiclink", email });
    if (link.error) throw link.error;
    user = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY!, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
    const { error: otpErr } = await user.auth.verifyOtp({ type: "magiclink", token_hash: link.data.properties.hashed_token });
    if (otpErr) throw otpErr;
    const { data: album, error: aErr } = await user.from("albums").insert({ owner_id: userId, title: "Sorting test" }).select("id").single();
    if (aErr) throw aErr;
    albumId = album.id;
  }, 60_000);

  afterAll(async () => {
    if (!userId) return;
    const { registry } = getStorage();
    const { data: media } = await admin
      .from("media")
      .select("id, thumb_provider_id, media_replicas(provider_id, object_key)")
      .eq("owner_id", userId);
    for (const m of media ?? []) {
      for (const r of m.media_replicas) if (registry.has(r.provider_id)) await registry.get(r.provider_id).deleteObject(r.object_key).catch(() => {});
      if (m.thumb_provider_id) await registry.get(m.thumb_provider_id).deleteObject(previewObjectKey(userId, m.id, "thumb")).catch(() => {});
    }
    const { data: jobs } = await admin.from("upload_jobs").select("provider_id, object_key").eq("owner_id", userId);
    for (const j of jobs ?? []) if (registry.has(j.provider_id)) await registry.get(j.provider_id).deleteObject(j.object_key).catch(() => {});
    await admin.auth.admin.deleteUser(userId);
  }, 60_000);

  it("a new person gets the 14 default folders", async () => {
    const { data } = await user.from("categories").select("key");
    expect(data).toHaveLength(14);
  });

  it("stores camera details from the upload, and a preview next to the original", async () => {
    const id = await upload("IMG_0001.JPG", "image/jpeg", {
      width: 4032,
      height: 3024,
      phash: "f0f0f0f0f0f0f0f0",
      cameraMake: "Apple",
      cameraModel: "iPhone 13",
      lens: "iPhone 13 back camera 5.1mm f/1.6",
      latitude: 29.3803,
      longitude: 79.4636,
    });
    await expect(savePreview(userId, id, "thumb", new Uint8Array(JPEG))).resolves.toEqual({ variant: "thumb", stored: true });
    await expect(savePreview(userId, id, "thumb", new TextEncoder().encode("<svg/>"))).rejects.toMatchObject({ code: "INVALID" });
    await expect(savePreview(randomUUID(), id, "thumb", new Uint8Array(JPEG))).rejects.toMatchObject({ code: "NOT_FOUND" });

    const { data: m } = await user.from("media").select("camera_model, latitude, phash, thumb_provider_id").eq("id", id).single();
    expect(m).toMatchObject({ camera_model: "iPhone 13", latitude: 29.3803, phash: "f0f0f0f0f0f0f0f0" });
    const url = await signPreview(userId, id, "thumb", m!.thumb_provider_id);
    const res = await fetch(url!);
    expect(Buffer.from(await res.arrayBuffer()).equals(JPEG)).toBe(true);
  }, 90_000);

  it("sorts by rules, finds near-duplicates, keeps manual moves, and only touches labels", async () => {
    const shot = await upload("Screenshot_20261223-101010.png", "image/png", { width: 1080, height: 2400 });
    const selfie = await upload("IMG_0002.HEIC", "image/heic", { cameraMake: "Apple", lens: "iPhone 13 front camera 2.71mm f/2.2" });
    const burst = await upload("IMG_0003.JPG", "image/jpeg", { cameraMake: "Apple", phash: "f0f0f0f0f0f0f0f1" }, randomBytes(1024));
    const clip = await upload("VID_0001.MOV", "video/quicktime");

    const result = await sortAlbum(user, userId, albumId);
    const byId = new Map(result.files.map((f) => [f.id, f]));
    expect(byId.get(shot)?.key).toBe("screenshots");
    expect(byId.get(selfie)?.key).toBe("selfies");
    expect(byId.get(clip)?.key).toBe("vclips");
    expect(byId.get(burst)?.duplicateOf).toBeTruthy(); // 1 bit from IMG_0001, smaller file → marked, not deleted
    expect(result.duplicates).toBe(1);

    // a hand-made choice survives the next sort
    await moveMedia(user, [burst], "travel");
    await clearDuplicate(user, [burst]);
    const again = await sortAlbum(user, userId, albumId);
    expect(again.files.find((f) => f.id === burst)).toMatchObject({ key: "travel", manual: true });
    expect(again.keptManual).toBe(1);

    // the person can't write server-only details, even through sorting's client
    const { error } = await user.from("media").update({ phash: "0000000000000000" }).eq("id", burst);
    expect(error?.code).toBe("42501");
    const { count } = await user.from("media").select("id", { count: "exact", head: true }).eq("album_id", albumId).eq("status", "ready");
    expect(count).toBe(5); // nothing removed by sorting
  }, 180_000);

  it("another person can't see or sort this album", async () => {
    const stranger = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY!, {
      auth: { persistSession: false },
    });
    await expect(sortAlbum(stranger, randomUUID(), albumId)).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(await moveMedia(stranger, [randomUUID()], null)).toBe(0);
  }, 30_000);
});
