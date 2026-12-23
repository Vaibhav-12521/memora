import Link from "next/link";
import { connection } from "next/server";
import { cache, Suspense } from "react";
import { IndiaMap, MapPlaces, type MapPlace } from "@/components/india-map";
import { getUser } from "@/server/auth";
import { getProviderStatus } from "@/server/storage/status";

const PRINCIPLES = [
  {
    n: "01",
    title: "Originals, untouched",
    body: "Every photo and video is kept byte for byte: no compression, no re-encoding. Each file is checksummed and verified before it counts as saved.",
  },
  {
    n: "02",
    title: "More than one cloud",
    body: "Your library isn't tied to one company. If one cloud has a bad day, uploads and downloads move to the next one automatically.",
  },
  {
    n: "03",
    title: "Private by default",
    body: "Buckets are never public. Files are reached only through short-lived signed links, and shared albums use expiring links you can revoke.",
  },
];

export default function Home() {
  return (
    <main className="mx-auto flex w-full max-w-5xl flex-1 flex-col px-6 py-10 sm:px-10">
      <header className="flex items-center justify-between">
        <span className="font-serif text-xl tracking-wide text-stone-100">
          Memora
        </span>
        <nav className="flex items-center gap-6 text-sm">
          <Link
            href="/storage"
            className="text-stone-400 transition-colors hover:text-stone-100"
          >
            Storage
          </Link>
          <Link
            href="/dashboard"
            className="rounded-md bg-stone-100 px-4 py-2 font-medium text-stone-950 transition-opacity hover:opacity-90"
          >
            Open library
          </Link>
        </nav>
      </header>

      <section className="mt-20 grid items-center gap-12 sm:mt-28 lg:grid-cols-[1.15fr_1fr]">
        <div>
          <p className="text-xs uppercase tracking-[0.35em] text-stone-500">
            Private media archive
          </p>
          <h1 className="mt-6 max-w-4xl font-serif text-5xl leading-[1.05] text-stone-50 sm:text-7xl">
            Every trip, kept exactly as it was.
          </h1>
          <p className="mt-8 max-w-xl text-lg leading-relaxed text-stone-400">
            Memora keeps the full-quality originals of your photos and videos
            across several clouds, organised by trip and album, and shared only
            with the people you choose.
          </p>
          <Suspense
            fallback={
              <p className="mt-10 h-6 text-sm text-stone-600">
                Checking storage&hellip;
              </p>
            }
          >
            <StorageSummary />
          </Suspense>
        </div>
        <figure className="mx-auto w-full max-w-md lg:max-w-none">
          <IndiaMap>
            <Suspense fallback={null}>
              <YourPlaces />
            </Suspense>
          </IndiaMap>
          <Suspense fallback={<figcaption className="mt-3 h-5" />}>
            <PlacesCaption />
          </Suspense>
        </figure>
      </section>

      <section className="mt-28 grid gap-12 border-t border-stone-800 pt-12 sm:grid-cols-3 sm:gap-10">
        {PRINCIPLES.map((p) => (
          <article key={p.n}>
            <p className="font-mono text-xs text-stone-600">{p.n}</p>
            <h2 className="mt-3 font-serif text-2xl text-stone-100">
              {p.title}
            </h2>
            <p className="mt-3 leading-relaxed text-stone-400">{p.body}</p>
          </article>
        ))}
      </section>

      <footer className="mt-auto pt-24 text-sm text-stone-600">
        Sign in with your email to create trips and albums and upload your
        originals.
      </footer>
    </main>
  );
}

async function StorageSummary() {
  await connection();
  if (process.env.NODE_ENV === "production") return null;
  const rows = await getProviderStatus(process.env);
  const connected = rows.filter((r) => r.state === "connected");
  const ok = connected.length > 0;
  return (
    <Link
      href="/storage"
      className="group mt-10 inline-flex items-center gap-3 text-sm text-stone-300 transition-colors hover:text-stone-50"
    >
      <span
        className={`h-2 w-2 rounded-full ${ok ? "bg-emerald-400" : "bg-amber-400"}`}
      />
      {ok
        ? `Storage ready: ${connected.map((r) => r.name).join(", ")}`
        : "No storage connected yet"}
      <span className="text-stone-600 transition-transform group-hover:translate-x-0.5">
        &rarr;
      </span>
    </Link>
  );
}

/** Where the signed-in person's photos were taken (GPS from the photos), grouped into ~50 km cells. */
const loadPlaces = cache(async (): Promise<MapPlace[] | null> => {
  await connection();
  const { supabase, user } = await getUser();
  if (!user) return null;
  const { data, error } = await supabase
    .from("media")
    .select("latitude, longitude")
    .eq("status", "ready")
    .not("latitude", "is", null)
    .limit(20_000);
  if (error) return []; // e.g. before the sorting migration is applied
  const cells = new Map<string, MapPlace>();
  for (const r of data ?? []) {
    const lat = Number(r.latitude);
    const lon = Number(r.longitude);
    if (lat < 6 || lat > 37.5 || lon < 68 || lon > 97.5) continue; // the map shows India
    const key = `${Math.round(lat * 2)}:${Math.round(lon * 2)}`;
    const c = cells.get(key) ?? {
      lat: Math.round(lat * 2) / 2,
      lon: Math.round(lon * 2) / 2,
      count: 0,
    };
    c.count++;
    cells.set(key, c);
  }
  return [...cells.values()];
});

async function YourPlaces() {
  const places = await loadPlaces();
  return places ? <MapPlaces places={places} /> : null;
}

async function PlacesCaption() {
  const places = await loadPlaces();
  const photos = places?.reduce((n, p) => n + p.count, 0) ?? 0;
  return (
    <figcaption className="mt-3 text-center text-sm text-stone-500">
      {places === null
        ? "Sign in to see the places your photos were taken."
        : photos > 0
          ? `Your photos from ${places.length} ${places.length === 1 ? "place" : "places"} in India · ${photos} with a location`
          : "Places appear here as you upload photos that carry a location."}
    </figcaption>
  );
}
