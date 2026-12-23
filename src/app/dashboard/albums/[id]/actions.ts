"use server";

import { z } from "zod";
import { getUser } from "@/server/auth";
import { clearDuplicate, moveMedia, sortAlbum, type SortResult } from "@/server/sorting";
import { isStorageError } from "@/server/storage";

type Result<T> = { ok: true; value: T } | { ok: false; error: string };

async function run<T>(
  fn: (supabase: Awaited<ReturnType<typeof getUser>>["supabase"], userId: string) => Promise<T>,
): Promise<Result<T>> {
  const { supabase, user } = await getUser();
  if (!user) return { ok: false, error: "Sign in first" };
  try {
    return { ok: true, value: await fn(supabase, user.id) };
  } catch (err) {
    if (err instanceof z.ZodError) return { ok: false, error: "Invalid request" };
    if (isStorageError(err)) return { ok: false, error: err.message };
    console.error("[sorting]", err instanceof Error ? err.message : err);
    return { ok: false, error: "Something went wrong" };
  }
}

const ids = z.array(z.uuid()).min(1).max(1000);
const folderKey = z.string().regex(/^[a-z0-9][a-z0-9-]{0,39}$/).nullable();

export async function sortAlbumAction(albumId: string): Promise<Result<SortResult>> {
  return run((supabase, userId) => sortAlbum(supabase, userId, z.uuid().parse(albumId)));
}

export async function moveAction(mediaIds: string[], key: string | null): Promise<Result<number>> {
  return run((supabase) => moveMedia(supabase, ids.parse(mediaIds), folderKey.parse(key)));
}

export async function notDuplicateAction(mediaIds: string[]): Promise<Result<null>> {
  return run(async (supabase) => {
    await clearDuplicate(supabase, ids.parse(mediaIds));
    return null;
  });
}
