import type { NextRequest } from "next/server";
import { withUser } from "@/server/api";
import { completeUpload } from "@/server/uploads";

/** Finish and verify an upload. Media becomes visible only after verification passes. */
export async function POST(_request: NextRequest, ctx: RouteContext<"/api/uploads/[id]/complete">) {
  const { id } = await ctx.params;
  return withUser((userId) => completeUpload(userId, id));
}
