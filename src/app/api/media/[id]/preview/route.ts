import { NextResponse, type NextRequest } from "next/server";
import { withUser } from "@/server/api";
import { PREVIEW_LIMITS, savePreview } from "@/server/previews";
import { StorageError } from "@/server/storage";

/** POST raw JPEG bytes: /api/media/:id/preview?variant=thumb|display */
export async function POST(request: NextRequest, ctx: RouteContext<"/api/media/[id]/preview">) {
  const { id } = await ctx.params;
  const variant = request.nextUrl.searchParams.get("variant");
  if (variant !== "thumb" && variant !== "display") return NextResponse.json({ error: "Unknown preview" }, { status: 400 });
  const declared = Number(request.headers.get("content-length") ?? 0);
  if (declared > PREVIEW_LIMITS[variant]) return NextResponse.json({ error: "Preview is too large" }, { status: 413 });
  return withUser(async (userId) => {
    const body = new Uint8Array(await request.arrayBuffer());
    if (body.byteLength > PREVIEW_LIMITS[variant]) throw new StorageError("INVALID", "Preview is too large");
    return savePreview(userId, id, variant, body);
  });
}
