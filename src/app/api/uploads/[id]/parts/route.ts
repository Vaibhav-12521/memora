import type { NextRequest } from "next/server";
import { z } from "zod";
import { withUser } from "@/server/api";
import { signParts } from "@/server/uploads";

const schema = z.object({ partNumbers: z.array(z.number().int().positive()).min(1).max(50) });

/** Signed URLs for a batch of multipart parts. */
export async function POST(request: NextRequest, ctx: RouteContext<"/api/uploads/[id]/parts">) {
  const { id } = await ctx.params;
  const body = await request.json().catch(() => null);
  return withUser((userId) => signParts(userId, id, schema.parse(body).partNumbers));
}
