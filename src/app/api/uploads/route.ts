import type { NextRequest } from "next/server";
import { withUser } from "@/server/api";
import { startUpload, startUploadSchema } from "@/server/uploads";

/** Start or resume an upload. Returns a signed URL (small files) or a multipart plan. */
export async function POST(request: NextRequest) {
  const body = await request.json().catch(() => null);
  return withUser((userId) => startUpload(userId, startUploadSchema.parse(body)));
}
