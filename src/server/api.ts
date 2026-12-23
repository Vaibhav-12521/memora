import "server-only";
import { NextResponse } from "next/server";
import { z } from "zod";
import { isStorageError } from "@/server/storage";
import { getUser } from "@/server/auth";

const STATUS: Record<string, number> = {
  NOT_FOUND: 404,
  INVALID: 400,
  CHECKSUM_MISMATCH: 422,
  CONFLICT: 409,
  NO_PROVIDER: 503,
  UNAVAILABLE: 503,
  AUTH: 502,
  QUOTA: 507,
  UNSUPPORTED: 501,
};

/** Wrap a route handler: require a signed-in user, return safe JSON errors (never internals or secrets). */
export function withUser<T>(handler: (userId: string) => Promise<T>) {
  return (async () => {
    const { user } = await getUser();
    if (!user) return NextResponse.json({ error: "Sign in first" }, { status: 401 });
    try {
      return NextResponse.json(await handler(user.id));
    } catch (err) {
      if (err instanceof z.ZodError) return NextResponse.json({ error: "Invalid request" }, { status: 400 });
      if (isStorageError(err)) {
        return NextResponse.json({ error: err.message, code: err.code }, { status: STATUS[err.code] ?? 500 });
      }
      console.error("[api]", err instanceof Error ? err.message : err);
      return NextResponse.json({ error: "Something went wrong" }, { status: 500 });
    }
  })();
}
