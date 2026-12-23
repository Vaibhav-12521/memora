import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { InkArt } from "@/components/ink/ink-art";
import { formatBytes } from "@/lib/format";
import { isVideo } from "@/lib/sorting/types";
import { requireUser } from "@/server/auth";
import { signPreview } from "@/server/previews";
import { isMissingSchema, loadCategories } from "@/server/sorting";
import { DashboardHeader } from "../../header";
import { AlbumView } from "./album-view";
import type { ViewMedia } from "./types";
import { Uploader } from "./uploader";

export const metadata: Metadata = { title: "Album · Memora" };

export default function AlbumPage(props: PageProps<"/dashboard/albums/[id]">) {
  return (
    <main className="mx-auto w-full max-w-6xl flex-1 px-6 py-10 sm:px-10">
      <Suspense fallback={<p className="text-sm text-stone-500">Loading album&hellip;</p>}>
        <Album params={props.params} />
      </Suspense>
    </main>
  );
}

const BROWSER_IMAGES = new Set(["image/jpeg", "image/png", "image/gif", "image/webp", "image/avif"]);
const BROWSER_VIDEOS = new Set(["video/mp4", "video/webm", "video/quicktime"]);

const BASE_COLUMNS = "id, owner_id, original_filename, mime_type, size_bytes, taken_at, width, height";
const FULL_COLUMNS = `${BASE_COLUMNS}, category_key, sort_reason, sort_source, sorted_at, duplicate_of, duplicate_kind, thumb_provider_id, display_provider_id, camera_make, camera_model, lens, latitude, longitude`;

interface MediaRow {
  id: string;
  owner_id: string;
  original_filename: string;
  mime_type: string;
  size_bytes: number;
  taken_at: string | null;
  category_key: string | null;
  sort_reason: string | null;
  sort_source: ViewMedia["source"];
  sorted_at: string | null;
  duplicate_of: string | null;
  duplicate_kind: ViewMedia["duplicateKind"];
  thumb_provider_id: string | null;
  display_provider_id: string | null;
  width: number | null;
  height: number | null;
  camera_make: string | null;
  camera_model: string | null;
  lens: string | null;
  latitude: number | null;
  longitude: number | null;
}

async function Album({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const { supabase, user } = await requireUser();
  const { data: album } = await supabase.from("albums").select("id, title, owner_id, trip_id, trips(title)").eq("id", id).maybeSingle();
  if (!album) notFound();

  const query = (columns: string) =>
    supabase
      .from("media")
      .select(columns)
      .eq("album_id", id)
      .eq("status", "ready")
      .order("taken_at", { ascending: true, nullsFirst: false })
      .order("created_at", { ascending: true });
  const [full, categories] = await Promise.all([query(FULL_COLUMNS), loadCategories(supabase)]);
  // Before the sorting update reaches the database, show the album without sorting.
  const sortingReady = !isMissingSchema(full.error);
  const result = sortingReady ? full : await query(BASE_COLUMNS);
  if (result.error) throw new Error(result.error.message);
  const rows = (result.data ?? []) as unknown as MediaRow[];
  // names of the people who added photos (visible only to people on the same trip)
  const others = [...new Set([album.owner_id, ...rows.map((r) => r.owner_id)])].filter((o) => o !== user.id);
  const { data: people } = others.length
    ? await supabase.from("profiles").select("id, display_name").in("id", others)
    : { data: [] as { id: string; display_name: string | null }[] };
  const nameOf = new Map((people ?? []).map((p) => [p.id, p.display_name || "a friend"]));

  // Small previews for the grid (signed, short-lived). Originals load only when opened.
  // Without previews yet, browser-viewable images fall back to the original.
  const thumbs = await Promise.all(
    rows.map((m) =>
      m.thumb_provider_id
        ? signPreview(m.owner_id, m.id, "thumb", m.thumb_provider_id)
        : BROWSER_IMAGES.has(m.mime_type)
          ? `/api/media/${m.id}/view`
          : null,
    ),
  );
  const media: ViewMedia[] = rows.map((m, i) => ({
    id: m.id,
    mine: m.owner_id === user.id,
    addedBy: m.owner_id === user.id ? null : (nameOf.get(m.owner_id) ?? "a friend"),
    filename: m.original_filename,
    mimeType: m.mime_type,
    sizeBytes: Number(m.size_bytes),
    takenAt: m.taken_at,
    category: m.category_key ?? null,
    reason: m.sort_reason ?? null,
    source: m.sort_source ?? null,
    sortedAt: m.sorted_at ?? null,
    duplicateOf: m.duplicate_of ?? null,
    duplicateKind: m.duplicate_kind ?? null,
    thumb: thumbs[i],
    hasDisplay: Boolean(m.display_provider_id),
    viewable: BROWSER_IMAGES.has(m.mime_type) ? "image" : BROWSER_VIDEOS.has(m.mime_type) ? "video" : null,
    isVideo: isVideo({ mimeType: m.mime_type, filename: m.original_filename }),
    width: m.width,
    height: m.height,
    camera: [m.camera_make, m.camera_model].filter(Boolean).join(" ") || null,
    lens: m.lens ?? null,
    latitude: m.latitude ?? null,
    longitude: m.longitude ?? null,
  }));
  const counts = new Map<string, number>();
  for (const m of media) if (m.category && m.mine) counts.set(m.category, (counts.get(m.category) ?? 0) + 1);
  const trip = (album.trips as unknown as { title: string } | null)?.title;

  return (
    <>
      <DashboardHeader email={user.email ?? ""} />
      <div className="mt-12">
        <Link
          href={album.trip_id && trip ? `/dashboard/trips/${album.trip_id}` : "/dashboard"}
          className="text-sm text-stone-500 hover:text-stone-200"
        >
          &larr; {trip ?? "Library"}
        </Link>
        <h1 className="mt-3 font-serif text-5xl text-stone-50">{album.title}</h1>
        <p className="mt-2 text-sm text-stone-500">
          {media.length} {media.length === 1 ? "file" : "files"} · {formatBytes(media.reduce((n, m) => n + m.sizeBytes, 0))}
          {album.owner_id !== user.id && ` · made by ${nameOf.get(album.owner_id) ?? "a friend"}`}
          {media.some((m) => !m.mine) && ` · ${new Set(media.filter((m) => !m.mine).map((m) => m.addedBy)).size + 1} people added photos`}
        </p>
      </div>

      <section className="mt-10">
        <Uploader albumId={album.id} />
      </section>

      {media.length === 0 ? (
        <section className="mt-12 overflow-hidden rounded-xl border border-stone-800">
          <InkArt variant="scene" scene="mountains" label="A drawn mountain range at sunrise" className="h-64 w-full" />
          <p className="border-t border-stone-800 px-6 py-5 text-sm text-stone-400">
            This album is empty. Drop photos and videos above, then press <span className="text-stone-200">Sort photos</span> to
            file them into folders.
          </p>
        </section>
      ) : (
        <AlbumView
          albumId={album.id}
          sortingReady={sortingReady}
          media={media}
          categories={categories.map((c) => ({ ...c, count: counts.get(c.key) ?? 0 }))}
        />
      )}
    </>
  );
}
