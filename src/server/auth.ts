import "server-only";
import { redirect } from "next/navigation";
import { connection } from "next/server";
import { createClient } from "@/lib/supabase/server";

/** The signed-in user, verified with Supabase Auth, or null. */
export async function getUser() {
  // Per-request: auth reads cookies and the clock, so never prerender past this point.
  await connection();
  const supabase = await createClient();
  const { data } = await supabase.auth.getUser();
  return { supabase, user: data.user };
}

/** For pages: the signed-in user, or a redirect to /login. */
export async function requireUser() {
  const { supabase, user } = await getUser();
  if (!user) redirect("/login");
  return { supabase, user };
}
