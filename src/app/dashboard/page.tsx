import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { requireUser } from "@/server/auth";
import { InkArt } from "@/components/ink/ink-art";
import type { ArtStyle } from "@/components/ink/draw";
import { formatBytes, formatDateRange } from "@/lib/format";
import { NewAlbumForm, NewTripForm } from "./forms";
import { DashboardHeader } from "./header";
import { ProfileCard } from "./profile-card";

export const metadata: Metadata = { title: "Your library · Memora" };

export default function DashboardPage() {
  return (
    <main className="mx-auto w-full max-w-5xl flex-1 px-6 py-10 sm:px-10">
      <Suspense fallback={<p className="text-sm text-stone-500">Loading your library&hellip;</p>}>
        <Library />
      </Suspense>
    </main>
  );
}

interface AlbumRow {
  id: string;
  title: string;
  trip_id: string | null;
  media: { count: number }[];
}

async function Library() {
  const { supabase, user } = await requireUser();
  const [{ data: trips }, { data: albums }, { data: usage }, { data: profile }, videos, allFiles, { data: sortedKeys }, { data: cats }] =
    await Promise.all([
      supabase.from("trips").select("id, title, location, start_date, end_date").order("start_date", { ascending: false, nullsFirst: false }),
      supabase.from("albums").select("id, title, trip_id, media(count)").eq("media.status", "ready").order("sort_order").order("created_at"),
      supabase.from("storage_usage").select("bytes, object_count"),
      supabase.from("profiles").select("display_name, art_style, created_at").eq("id", user.id).maybeSingle(),
      supabase.from("media").select("id", { count: "exact", head: true }).eq("status", "ready").like("mime_type", "video/%"),
      supabase.from("media").select("id", { count: "exact", head: true }).eq("status", "ready"),
      supabase.from("media").select("category_key").eq("status", "ready").not("category_key", "is", null).limit(50_000),
      supabase.from("categories").select("key, label, emoji"),
    ]);
  const folderCounts = new Map<string, number>();
  for (const r of sortedKeys ?? []) folderCounts.set(r.category_key, (folderCounts.get(r.category_key) ?? 0) + 1);
  const topFolders = (cats ?? [])
    .map((c) => ({ emoji: c.emoji, label: c.label, count: folderCounts.get(c.key) ?? 0 }))
    .filter((c) => c.count > 0)
    .sort((a, b) => b.count - a.count)
    .slice(0, 4);
  const albumRows = (albums ?? []) as AlbumRow[];
  const totalBytes = (usage ?? []).reduce((n, u) => n + Number(u.bytes), 0);
  const totalFiles = albumRows.reduce((n, a) => n + (a.media[0]?.count ?? 0), 0);
  const loose = albumRows.filter((a) => !a.trip_id);

  return (
    <>
      <DashboardHeader email={user.email ?? ""} />

      <section className="mt-12" aria-labelledby="people">
        <h2 id="people" className="text-xs uppercase tracking-[0.35em] text-stone-500">
          People
        </h2>
        <div className="mt-5 grid gap-5 lg:grid-cols-[2fr_1fr]">
          <ProfileCard
            p={{
              id: user.id,
              name: profile?.display_name || (user.email ?? "You").split("@")[0],
              email: user.email ?? "",
              artStyle: (profile?.art_style ?? "engraving") as ArtStyle,
              memberSince: profile?.created_at ?? new Date().toISOString(),
              photos: (allFiles.count ?? 0) - (videos.count ?? 0),
              videos: videos.count ?? 0,
              bytes: totalBytes,
              trips: (trips ?? []).length,
              albums: albumRows.length,
              topFolders,
            }}
          />
          <aside className="flex flex-col justify-between rounded-xl border border-dashed border-stone-800 p-6">
            <div>
              <h3 className="font-serif text-xl text-stone-200">Family</h3>
              <p className="mt-2 text-sm leading-relaxed text-stone-500">
                Each person who signs in gets their own private library and their own card. Cards for family members will
                show here once albums can be shared between people.
              </p>
            </div>
            <p className="mt-6 text-xs text-stone-600">Coming with sharing</p>
          </aside>
        </div>
      </section>

      <section className="mt-16 flex flex-wrap items-end justify-between gap-6">
        <div>
          <p className="text-xs uppercase tracking-[0.35em] text-stone-500">Your library</p>
          <h1 className="mt-4 font-serif text-5xl text-stone-50">Trips &amp; albums</h1>
        </div>
        <dl className="flex gap-10 text-sm">
          <div>
            <dt className="text-stone-500">Files</dt>
            <dd className="mt-1 font-serif text-2xl text-stone-100">{totalFiles}</dd>
          </div>
          <div>
            <dt className="text-stone-500">Stored</dt>
            <dd className="mt-1 font-serif text-2xl text-stone-100">{formatBytes(totalBytes)}</dd>
          </div>
        </dl>
      </section>

      <section className="mt-12 grid gap-8 border-y border-stone-800 py-10 lg:grid-cols-2">
        <div>
          <h2 className="font-serif text-xl text-stone-100">New trip</h2>
          <div className="mt-4">
            <NewTripForm />
          </div>
        </div>
        <div>
          <h2 className="font-serif text-xl text-stone-100">New album</h2>
          <p className="mt-1 text-sm text-stone-500">Albums hold your photos and videos. Put them inside a trip, or keep them on their own.</p>
          <div className="mt-4">
            <NewAlbumForm trips={(trips ?? []).map((t) => ({ id: t.id, title: t.title }))} />
          </div>
        </div>
      </section>

      {(trips ?? []).length === 0 && loose.length === 0 ? (
        <div className="mt-14 overflow-hidden rounded-xl border border-stone-800">
          <InkArt variant="scene" scene="sea" label="A paper boat on a drawn sea at sunrise" className="h-56 w-full" />
          <p className="border-t border-stone-800 px-6 py-5 text-stone-400">
            Nothing here yet. Add a trip, create an album inside it, then upload your photos and videos.
          </p>
        </div>
      ) : (
        <div className="mt-14 space-y-14">
          {(trips ?? []).map((trip) => {
            const tripAlbums = albumRows.filter((a) => a.trip_id === trip.id);
            return (
              <section key={trip.id}>
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                  <h2 className="font-serif text-3xl text-stone-100">{trip.title}</h2>
                  <p className="text-sm text-stone-500">
                    {[trip.location, formatDateRange(trip.start_date, trip.end_date)].filter(Boolean).join(" · ")}
                  </p>
                </div>
                <AlbumGrid albums={tripAlbums} empty="No albums in this trip yet. Create one above and pick this trip." />
              </section>
            );
          })}
          {loose.length > 0 && (
            <section>
              <h2 className="font-serif text-3xl text-stone-100">Other albums</h2>
              <AlbumGrid albums={loose} />
            </section>
          )}
        </div>
      )}
    </>
  );
}

function AlbumGrid({ albums, empty }: { albums: AlbumRow[]; empty?: string }) {
  if (albums.length === 0) return <p className="mt-4 text-sm text-stone-500">{empty}</p>;
  return (
    <ul className="mt-5 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
      {albums.map((a) => (
        <li key={a.id}>
          <Link
            href={`/dashboard/albums/${a.id}`}
            className="block rounded-lg border border-stone-800 p-5 transition-colors hover:border-stone-500"
          >
            <p className="font-serif text-xl text-stone-100">{a.title}</p>
            <p className="mt-2 text-sm text-stone-500">
              {a.media[0]?.count ?? 0} {(a.media[0]?.count ?? 0) === 1 ? "file" : "files"}
            </p>
          </Link>
        </li>
      ))}
    </ul>
  );
}
