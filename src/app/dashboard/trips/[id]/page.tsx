import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { headers } from "next/headers";
import { Suspense } from "react";
import type { ArtStyle } from "@/components/ink/draw";
import { formatDateRange } from "@/lib/format";
import { requireUser } from "@/server/auth";
import { inviteToken } from "@/server/trips";
import { NewAlbumForm } from "../../forms";
import { DashboardHeader } from "../../header";
import { InviteEmailForm, InviteLink, LeaveTrip, MemberCard, PendingInvite } from "./members";

export const metadata: Metadata = { title: "Trip · Memora" };

export default function TripPage(props: PageProps<"/dashboard/trips/[id]">) {
  return (
    <main className="mx-auto w-full max-w-5xl flex-1 px-6 py-10 sm:px-10">
      <Suspense fallback={<p className="text-sm text-stone-500">Loading trip&hellip;</p>}>
        <Trip params={props.params} />
      </Suspense>
    </main>
  );
}

interface MemberRow {
  user_id: string;
  role: "owner" | "member";
  joined_at: string;
  profiles: { display_name: string | null; art_style: ArtStyle } | null;
}

async function Trip({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const { supabase, user } = await requireUser();
  const { data: trip } = await supabase
    .from("trips")
    .select("id, title, location, start_date, end_date, owner_id, invite_created_at")
    .eq("id", id)
    .maybeSingle();
  if (!trip) notFound();
  const isOwner = trip.owner_id === user.id;

  const [{ data: memberRows }, { data: invites }, { data: albums }] = await Promise.all([
    supabase
      .from("trip_members")
      .select("user_id, role, joined_at, profiles!trip_members_user_id_fkey(display_name, art_style)")
      .eq("trip_id", id)
      .order("joined_at"),
    isOwner ? supabase.from("trip_invites").select("email, created_at").eq("trip_id", id).order("created_at") : Promise.resolve({ data: [] }),
    supabase.from("albums").select("id, title, owner_id").eq("trip_id", id).order("created_at"),
  ]);
  const members = (memberRows ?? []) as unknown as MemberRow[];
  const albumIds = (albums ?? []).map((a) => a.id);
  const { data: media } = albumIds.length
    ? await supabase.from("media").select("owner_id, album_id").in("album_id", albumIds).eq("status", "ready").limit(50_000)
    : { data: [] as { owner_id: string; album_id: string }[] };

  const photosBy = new Map<string, number>();
  const perAlbum = new Map<string, number>();
  for (const m of media ?? []) {
    photosBy.set(m.owner_id, (photosBy.get(m.owner_id) ?? 0) + 1);
    perAlbum.set(m.album_id, (perAlbum.get(m.album_id) ?? 0) + 1);
  }
  const nameOf = new Map(members.map((m) => [m.user_id, m.profiles?.display_name || "Someone"]));

  let link: string | null = null;
  if (isOwner && trip.invite_created_at) {
    const h = await headers();
    const origin = `${h.get("x-forwarded-proto") ?? "http"}://${h.get("host")}`;
    try {
      link = `${origin}/join/${inviteToken(trip.id, trip.invite_created_at)}`;
    } catch {
      link = null;
    }
  }

  return (
    <>
      <DashboardHeader email={user.email ?? ""} />
      <div className="mt-12">
        <Link href="/dashboard" className="text-sm text-stone-500 hover:text-stone-200">
          &larr; Library
        </Link>
        <h1 className="mt-3 font-serif text-5xl text-stone-50">{trip.title}</h1>
        <p className="mt-2 text-sm text-stone-500">
          {[trip.location, formatDateRange(trip.start_date, trip.end_date), isOwner ? "your trip" : `shared by ${nameOf.get(trip.owner_id)}`]
            .filter(Boolean)
            .join(" · ")}
        </p>
      </div>

      <section className="mt-12" aria-labelledby="who">
        <h2 id="who" className="text-xs uppercase tracking-[0.35em] text-stone-500">
          On this trip · {members.length}
        </h2>
        <ul className="mt-5 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {members.map((m) => (
            <MemberCard
              key={m.user_id}
              tripId={trip.id}
              userId={m.user_id}
              name={m.profiles?.display_name || "Someone"}
              artStyle={m.profiles?.art_style ?? "engraving"}
              role={m.role}
              isYou={m.user_id === user.id}
              photos={photosBy.get(m.user_id) ?? 0}
              canRemove={isOwner && m.role === "member"}
            />
          ))}
        </ul>
        {!isOwner && (
          <div className="mt-4">
            <LeaveTrip tripId={trip.id} />
          </div>
        )}
      </section>

      {isOwner && (
        <section className="mt-12 grid gap-8 border-y border-stone-800 py-10 lg:grid-cols-2">
          <div>
            <h2 className="font-serif text-xl text-stone-100">Add friends by email</h2>
            <p className="mt-1 text-sm text-stone-500">
              No link needed: they see this trip as soon as they sign in to Memora with that email.
            </p>
            <div className="mt-4">
              <InviteEmailForm tripId={trip.id} />
            </div>
            {(invites ?? []).length > 0 && (
              <ul className="mt-5 space-y-2 text-sm">
                {(invites ?? []).map((i) => (
                  <PendingInvite key={i.email} tripId={trip.id} email={i.email} />
                ))}
              </ul>
            )}
          </div>
          <div>
            <h2 className="font-serif text-xl text-stone-100">Or share an invite link</h2>
            <p className="mt-1 text-sm text-stone-500">
              Anyone with the link who signs in joins this trip. Send it on WhatsApp; turn it off when everyone&rsquo;s in.
            </p>
            <div className="mt-4">
              <InviteLink tripId={trip.id} link={link} />
            </div>
          </div>
        </section>
      )}

      <section className="mt-12">
        <h2 className="font-serif text-3xl text-stone-100">Albums</h2>
        <p className="mt-1 text-sm text-stone-500">Everyone on the trip sees every album here and can add photos to any of them.</p>
        <div className="mt-5">
          <NewAlbumForm trips={[{ id: trip.id, title: trip.title }]} defaultTripId={trip.id} />
        </div>
        {(albums ?? []).length === 0 ? (
          <p className="mt-6 text-sm text-stone-500">No albums yet.</p>
        ) : (
          <ul className="mt-6 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {(albums ?? []).map((a) => (
              <li key={a.id}>
                <Link
                  href={`/dashboard/albums/${a.id}`}
                  className="block rounded-lg border border-stone-800 p-5 transition-colors hover:border-stone-500"
                >
                  <p className="font-serif text-xl text-stone-100">{a.title}</p>
                  <p className="mt-2 text-sm text-stone-500">
                    {perAlbum.get(a.id) ?? 0} {(perAlbum.get(a.id) ?? 0) === 1 ? "file" : "files"} ·{" "}
                    {a.owner_id === user.id ? "by you" : `by ${nameOf.get(a.owner_id) ?? "a friend"}`}
                  </p>
                </Link>
              </li>
            ))}
          </ul>
        )}
      </section>
    </>
  );
}
