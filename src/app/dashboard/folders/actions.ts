"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { requireUser } from "@/server/auth";
import type { FormState } from "../actions";

const fields = z.object({
  label: z.string().trim().min(1, "Give the folder a name").max(60),
  emoji: z.string().trim().max(16).default(""),
  rule: z.string().trim().max(400).default(""),
});
const keySchema = z.string().regex(/^[a-z0-9][a-z0-9-]{0,39}$/);

const str = (v: FormDataEntryValue | null) => (typeof v === "string" ? v : undefined);

export async function updateFolder(_prev: FormState, form: FormData): Promise<FormState> {
  const { supabase } = await requireUser();
  const key = keySchema.safeParse(form.get("key"));
  const parsed = fields.safeParse({ label: str(form.get("label")), emoji: str(form.get("emoji")), rule: str(form.get("rule")) });
  if (!key.success || !parsed.success) return { error: parsed.error?.issues[0]?.message ?? "Check the form" };
  const { error } = await supabase.from("categories").update(parsed.data).eq("key", key.data);
  if (error) return { error: "Could not save the folder" };
  revalidatePath("/dashboard", "layout");
  return { saved: true };
}

/** A readable, unique key from the name, e.g. "Beaches" → "beaches", "beaches-2". */
function slug(label: string) {
  const base = label
    .normalize("NFKD")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 32);
  return base || "folder";
}

export async function addFolder(_prev: FormState, form: FormData): Promise<FormState> {
  const { supabase, user } = await requireUser();
  const parsed = fields.extend({ kind: z.enum(["photo", "video"]) }).safeParse({
    label: str(form.get("label")),
    emoji: str(form.get("emoji")),
    rule: str(form.get("rule")),
    kind: str(form.get("kind")),
  });
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Check the form" };
  const { data: existing } = await supabase.from("categories").select("key, position");
  const keys = new Set((existing ?? []).map((c) => c.key));
  const base = slug(parsed.data.label);
  let key = base;
  for (let n = 2; keys.has(key); n++) key = `${base}-${n}`;
  const position = Math.max(0, ...(existing ?? []).map((c) => c.position)) + 10;
  const { error } = await supabase.from("categories").insert({ ...parsed.data, key, position, owner_id: user.id });
  if (error) return { error: "Could not add the folder" };
  revalidatePath("/dashboard", "layout");
  return { saved: true };
}

/** Removing a folder never removes files: they go back to "To sort". */
export async function deleteFolder(key: string): Promise<FormState> {
  const { supabase } = await requireUser();
  const parsed = keySchema.safeParse(key);
  if (!parsed.success) return { error: "Unknown folder" };
  const { error } = await supabase.from("categories").delete().eq("key", parsed.data);
  if (error) return { error: "Could not remove the folder" };
  revalidatePath("/dashboard", "layout");
}

export async function restoreDefaultFolders(): Promise<FormState> {
  const { supabase, user } = await requireUser();
  // Re-adds any default folder that was removed; leaves edited ones alone.
  const { DEFAULT_CATEGORIES } = await import("@/lib/sorting/defaults");
  const { error } = await supabase
    .from("categories")
    .upsert(DEFAULT_CATEGORIES.map((c) => ({ ...c, owner_id: user.id })), { onConflict: "owner_id,key", ignoreDuplicates: true });
  if (error) return { error: "Could not restore folders" };
  revalidatePath("/dashboard", "layout");
}
