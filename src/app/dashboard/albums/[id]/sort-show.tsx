"use client";

import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { InkArt } from "@/components/ink/ink-art";
import type { SortResult } from "@/server/sorting";
import type { FolderCategory, ViewMedia } from "./types";

const MAX_FLYING = 120;
const FLIGHT_MS = 950;
const TO_SORT = "__to_sort";
const DUPES = "__dupes";

/**
 * The sorting show: every file sits in a pile at the centre of a drawn sun, then flies
 * into its folder, after claude-photo-sorter's "photos fly out of the sphere" view.
 */
export function SortShow({
  result,
  media,
  categories,
  onClose,
}: {
  result: SortResult;
  media: ViewMedia[];
  categories: FolderCategory[];
  onClose: () => void;
}) {
  const thumbs = useMemo(() => new Map(media.map((m) => [m.id, m])), [media]);
  const targetOf = (f: SortResult["files"][number]) => (f.duplicateOf ? DUPES : (f.key ?? TO_SORT));

  const totals = useMemo(() => {
    const t = new Map<string, number>();
    for (const f of result.files) t.set(targetOf(f), (t.get(targetOf(f)) ?? 0) + 1);
    return t;
  }, [result]);

  const targets = useMemo(() => {
    const list = categories.filter((c) => totals.has(c.key)).map((c) => ({ key: c.key, label: c.label, emoji: c.emoji }));
    if (totals.has(TO_SORT)) list.push({ key: TO_SORT, label: "To sort", emoji: "✋" });
    if (totals.has(DUPES)) list.push({ key: DUPES, label: "Duplicates · review", emoji: "🔁" });
    return list;
  }, [categories, totals]);

  const flying = result.files.slice(0, MAX_FLYING);
  // With reduced motion (or nothing to show) skip straight to the result.
  const [instant] = useState(
    () => flying.length === 0 || (typeof window !== "undefined" && window.matchMedia("(prefers-reduced-motion: reduce)").matches),
  );
  const [counts, setCounts] = useState<Map<string, number>>(() => (instant ? new Map(totals) : new Map()));
  const [done, setDone] = useState(instant);
  const tileRefs = useRef<(HTMLDivElement | null)[]>([]);
  const targetRefs = useRef(new Map<string, HTMLLIElement | null>());
  const closeRef = useRef<HTMLButtonElement>(null);

  useLayoutEffect(() => {
    if (instant) return;
    const stagger = Math.max(12, Math.min(70, 2600 / flying.length));
    const animations: Animation[] = [];
    let landed = 0;
    flying.forEach((f, i) => {
      const el = tileRefs.current[i];
      const target = targetRefs.current.get(targetOf(f));
      if (!el || !target) return;
      const a = el.getBoundingClientRect();
      const b = target.getBoundingClientRect();
      const dx = b.left + b.width / 2 - (a.left + a.width / 2);
      const dy = b.top + b.height / 2 - (a.top + a.height / 2);
      const lift = -80 - (i % 5) * 18; // arc up before dropping into the folder
      const start = el.style.transform;
      const anim = el.animate(
        [
          { transform: start, opacity: 1 },
          { transform: `translate(${dx * 0.45}px, ${dy * 0.45 + lift}px) rotate(${(i % 2 ? 1 : -1) * 14}deg) scale(0.9)`, opacity: 1, offset: 0.45 },
          { transform: `translate(${dx}px, ${dy}px) rotate(0deg) scale(0.25)`, opacity: 0 },
        ],
        { duration: FLIGHT_MS, delay: 300 + i * stagger, easing: "cubic-bezier(0.45, 0, 0.25, 1)", fill: "forwards" },
      );
      anim.onfinish = () => {
        setCounts((c) => new Map(c).set(targetOf(f), (c.get(targetOf(f)) ?? 0) + 1));
        target.animate([{ transform: "scale(1)" }, { transform: "scale(1.06)" }, { transform: "scale(1)" }], { duration: 220, easing: "ease-out" });
        if (++landed === flying.length) {
          setCounts(new Map(totals)); // files beyond the animated ones
          setDone(true);
        }
      };
      animations.push(anim);
    });
    return () => animations.forEach((a) => a.cancel());
    // eslint-disable-next-line react-hooks/exhaustive-deps -- runs once per result
  }, [result]);

  useEffect(() => {
    if (done) closeRef.current?.focus();
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [done, onClose]);

  return (
    <div role="dialog" aria-modal="true" aria-label="Sorting photos" className="fixed inset-0 z-50 flex flex-col bg-stone-950">
      <div className="px-8 pt-8 text-center">
        <p className="text-xs uppercase tracking-[0.35em] text-stone-500">{done ? "Sorted" : "Sorting"}</p>
        <p className="mt-3 font-serif text-3xl text-stone-50">
          {result.files.length} {result.files.length === 1 ? "file" : "files"}
        </p>
      </div>

      <div className="relative min-h-0 flex-1">
        <InkArt variant="scene" scene="rings" label="" className="absolute inset-0 h-full w-full" />
        <div className="absolute left-1/2 top-1/2">
          {flying.map((f, i) => {
            const m = thumbs.get(f.id);
            const angle = i * 2.39996; // golden angle: a round, even pile
            const r = 7 * Math.sqrt(i);
            const rot = ((i * 37) % 30) - 15;
            return (
              <div
                key={f.id}
                ref={(el) => {
                  tileRefs.current[i] = el;
                }}
                className="absolute -ml-7 -mt-7 h-14 w-14 overflow-hidden rounded-[3px] border border-stone-200/80 bg-stone-800 shadow-lg shadow-black/50"
                style={{ transform: `translate(${Math.cos(angle) * r}px, ${Math.sin(angle) * r}px) rotate(${rot}deg)`, zIndex: MAX_FLYING - i }}
              >
                {m?.thumb ? (
                  // eslint-disable-next-line @next/next/no-img-element -- signed preview URL
                  <img src={m.thumb} alt="" className="h-full w-full object-cover" />
                ) : (
                  <span className="flex h-full items-center justify-center font-mono text-[9px] uppercase text-stone-400">
                    {m?.filename.split(".").pop()}
                  </span>
                )}
              </div>
            );
          })}
        </div>
      </div>

      <ul className="flex flex-wrap justify-center gap-3 px-6 pb-6">
        {targets.map((t) => (
          <li
            key={t.key}
            ref={(el) => {
              targetRefs.current.set(t.key, el);
            }}
            className="flex min-w-36 items-center gap-3 rounded-lg border border-stone-700 bg-stone-900 px-4 py-3"
          >
            <span className="text-2xl" aria-hidden>
              {t.emoji}
            </span>
            <span>
              <span className="block text-sm text-stone-200">{t.label}</span>
              <span className="font-serif text-xl tabular-nums text-stone-50">{counts.get(t.key) ?? 0}</span>
            </span>
          </li>
        ))}
      </ul>

      <div className="flex flex-col items-center gap-3 border-t border-stone-800 px-6 py-5 text-sm text-stone-400 sm:flex-row sm:justify-between">
        <p className={done ? "" : "invisible"}>
          {result.sorted} sorted · {result.toSort} to sort by hand · {result.duplicates} possible{" "}
          {result.duplicates === 1 ? "duplicate" : "duplicates"}
          {result.keptManual > 0 ? ` · ${result.keptManual} kept where you put them` : ""}
        </p>
        <button
          ref={closeRef}
          type="button"
          onClick={onClose}
          className="rounded-md bg-stone-100 px-5 py-2 font-medium text-stone-950 hover:opacity-90"
        >
          {done ? "See folders" : "Skip"}
        </button>
      </div>
    </div>
  );
}
