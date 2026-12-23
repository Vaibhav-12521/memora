import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { findDuplicates } from "@/lib/sorting/duplicates";
import { rulesClassifier } from "@/lib/sorting/rules";
import type { Category, Classifier, SortItem } from "@/lib/sorting/types";
import { StorageError } from "@/server/storage";

/**
 * Sorting runs with the signed-in person's own database client, so row-level security
 * and the column grants decide what it may change: only folder and duplicate labels.
 */

export interface SortedFile {
  id: string;
  key: string | null;
  reason: string;
  duplicateOf: string | null;
  manual: boolean;
}

export interface SortResult {
  files: SortedFile[];
  sorted: number;
  toSort: number;
  duplicates: number;
  keptManual: number;
}

const MEDIA_COLUMNS =
  "id, original_filename, mime_type, size_bytes, sha256, phash, width, height, camera_make, camera_model, lens, created_at, category_key, sort_source";

interface MediaSortRow {
  id: string;
  original_filename: string;
  mime_type: string;
  size_bytes: number;
  sha256: string;
  phash: string | null;
  width: number | null;
  height: number | null;
  camera_make: string | null;
  camera_model: string | null;
  lens: string | null;
  created_at: string;
  category_key: string | null;
  sort_source: string | null;
}

/** True when the sorting migration hasn't been applied to this database yet. */
export function isMissingSchema(error: { code?: string; message?: string } | null | undefined): boolean {
  if (!error) return false;
  return ["PGRST204", "PGRST205", "42P01", "42703"].includes(error.code ?? "") || /schema cache|does not exist/i.test(error.message ?? "");
}

export async function loadCategories(supabase: SupabaseClient): Promise<Category[]> {
  const { data, error } = await supabase.from("categories").select("key, kind, label, emoji, rule, position").order("position");
  if (isMissingSchema(error)) return [];
  if (error) throw new Error(error.message);
  return (data ?? []) as Category[];
}

export async function sortAlbum(
  supabase: SupabaseClient,
  userId: string,
  albumId: string,
  classifier: Classifier = rulesClassifier,
): Promise<SortResult> {
  const { data: album } = await supabase.from("albums").select("id").eq("id", albumId).maybeSingle();
  if (!album) throw new StorageError("NOT_FOUND", "Album not found");
  const probe = await supabase.from("categories").select("key").limit(1);
  if (isMissingSchema(probe.error)) throw new StorageError("UNSUPPORTED", "Sorting needs the latest database update first");

  const [{ data, error }, categories] = await Promise.all([
    // In a shared album each person sorts their own photos into their own folders.
    supabase.from("media").select(MEDIA_COLUMNS).eq("album_id", albumId).eq("owner_id", userId).eq("status", "ready").order("created_at"),
    loadCategories(supabase),
  ]);
  if (error) throw new Error(error.message);
  const rows = (data ?? []) as MediaSortRow[];
  const items: SortItem[] = rows.map((r) => ({
    id: r.id,
    filename: r.original_filename,
    mimeType: r.mime_type,
    sizeBytes: Number(r.size_bytes),
    sha256: r.sha256,
    phash: r.phash,
    width: r.width,
    height: r.height,
    cameraMake: r.camera_make,
    cameraModel: r.camera_model,
    lens: r.lens,
    createdAt: r.created_at,
  }));

  // Files someone moved by hand keep their folder; the sorter only fills in the rest.
  const manual = new Set(rows.filter((r) => r.sort_source === "manual").map((r) => r.id));
  const assignments = await classifier.classify(items.filter((i) => !manual.has(i.id)), categories);
  const dupes = findDuplicates(items);
  const now = new Date().toISOString();

  // One UPDATE per distinct outcome instead of one per file.
  const batches = new Map<string, { patch: Record<string, unknown>; ids: string[] }>();
  const add = (patch: Record<string, unknown>, id: string) => {
    const k = JSON.stringify(patch);
    const b = batches.get(k) ?? { patch, ids: [] };
    b.ids.push(id);
    batches.set(k, b);
  };
  const files: SortedFile[] = [];
  for (const r of rows) {
    const dup = dupes.get(r.id) ?? null;
    const a = manual.has(r.id) ? null : assignments.get(r.id);
    const patch: Record<string, unknown> = { duplicate_of: dup?.keeperId ?? null, duplicate_kind: dup?.kind ?? null };
    if (a) Object.assign(patch, { category_key: a.key, sort_source: classifier.id, sort_reason: a.reason });
    add(patch, r.id);
    files.push({
      id: r.id,
      key: manual.has(r.id) ? r.category_key : (a?.key ?? null),
      reason: manual.has(r.id) ? "Moved by you" : (a?.reason ?? ""),
      duplicateOf: dup?.keeperId ?? null,
      manual: manual.has(r.id),
    });
  }
  for (const { patch, ids } of batches.values()) {
    for (let i = 0; i < ids.length; i += 200) {
      const { error: upErr } = await supabase.from("media").update({ ...patch, sorted_at: now }).in("id", ids.slice(i, i + 200));
      if (upErr) throw new Error(upErr.message);
    }
  }

  return {
    files,
    sorted: files.filter((f) => f.key).length,
    toSort: files.filter((f) => !f.key).length,
    duplicates: dupes.size,
    keptManual: manual.size,
  };
}

/** Move files into a folder (or back to "To sort" with null). Remembered as a manual choice. */
export async function moveMedia(supabase: SupabaseClient, ids: string[], key: string | null) {
  if (ids.length === 0) return 0;
  const { data, error } = await supabase
    .from("media")
    .update({ category_key: key, sort_source: "manual", sort_reason: "Moved by you", sorted_at: new Date().toISOString() })
    .in("id", ids)
    .select("id");
  if (error) {
    if (error.code === "23503") throw new StorageError("INVALID", "That folder doesn't exist");
    throw new Error(error.message);
  }
  return data?.length ?? 0;
}

/** "Not a duplicate": clear the mark. Nothing is ever deleted by the duplicate finder. */
export async function clearDuplicate(supabase: SupabaseClient, ids: string[]) {
  const { error } = await supabase.from("media").update({ duplicate_of: null, duplicate_kind: null }).in("id", ids);
  if (error) throw new Error(error.message);
}
