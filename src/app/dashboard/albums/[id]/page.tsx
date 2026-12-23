import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { InkArt } from "@/components/ink/ink-art";
import { formatBytes } from "@/lib/format";
import { isVideo } from "@/lib/sorting/types";
import { requireUser } from "@/server/auth";
import { signPreview } from "@/server/previews";
import { loadCategories } from "@/server/sorting";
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
  const { data: album } = await supabase.from("albums").select("id, title, trips(title)").eq("id", id).maybeSingle();
  if (!album) notFound();

  const [{ data }, categories] = await Promise.all([
    supabase
      .from("media")
      .select(
        "id, owner_id, original_filename, mime_type, size_bytes, taken_at, category_key, sort_reason, sort_source, sorted_at, duplicate_of, duplicate_kind, thumb_provider_id, display_provider_id, width, height, camera_make, camera_model, lens, latitude, longitude",
      )
      .eq("album_id", id)
      .eq("status", "ready")
      .order("taken_at", { ascending: true, nullsFirst: false })
      .order("created_at", { ascending: true }),
    loadCategories(supabase),
  ]);
  const rows = (data ?? []) as MediaRow[];

  // Small previews for the grid (signed, short-lived). Originals load only when opened.
  const thumbs = await Promise.all(rows.map((m) => signPreview(m.owner_id, m.id, "thumb", m.thumb_provider_id)));
  const media: ViewMedia[] = rows.map((m, i) => ({
    id: m.id,
    filename: m.original_filename,
    mimeType: m.mime_type,
    sizeBytes: Number(m.size_bytes),
    takenAt: m.taken_at,
    category: m.category_key,
    reason: m.sort_reason,
    source: m.sort_source,
    sortedAt: m.sorted_at,
    duplicateOf: m.duplicate_of,
    duplicateKind: m.duplicate_kind,
    thumb: thumbs[i],
    hasDisplay: Boolean(m.display_provider_id),
    viewable: BROWSER_IMAGES.has(m.mime_type) ? "image" : BROWSER_VIDEOS.has(m.mime_type) ? "video" : null,
    isVideo: isVideo({ mimeType: m.mime_type, filename: m.original_filename }),
    width: m.width,
    height: m.height,
    camera: [m.camera_make, m.camera_model].filter(Boolean).join(" ") || null,
    lens: m.lens,
    latitude: m.latitude,
    longitude: m.longitude,
  }));
  const counts = new Map<string, number>();
  for (const m of media) if (m.category) counts.set(m.category, (counts.get(m.category) ?? 0) + 1);
  const trip = (album.trips as unknown as { title: string } | null)?.title;

  return (
    <>
      <DashboardHeader email={user.email ?? ""} />
      <div className="mt-12">
        <Link href="/dashboard" className="text-sm text-stone-500 hover:text-stone-200">
          &larr; {trip ?? "Library"}
        </Link>
        <h1 className="mt-3 font-serif text-5xl text-stone-50">{album.title}</h1>
        <p className="mt-2 text-sm text-stone-500">
          {media.length} {media.length === 1 ? "file" : "files"} · {formatBytes(media.reduce((n, m) => n + m.sizeBytes, 0))}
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
          media={media}
          categories={categories.map((c) => ({ ...c, count: counts.get(c.key) ?? 0 }))}
        />
      )}
    </>
  );
}
