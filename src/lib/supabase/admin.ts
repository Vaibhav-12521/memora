import "server-only";
import { createClient } from "@supabase/supabase-js";

/**
 * Privileged Supabase client (secret key — bypasses RLS). Server-only.
 * Use it only for writes users must not make themselves: marking uploads verified,
 * recording replicas, creating share links. Always check the user's identity first.
 */
export function createAdminClient() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const secret = process.env.SUPABASE_SECRET_KEY;
  if (!url || !secret) throw new Error("SUPABASE_SECRET_KEY is not set (server env only)");
  return createClient(url, secret, { auth: { persistSession: false, autoRefreshToken: false } });
}
