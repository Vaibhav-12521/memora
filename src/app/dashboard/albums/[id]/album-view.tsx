"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useMemo, useState, useTransition } from "react";
import { formatBytes } from "@/lib/format";
import type { SortResult } from "@/server/sorting";
import { moveAction, notDuplicateAction, sortAlbumAction } from "./actions";
import { Lightbox } from "./lightbox";
import { SortShow } from "./sort-show";
import { ALL, DUPLICATES, FRIENDS, TO_SORT, type FolderCategory, type ViewMedia } from "./types";

export function AlbumView({
  albumId,
  media,
  categories,
  sortingReady,
}: {
  albumId: string;
  media: ViewMedia[];
  categories: FolderCategory[];
  sortingReady: boolean;
}) {
  const router = useRouter();
  const [folder, setFolder] = useState<string>(ALL);
  const [showEmpty, setShowEmpty] = useState(false);
  const [selecting, setSelecting] = useState(false);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [open, setOpen] = useState<number | null>(null);
  const [show, setShow] = useState<SortResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();

  const byKey = useMemo(() => new Map(categories.map((c) => [c.key, c])), [categories]);
  const toSort = media.filter((m) => m.mine && !m.category).length;
  const dupes = media.filter((m) => m.mine && m.duplicateOf).length;
  const neverSorted = media.filter((m) => m.mine && !m.sortedAt).length;
  const fromFriends = media.filter((m) => !m.mine).length;

  const visible = useMemo(() => {
    if (folder === ALL) return media;
    if (folder === FRIENDS) return media.filter((m) => !m.mine);
    if (folder === TO_SORT) return media.filter((m) => m.mine && !m.category);
    if (folder === DUPLICATES) return media.filter((m) => m.mine && m.duplicateOf);
    return media.filter((m) => m.mine && m.category === folder);
  }, [folder, media]);

  const sort = () =>
    start(async () => {
      setError(null);
      const res = await sortAlbumAction(albumId);
      if (!res.ok) return setError(res.error);
      setShow(res.value);
    });

  const move = (ids: string[], key: string | null) =>
    start(async () => {
      setError(null);
      const res = await moveAction(ids, key);
      if (!res.ok) return setError(res.error);
      setSelected(new Set());
      router.refresh();
    });

  const notDuplicate = (ids: string[]) =>
    start(async () => {
      const res = await notDuplicateAction(ids);
      if (!res.ok) return setError(res.error);
      setSelected(new Set());
      router.refresh();
    });

  const toggle = (id: string) =>
    setSelected((s) => {
      const n = new Set(s);
      if (n.has(id)) n.delete(id);
      else n.add(id);
      return n;
    });

  if (!sortingReady) {
    return (
      <section className="mt-12">
        <p className="rounded-md border border-amber-300/30 bg-amber-300/5 px-4 py-3 text-sm text-amber-100">
          Sorting, folders and previews switch on after the database update is applied. Your files are safe and shown below.
        </p>
        <ul className="mt-6 grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">
          {media.map((m, i) => (
            <li key={m.id} className="overflow-hidden rounded-md bg-stone-900">
              <button type="button" onClick={() => setOpen(i)} className="block aspect-square w-full" aria-label={`Open ${m.filename}`}>
                <Thumb m={m} />
              </button>
              <div className="flex items-center justify-between gap-2 px-2.5 py-2 text-xs">
                <span className="truncate text-stone-400" title={m.filename}>
                  {m.filename}
                </span>
                <a href={`/api/media/${m.id}/download`} className="shrink-0 text-stone-500 hover:text-stone-100">
                  Download
                </a>
              </div>
            </li>
          ))}
        </ul>
        {open !== null && media[open] && (
          <Lightbox
            media={media}
            index={open}
            categories={categories}
            onIndex={setOpen}
            onClose={() => setOpen(null)}
            onMove={() => undefined}
            onNotDuplicate={() => undefined}
            pending={pending}
            sortingReady={false}
          />
        )}
      </section>
    );
  }

  const filled = categories.filter((c) => c.count > 0);
  const empty = categories.filter((c) => c.count === 0);

  return (
    <section className="mt-12">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h2 className="font-serif text-2xl text-stone-100">Folders</h2>
          <p className="mt-1 text-sm text-stone-500">
            {neverSorted > 0
              ? `${neverSorted} new ${neverSorted === 1 ? "file hasn't" : "files haven't"} been sorted yet.`
              : "Sorted by filename, file type and camera details. Move anything that's in the wrong place."}
            {fromFriends > 0 && " Sorting and folders cover the photos you added; friends sort their own."}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-3 text-sm">
          <Link href="/dashboard/folders" className="text-stone-400 hover:text-stone-100">
            Edit folders
          </Link>
          <a href={`/api/albums/${albumId}/export?type=sorted`} className="text-stone-400 hover:text-stone-100">
            sorted.csv
          </a>
          <a href={`/api/albums/${albumId}/export?type=duplicates`} className="text-stone-400 hover:text-stone-100">
            duplicates.csv
          </a>
          <button
            type="button"
            onClick={() => {
              setSelecting((s) => !s);
              setSelected(new Set());
            }}
            className="rounded-md border border-stone-700 px-4 py-2 text-stone-200 hover:border-stone-400"
          >
            {selecting ? "Done selecting" : "Select"}
          </button>
          <button
            type="button"
            onClick={sort}
            disabled={pending}
            className="rounded-md bg-stone-100 px-4 py-2 font-medium text-stone-950 hover:opacity-90 disabled:opacity-50"
          >
            {pending && !show ? "Sorting…" : "Sort photos"}
          </button>
        </div>
      </div>
      {error && <p className="mt-3 text-sm text-red-300">{error}</p>}

      <ul className="mt-6 flex flex-wrap gap-2">
        <Chip active={folder === ALL} onClick={() => setFolder(ALL)} label="All" count={media.length} />
        {filled.map((c) => (
          <Chip key={c.key} active={folder === c.key} onClick={() => setFolder(c.key)} label={`${c.emoji} ${c.label}`} count={c.count} />
        ))}
        <Chip active={folder === TO_SORT} onClick={() => setFolder(TO_SORT)} label="To sort" count={toSort} muted={toSort === 0} />
        <Chip
          active={folder === DUPLICATES}
          onClick={() => setFolder(DUPLICATES)}
          label="Duplicates · review"
          count={dupes}
          muted={dupes === 0}
        />
        {fromFriends > 0 && (
          <Chip active={folder === FRIENDS} onClick={() => setFolder(FRIENDS)} label="From friends" count={fromFriends} />
        )}
        {empty.length > 0 && (
          <li>
            <button type="button" onClick={() => setShowEmpty((s) => !s)} className="px-2 py-1.5 text-sm text-stone-500 hover:text-stone-200">
              {showEmpty ? "Hide empty folders" : `+ ${empty.length} empty`}
            </button>
          </li>
        )}
        {showEmpty &&
          empty.map((c) => (
            <Chip key={c.key} active={folder === c.key} onClick={() => setFolder(c.key)} label={`${c.emoji} ${c.label}`} count={0} muted />
          ))}
      </ul>

      {folder === DUPLICATES && dupes > 0 && (
        <p className="mt-4 max-w-2xl text-sm text-stone-400">
          These look like copies of another file in this album (the biggest copy is kept as the original). Nothing has been
          deleted. If one isn&apos;t really a copy, select it and choose <span className="text-stone-200">Not a duplicate</span>.
        </p>
      )}

      {visible.length === 0 ? (
        <p className="mt-10 text-sm text-stone-500">Nothing in this folder.</p>
      ) : (
        <ul className="mt-6 grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">
          {visible.map((m) => {
            const isSel = selected.has(m.id);
            const cat = m.category ? byKey.get(m.category) : null;
            return (
              <li key={m.id} className={`group relative overflow-hidden rounded-md bg-stone-900 ${isSel ? "ring-2 ring-stone-100" : ""}`}>
                <button
                  type="button"
                  onClick={() => (selecting ? m.mine && toggle(m.id) : setOpen(media.indexOf(m)))}
                  className="block aspect-square w-full"
                  aria-label={selecting ? `Select ${m.filename}` : `Open ${m.filename}`}
                >
                  <Thumb m={m} />
                </button>
                {selecting && m.mine && (
                  <span
                    aria-hidden
                    className={`absolute left-2 top-2 flex h-5 w-5 items-center justify-center rounded-full border text-[11px] ${
                      isSel ? "border-stone-100 bg-stone-100 text-stone-950" : "border-stone-300/80 bg-stone-950/40"
                    }`}
                  >
                    {isSel ? "✓" : ""}
                  </span>
                )}
                {m.duplicateOf && (
                  <span className="absolute right-2 top-2 rounded bg-amber-300/90 px-1.5 py-0.5 text-[10px] font-medium uppercase tracking-wide text-stone-950">
                    {m.duplicateKind === "exact" ? "Copy" : "Similar"}
                  </span>
                )}
                <div className="flex items-center justify-between gap-2 px-2.5 py-2 text-xs">
                  <span className="truncate text-stone-400" title={m.filename}>
                    {m.filename}
                  </span>
                  {m.mine ? (
                    <span className="shrink-0 text-stone-500" title={cat?.label ?? "To sort"}>
                      {cat ? cat.emoji : "·"}
                    </span>
                  ) : (
                    <span className="max-w-[45%] shrink-0 truncate text-stone-500" title={`Added by ${m.addedBy}`}>
                      {m.addedBy}
                    </span>
                  )}
                </div>
              </li>
            );
          })}
        </ul>
      )}

      {selecting && selected.size > 0 && (
        <div className="fixed inset-x-0 bottom-6 z-30 mx-auto flex w-fit flex-wrap items-center gap-3 rounded-full border border-stone-700 bg-stone-900/95 px-5 py-3 text-sm shadow-2xl backdrop-blur">
          <span className="text-stone-300">{selected.size} selected</span>
          <FolderSelect
            categories={categories}
            onPick={(key) => move([...selected], key)}
            disabled={pending}
            placeholder="Move to…"
          />
          {[...selected].some((id) => media.find((m) => m.id === id)?.duplicateOf) && (
            <button type="button" onClick={() => notDuplicate([...selected])} className="text-stone-300 hover:text-stone-50">
              Not a duplicate
            </button>
          )}
          <button type="button" onClick={() => setSelected(new Set())} className="text-stone-500 hover:text-stone-200">
            Clear
          </button>
        </div>
      )}

      {open !== null && media[open] && (
        <Lightbox
          media={media}
          index={open}
          categories={categories}
          onIndex={setOpen}
          onClose={() => setOpen(null)}
          onMove={(id, key) => move([id], key)}
          onNotDuplicate={(id) => notDuplicate([id])}
          pending={pending}
          sortingReady
        />
      )}

      {show && (
        <SortShow
          result={show}
          media={media}
          categories={categories}
          onClose={() => {
            setShow(null);
            router.refresh();
          }}
        />
      )}
    </section>
  );
}

