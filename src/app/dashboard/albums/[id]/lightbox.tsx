"use client";

import { useEffect } from "react";
import { formatBytes } from "@/lib/format";
import { FolderSelect, Thumb } from "./album-view";
import type { FolderCategory, ViewMedia } from "./types";

export function Lightbox({
  media,
  index,
  categories,
  onIndex,
  onClose,
  onMove,
  onNotDuplicate,
  pending,
  sortingReady,
}: {
  media: ViewMedia[];
  index: number;
  categories: FolderCategory[];
  onIndex: (i: number) => void;
  onClose: () => void;
  onMove: (id: string, key: string | null) => void;
  onNotDuplicate: (id: string) => void;
  pending: boolean;
  sortingReady: boolean;
}) {
  const m = media[index];
  const keeper = m.duplicateOf ? media.find((x) => x.id === m.duplicateOf) : null;

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.target instanceof HTMLSelectElement) return;
      if (e.key === "Escape") onClose();
      if (e.key === "ArrowRight" && index < media.length - 1) onIndex(index + 1);
      if (e.key === "ArrowLeft" && index > 0) onIndex(index - 1);
    };
    window.addEventListener("keydown", onKey);
    const overflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      window.removeEventListener("keydown", onKey);
      document.body.style.overflow = overflow;
    };
  }, [index, media.length, onClose, onIndex]);

  const src =
    m.viewable === "image"
      ? `/api/media/${m.id}/view`
      : m.hasDisplay
        ? `/api/media/${m.id}/view?v=display`
        : m.thumb
          ? `/api/media/${m.id}/view?v=thumb`
          : null;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={m.filename}
      className="fixed inset-0 z-40 flex bg-stone-950/95 backdrop-blur-sm"
    >
      <div className="relative flex min-w-0 flex-1 items-center justify-center p-4 sm:p-10" onClick={onClose}>
        <div className="flex h-full w-full items-center justify-center" onClick={(e) => e.stopPropagation()}>
          {m.viewable === "video" ? (
            <video key={m.id} src={`/api/media/${m.id}/view`} controls autoPlay className="max-h-full max-w-full rounded" />
          ) : src ? (
            // eslint-disable-next-line @next/next/no-img-element -- signed, short-lived storage URL
            <img key={m.id} src={src} alt={m.filename} className="max-h-full max-w-full rounded object-contain" />
          ) : (
            <div className="aspect-square w-64 rounded bg-stone-900">
              <Thumb m={m} large />
            </div>
          )}
        </div>
        {index > 0 && (
          <button
            type="button"
            aria-label="Previous"
            onClick={(e) => {
              e.stopPropagation();
              onIndex(index - 1);
            }}
            className="absolute left-3 top-1/2 -translate-y-1/2 rounded-full bg-stone-900/80 px-3 py-2 text-stone-200 hover:bg-stone-800"
          >
            ←
          </button>
        )}
        {index < media.length - 1 && (
          <button
            type="button"
            aria-label="Next"
            onClick={(e) => {
              e.stopPropagation();
              onIndex(index + 1);
            }}
            className="absolute right-3 top-1/2 -translate-y-1/2 rounded-full bg-stone-900/80 px-3 py-2 text-stone-200 hover:bg-stone-800"
          >
            →
          </button>
        )}
      </div>

      <aside className="hidden w-80 shrink-0 flex-col gap-6 overflow-y-auto border-l border-stone-800 bg-stone-950 p-6 text-sm md:flex">
        <div className="flex items-start justify-between gap-3">
          <p className="break-all font-serif text-lg text-stone-100">{m.filename}</p>
          <button type="button" onClick={onClose} className="text-stone-500 hover:text-stone-100" aria-label="Close">
            ✕
          </button>
        </div>

        {!m.mine && <p className="text-sm text-stone-400">Added by {m.addedBy}</p>}
        {sortingReady && m.mine && (
          <div>
            <p className="text-xs uppercase tracking-widest text-stone-500">Folder</p>
            <div className="mt-2">
              <FolderSelect
                categories={categories}
                value={m.category}
                kind={m.isVideo ? "video" : "photo"}
                onPick={(key) => onMove(m.id, key)}
                disabled={pending}
                placeholder="Move to"
              />
            </div>
            {m.reason && <p className="mt-2 text-xs text-stone-500">{m.source === "manual" ? "Moved by you" : m.reason}</p>}
          </div>
        )}

        {m.mine && m.duplicateOf && (
          <div className="rounded-md border border-amber-300/30 bg-amber-300/5 p-3">
            <p className="text-amber-200">{m.duplicateKind === "exact" ? "Identical copy" : "Looks like a copy"}</p>
            <p className="mt-1 text-xs text-stone-400">
              of{" "}
              {keeper ? (
                <button className="underline" onClick={() => onIndex(media.indexOf(keeper))}>
                  {keeper.filename}
                </button>
              ) : (
                "another file"
              )}
              , which is kept. Nothing was deleted.
            </p>
            <button
              type="button"
              onClick={() => onNotDuplicate(m.id)}
              disabled={pending}
              className="mt-2 text-xs text-stone-200 underline"
            >
              Not a duplicate
            </button>
          </div>
        )}

        <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-2 text-stone-400">
          {m.takenAt && (
            <>
              <dt className="text-stone-600">Taken</dt>
              <dd>{new Date(m.takenAt).toLocaleString()}</dd>
            </>
          )}
          <dt className="text-stone-600">Size</dt>
          <dd>
            {formatBytes(m.sizeBytes)}
            {m.width && m.height ? ` · ${m.width}×${m.height}` : ""}
          </dd>
          <dt className="text-stone-600">Type</dt>
          <dd className="break-all">{m.mimeType || "unknown"}</dd>
          {m.camera && (
            <>
              <dt className="text-stone-600">Camera</dt>
              <dd>{m.camera}</dd>
            </>
          )}
          {m.lens && (
            <>
              <dt className="text-stone-600">Lens</dt>
              <dd>{m.lens}</dd>
            </>
          )}
          {m.latitude != null && m.longitude != null && (
            <>
              <dt className="text-stone-600">Place</dt>
              <dd>
                <a
                  className="underline hover:text-stone-100"
                  target="_blank"
                  rel="noreferrer noopener"
                  href={`https://www.openstreetmap.org/?mlat=${m.latitude}&mlon=${m.longitude}#map=14/${m.latitude}/${m.longitude}`}
                >
                  {m.latitude.toFixed(4)}, {m.longitude.toFixed(4)}
                </a>
              </dd>
            </>
          )}
        </dl>

        <a
          href={`/api/media/${m.id}/download`}
          className="mt-auto rounded-md bg-stone-100 px-4 py-2 text-center font-medium text-stone-950 hover:opacity-90"
        >
          Download original
        </a>
      </aside>
    </div>
  );
}
