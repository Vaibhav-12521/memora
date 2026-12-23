"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";
import { requireUser } from "@/server/auth";
import { inviteToken, tokenHash } from "@/server/trips";
import type { FormState } from "../../actions";

const tripId = z.uuid();

export async function inviteByEmail(id: string, _prev: FormState, form: FormData): Promise<FormState & { result?: string }> {
  const { supabase } = await requireUser();
  const email = z.email().max(254).safeParse(String(form.get("email") ?? "").trim().toLowerCase());
  if (!email.success) return { error: "That doesn't look like an email address" };
  const { data, error } = await supabase.rpc("invite_to_trip", { t: tripId.parse(id), invitee_email: email.data });
  if (error) return { error: error.code === "42501" ? "Only the trip owner can invite people" : "Could not invite" };
  revalidatePath(`/dashboard/trips/${id}`);
  return {
    saved: true,
    result:
      data === "added"
        ? `${email.data} has been added. They'll see this trip in their library.`
        : `${email.data} is invited. They'll see this trip as soon as they sign in to Memora with that email.`,
  };
}

export async function makeInviteLink(id: string): Promise<FormState> {
  const { supabase } = await requireUser();
  const now = new Date().toISOString();
  const { data, error } = await supabase
    .from("trips")
    .update({ invite_token_hash: tokenHash(inviteToken(tripId.parse(id), now)), invite_created_at: now })
    .eq("id", id)
    .select("id");
  if (error || !data?.length) return { error: "Only the trip owner can make an invite link" };
  revalidatePath(`/dashboard/trips/${id}`);
}

export async function turnOffInviteLink(id: string): Promise<FormState> {
  const { supabase } = await requireUser();
  const { error } = await supabase.from("trips").update({ invite_token_hash: null, invite_created_at: null }).eq("id", tripId.parse(id));
  if (error) return { error: "Could not turn the link off" };
  revalidatePath(`/dashboard/trips/${id}`);
}

export async function removeMember(id: string, userId: string): Promise<FormState> {
  const { supabase } = await requireUser();
  const { data, error } = await supabase
    .from("trip_members")
    .delete()
    .eq("trip_id", tripId.parse(id))
    .eq("user_id", z.uuid().parse(userId))
    .select("user_id");
  if (error || !data?.length) return { error: "Could not remove them" };
  revalidatePath(`/dashboard/trips/${id}`);
}

export async function cancelInvite(id: string, email: string): Promise<FormState> {
  const { supabase } = await requireUser();
  const { error } = await supabase.from("trip_invites").delete().eq("trip_id", tripId.parse(id)).eq("email", email);
  if (error) return { error: "Could not cancel the invite" };
  revalidatePath(`/dashboard/trips/${id}`);
}

export async function leaveTrip(id: string): Promise<FormState> {
  const { supabase, user } = await requireUser();
  const { data, error } = await supabase.from("trip_members").delete().eq("trip_id", tripId.parse(id)).eq("user_id", user.id).select("user_id");
  if (error || !data?.length) return { error: "Could not leave the trip" };
  revalidatePath("/dashboard");
  redirect("/dashboard");
}
