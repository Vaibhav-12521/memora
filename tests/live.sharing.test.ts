/**
 * Shared trips against the REAL Supabase project and storage in .env.local.
 *   npm run test:live
 * Three throwaway accounts (owner, friend, stranger) sign in for real, so row-level
 * security applies. Everything is deleted afterwards.
 */
import { randomBytes, randomUUID } from "node:crypto";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createAdminClient } from "@/lib/supabase/admin";
import { sha256Hex } from "@/server/storage/checksum";
import { getStorage } from "@/server/storage";
import { inviteToken, tokenHash } from "@/server/trips";
import { completeUpload, startUpload } from "@/server/uploads";

const live =
  process.env.MEMORA_LIVE_TESTS === "1" &&
  !!process.env.SUPABASE_SECRET_KEY &&
  !!process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY &&
  !!process.env.MEMORA_INVITE_SECRET;

describe.skipIf(!live)("shared trips (LIVE: Supabase + storage)", () => {
  const admin = live ? createAdminClient() : (null as never);
  const people: { id: string; email: string; db: SupabaseClient }[] = [];
  let tripId = "";
  let albumId = "";

  async function signIn() {
    const email = `memora-test-${randomUUID()}@example.com`;
    const { data, error } = await admin.auth.admin.createUser({ email, email_confirm: true });
    if (error) throw error;
    const link = await admin.auth.admin.generateLink({ type: "magiclink", email });
    const db = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY!, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
    const { error: e2 } = await db.auth.verifyOtp({ type: "magiclink", token_hash: link.data.properties!.hashed_token });
    if (e2) throw e2;
    const p = { id: data.user.id, email, db };
    people.push(p);
    return p;
  }

  async function upload(userId: string, name: string) {
    const body = randomBytes(1500);
    const s = await startUpload(userId, { albumId, filename: name, sizeBytes: body.length, mimeType: "image/jpeg", sha256: sha256Hex(body) });
    if (s.status !== "single") throw new Error(s.status);
    expect((await fetch(s.url, { method: "PUT", headers: s.headers, body })).status).toBeLessThan(300);
    return (await completeUpload(userId, s.jobId)).mediaId;
  }

  beforeAll(async () => {
    await signIn();
    await signIn();
    await signIn();
  }, 60_000);

  afterAll(async () => {
    const { registry } = getStorage();
    for (const p of people) {
      const { data: reps } = await admin.from("media_replicas").select("provider_id, object_key, media!inner(owner_id)").eq("media.owner_id", p.id);
      for (const r of reps ?? []) await registry.get(r.provider_id).deleteObject(r.object_key).catch(() => {});
    }
    if (tripId) await admin.from("trips").delete().eq("id", tripId);
    for (const p of people) await admin.auth.admin.deleteUser(p.id);
  }, 60_000);

  it("owner adds a friend by email; the friend sees the trip and adds photos to the owner's album", async () => {
    const [owner, friend, stranger] = people;
    const { data: trip } = await owner.db.from("trips").insert({ owner_id: owner.id, title: "Goa" }).select("id").single();
    tripId = trip!.id;
    const { data: album } = await owner.db.from("albums").insert({ owner_id: owner.id, trip_id: tripId, title: "Beach" }).select("id").single();
    albumId = album!.id;
    const ownerPhoto = await upload(owner.id, "owner.jpg");

    const { data: added } = await owner.db.rpc("invite_to_trip", { t: tripId, invitee_email: friend.email.toUpperCase() });
    expect(added).toBe("added");
    const { data: seen } = await friend.db.from("media").select("id").eq("album_id", albumId);
    expect(seen?.map((m) => m.id)).toEqual([ownerPhoto]);

    const friendPhoto = await upload(friend.id, "friend.jpg");
    const { data: both } = await owner.db.from("media").select("id").eq("album_id", albumId);
    expect(both).toHaveLength(2);
    expect(friendPhoto).toBeTruthy();

    // a stranger can't upload into it or see it
    await expect(startUpload(stranger.id, { albumId, filename: "x.jpg", sizeBytes: 1, mimeType: "image/jpeg", sha256: "a".repeat(64) })).rejects.toMatchObject({ code: "INVALID" });
    const { data: none } = await stranger.db.from("media").select("id").eq("album_id", albumId);
    expect(none).toEqual([]);
  }, 120_000);

  it("an invite link lets someone join; turning it off stops it", async () => {
    const [owner, , stranger] = people;
    const now = new Date().toISOString();
    const token = inviteToken(tripId, now);
    await owner.db.from("trips").update({ invite_token_hash: tokenHash(token), invite_created_at: now }).eq("id", tripId);
    const { data: joined } = await stranger.db.rpc("join_trip", { token_hash: tokenHash(token) });
    expect(joined).toBe(tripId);
    const { data: visible } = await stranger.db.from("media").select("id").eq("album_id", albumId);
    expect(visible).toHaveLength(2);

    await owner.db.from("trip_members").delete().eq("trip_id", tripId).eq("user_id", stranger.id);
    await owner.db.from("trips").update({ invite_token_hash: null, invite_created_at: null }).eq("id", tripId);
    const { data: again } = await stranger.db.rpc("join_trip", { token_hash: tokenHash(token) });
    expect(again).toBeNull();
    const { data: gone } = await stranger.db.from("media").select("id").eq("album_id", albumId);
    expect(gone).toEqual([]);
  }, 60_000);
});
