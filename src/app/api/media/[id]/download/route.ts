import { NextResponse, type NextRequest } from "next/server";
import { getUser } from "@/server/auth";
import { getStorage } from "@/server/storage";

/** Download an original: checks ownership (RLS), then redirects to a short-lived signed URL from the best replica. */
export async function GET(_request: NextRequest, ctx: RouteContext<"/api/media/[id]/download">) {
  const { id } = await ctx.params;
  const { supabase, user } = await getUser();
  if (!user) return NextResponse.json({ error: "Sign in first" }, { status: 401 });

  const { data: media } = await supabase
    .from("media")
    .select("original_filename, status, media_replicas(provider_id, object_key, verified_at)")
    .eq("id", id)
    .maybeSingle();
  if (!media || media.status !== "ready") return NextResponse.json({ error: "Not found" }, { status: 404 });

  const replicas = media.media_replicas.map((r) => ({ providerId: r.provider_id, key: r.object_key, verified: Boolean(r.verified_at) }));
  try {
    const { url } = await getStorage().router.signedDownload(replicas, {
      expiresInSeconds: 300,
      downloadFilename: media.original_filename,
    });
    return NextResponse.redirect(url.url);
  } catch {
    return NextResponse.json({ error: "No storage copy is available right now" }, { status: 503 });
  }
}
