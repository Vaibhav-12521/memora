import { NextResponse, type NextRequest } from "next/server";
import { getUser } from "@/server/auth";
import { getStorage, previewObjectKey } from "@/server/storage";

/**
 * Open a file for viewing (not downloading): ?v=original|display|thumb.
 * Checks ownership through RLS, then redirects to a short-lived signed URL.
 */
export async function GET(request: NextRequest, ctx: RouteContext<"/api/media/[id]/view">) {
  const { id } = await ctx.params;
  const v = request.nextUrl.searchParams.get("v") ?? "original";
  const { supabase, user } = await getUser();
  if (!user) return NextResponse.json({ error: "Sign in first" }, { status: 401 });

  const { data: media } = await supabase
    .from("media")
    .select("owner_id, status, media_replicas(provider_id, object_key, verified_at)")
    .eq("id", id)
    .maybeSingle();
  if (!media || media.status !== "ready") return NextResponse.json({ error: "Not found" }, { status: 404 });

  let replicas;
  if (v === "thumb" || v === "display") {
    const column = v === "thumb" ? "thumb_provider_id" : "display_provider_id";
    const { data: preview } = await supabase.from("media").select(column).eq("id", id).maybeSingle();
    const providerId = (preview as Record<string, string | null> | null)?.[column];
    if (!providerId) return NextResponse.json({ error: "No preview" }, { status: 404 });
    replicas = [{ providerId, key: previewObjectKey(media.owner_id, id, v), verified: true }];
  } else {
    replicas = media.media_replicas.map((r) => ({ providerId: r.provider_id, key: r.object_key, verified: Boolean(r.verified_at) }));
  }
  try {
    const { url } = await getStorage().router.signedDownload(replicas, { expiresInSeconds: 600 });
    return NextResponse.redirect(url.url);
  } catch {
    return NextResponse.json({ error: "No storage copy is available right now" }, { status: 503 });
  }
}
