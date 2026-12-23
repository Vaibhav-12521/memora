import type { NextRequest } from "next/server";
import { withUser } from "@/server/api";
import { abortUpload } from "@/server/uploads";

/** Cancel an upload and discard anything already stored for it. */
export async function DELETE(_request: NextRequest, ctx: RouteContext<"/api/uploads/[id]">) {
  const { id } = await ctx.params;
  return withUser(async (userId) => {
    await abortUpload(userId, id);
    return { ok: true };
  });
}
