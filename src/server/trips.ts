import "server-only";
import { createHash, createHmac } from "node:crypto";
import { StorageError } from "@/server/storage";

/**
 * Trip invite links. The token in a link is HMAC(secret, trip id + when the link was made),
 * so the owner can copy the same link again later, making a new link turns the old one off,
 * and the database only ever stores SHA-256(token).
 */
function secret(): string {
  const s = process.env.MEMORA_INVITE_SECRET;
  if (!s || s.length < 32) throw new StorageError("NOT_CONFIGURED", "Invite links need MEMORA_INVITE_SECRET in the server environment");
  return s;
}

export function inviteToken(tripId: string, createdAt: string): string {
  return createHmac("sha256", secret()).update(`trip-invite:${tripId}:${new Date(createdAt).toISOString()}`).digest("base64url");
}

export function tokenHash(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

export const isTokenShaped = (t: string) => /^[A-Za-z0-9_-]{43}$/.test(t);