function Chip({ active, onClick, label, count, muted }: { active: boolean; onClick: () => void; label: string; count: number; muted?: boolean }) {
  return (
    <li>
      <button
        type="button"
        onClick={onClick}
        aria-pressed={active}
        className={`flex items-center gap-2 rounded-full border px-3.5 py-1.5 text-sm transition-colors ${
          active
            ? "border-stone-100 bg-stone-100 text-stone-950"
            : muted
              ? "border-stone-800 text-stone-600 hover:border-stone-600"
              : "border-stone-700 text-stone-300 hover:border-stone-400"
        }`}
      >
        <span>{label}</span>
        <span className={active ? "text-stone-600" : "text-stone-500"}>{count}</span>
      </button>
    </li>
  );
}

export function Thumb({ m, large = false }: { m: ViewMedia; large?: boolean }) {
  const [broken, setBroken] = useState(false);
  if (m.thumb && !broken) {
    return (
      // eslint-disable-next-line @next/next/no-img-element -- signed, short-lived storage URL
      <img
        src={m.thumb}
        alt={m.filename}
        loading="lazy"
        onError={() => setBroken(true)}
        className={`h-full w-full ${large ? "object-contain" : "object-cover"}`}
      />
    );
  }
  return (
    <div className="flex h-full flex-col items-center justify-center p-3 text-center">
      <p className="font-mono text-xs uppercase tracking-widest text-stone-500">{m.filename.split(".").pop()}</p>
      <p className="mt-2 text-[11px] text-stone-600">{m.isVideo ? "Video" : "No preview"} · {formatBytes(m.sizeBytes)}</p>
    </div>
  );
}

export function FolderSelect({
  categories,
  onPick,
  disabled,
  placeholder,
  kind,
  value,
}: {
  categories: FolderCategory[];
  onPick: (key: string | null) => void;
  disabled?: boolean;
  placeholder: string;
  kind?: "photo" | "video";
  value?: string | null;
}) {
  const list = kind ? [...categories.filter((c) => c.kind === kind), ...categories.filter((c) => c.kind !== kind)] : categories;
  return (
    <select
      aria-label={placeholder}
      disabled={disabled}
      value={value === undefined ? "" : (value ?? TO_SORT)}
      onChange={(e) => {
        const v = e.target.value;
        if (v) onPick(v === TO_SORT ? null : v);
      }}
      className="rounded-md border border-stone-700 bg-stone-900 px-3 py-1.5 text-sm text-stone-100"
    >
      {value === undefined && <option value="">{placeholder}</option>}
      <option value={TO_SORT}>To sort</option>
      {list.map((c) => (
        <option key={c.key} value={c.key}>
          {c.emoji} {c.label}
          {kind && c.kind !== kind ? ` (${c.kind} folder)` : ""}
        </option>
      ))}
    </select>
  );
}
