"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";
import { requireUser } from "@/server/auth";

export type FormState = { error?: string; saved?: boolean } | undefined;

const tripSchema = z.object({
  title: z.string().trim().min(1, "Give the trip a name").max(160),
  location: z.string().trim().max(160).optional(),
  start_date: z.iso.date().optional(),
  end_date: z.iso.date().optional(),
});

const blankToUndefined = (v: FormDataEntryValue | null) => (typeof v === "string" && v.trim() ? v : undefined);

export async function createTrip(_prev: FormState, form: FormData): Promise<FormState> {
  const { supabase, user } = await requireUser();
  const parsed = tripSchema.safeParse({
    title: form.get("title"),
    location: blankToUndefined(form.get("location")),
    start_date: blankToUndefined(form.get("start_date")),
    end_date: blankToUndefined(form.get("end_date")),
  });
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Check the form" };
  if (parsed.data.start_date && parsed.data.end_date && parsed.data.end_date < parsed.data.start_date) {
    return { error: "The trip ends before it starts" };
  }
  const { error } = await supabase.from("trips").insert({ ...parsed.data, owner_id: user.id });
  if (error) return { error: "Could not save the trip" };
  revalidatePath("/dashboard");
}

const albumSchema = z.object({
  title: z.string().trim().min(1, "Give the album a name").max(160),
  trip_id: z.uuid().optional(),
});

export async function createAlbum(_prev: FormState, form: FormData): Promise<FormState> {
  const { supabase, user } = await requireUser();
  const parsed = albumSchema.safeParse({ title: form.get("title"), trip_id: blankToUndefined(form.get("trip_id")) });
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Check the form" };
  const { data, error } = await supabase.from("albums").insert({ ...parsed.data, owner_id: user.id }).select("id").single();
  if (error || !data) return { error: "Could not save the album" };
  redirect(`/dashboard/albums/${data.id}`);
}

export async function signOut() {
  const { supabase } = await requireUser();
  await supabase.auth.signOut();
  redirect("/");
}

const profileSchema = z.object({
  display_name: z.string().trim().min(1, "Add a name").max(80),
  art_style: z.enum(["engraving", "paper", "sumi", "riso"]),
});

export async function updateProfile(_prev: FormState, form: FormData): Promise<FormState> {
  const { supabase, user } = await requireUser();
  const parsed = profileSchema.safeParse({ display_name: form.get("display_name"), art_style: form.get("art_style") });
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Check the form" };
  const { error } = await supabase.from("profiles").update(parsed.data).eq("id", user.id);
  if (error) return { error: "Could not save your profile" };
  revalidatePath("/dashboard");
  return { saved: true };
}
