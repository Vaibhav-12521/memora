import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { requireUser } from "@/server/auth";
import { loadCategories } from "@/server/sorting";
import { DashboardHeader } from "../header";
import { AddFolderForm, FolderRow, RestoreDefaults } from "./folder-forms";

export const metadata: Metadata = { title: "Folders · Memora" };

export default function FoldersPage() {
  return (
    <main className="mx-auto w-full max-w-4xl flex-1 px-6 py-10 sm:px-10">
      <Suspense fallback={<p className="text-sm text-stone-500">Loading folders&hellip;</p>}>
        <Folders />
      </Suspense>
    </main>
  );
}

async function Folders() {
  const { supabase, user } = await requireUser();
  const [categories, { data: sorted }] = await Promise.all([
    loadCategories(supabase),
    supabase.from("media").select("category_key").eq("status", "ready").not("category_key", "is", null).limit(50_000),
  ]);
  const counts = new Map<string, number>();
  for (const r of sorted ?? []) counts.set(r.category_key, (counts.get(r.category_key) ?? 0) + 1);

  return (
    <>
      <DashboardHeader email={user.email ?? ""} />
      <div className="mt-12">
        <Link href="/dashboard" className="text-sm text-stone-500 hover:text-stone-200">
          &larr; Library
        </Link>
        <h1 className="mt-3 font-serif text-5xl text-stone-50">Folders</h1>
        <p className="mt-3 max-w-2xl text-stone-400">
          Sorting puts every photo and video into one of these. Rename them, describe what belongs in each, or add your own
          (Beaches, Kids, Temples&hellip;). Removing a folder never removes files: they go back to <em>To sort</em>.
        </p>
        <p className="mt-3 max-w-2xl text-sm text-stone-500">
          For now sorting is automatic only for what filenames and camera details show reliably (screenshots, front-camera
          selfies, scans, screen recordings, videos). Everything else waits in <em>To sort</em> for you to move. The
          descriptions are kept for AI sorting later.
        </p>
      </div>

      <section className="mt-10">
        <h2 className="font-serif text-2xl text-stone-100">Add a folder</h2>
        <div className="mt-4">
          <AddFolderForm />
        </div>
      </section>

      {(["photo", "video"] as const).map((kind) => (
        <section key={kind} className="mt-12">
          <h2 className="font-serif text-2xl text-stone-100">{kind === "photo" ? "Photo folders" : "Video folders"}</h2>
          <ul className="mt-4 divide-y divide-stone-800 border-y border-stone-800">
            {categories
              .filter((c) => c.kind === kind)
              .map((c) => (
                <FolderRow key={c.key} folder={c} count={counts.get(c.key) ?? 0} />
              ))}
          </ul>
        </section>
      ))}

      <div className="mt-10">
        <RestoreDefaults />
      </div>
    </>
  );
}
