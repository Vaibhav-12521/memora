import { hammingDistance } from "@/lib/media/phash";
import type { SortItem } from "./types";

/**
 * Duplicate finding, after claude-photo-sorter's dupes.py:
 *  - exact: identical bytes (same SHA-256)
 *  - near:  looks the same (perceptual-hash distance ≤ 4): burst shots, re-saved or resized copies.
 *    Screenshots of the same app look alike to a perceptual hash, so for them we also
 *    require an identical hash and identical dimensions.
 * In each group the biggest file is kept; the others are marked, never deleted.
 */
export const NEAR_DISTANCE = 4;

export interface DuplicateMark {
  keeperId: string;
  kind: "exact" | "near";
}

const isScreenshotLike = (i: SortItem) => i.mimeType === "image/png" && !i.cameraMake && !i.cameraModel;

export function findDuplicates(items: SortItem[]): Map<string, DuplicateMark> {
  const parent = new Map(items.map((i) => [i.id, i.id]));
  const find = (x: string): string => {
    let r = x;
    while (parent.get(r) !== r) r = parent.get(r)!;
    parent.set(x, r);
    return r;
  };
  const union = (a: string, b: string) => {
    const ra = find(a);
    const rb = find(b);
    if (ra !== rb) parent.set(rb, ra);
  };

  const bySha = new Map<string, SortItem>();
  for (const i of items) {
    const seen = bySha.get(i.sha256);
    if (seen) union(seen.id, i.id);
    else bySha.set(i.sha256, i);
  }

  const hashed = items.filter((i) => i.phash);
  for (let a = 0; a < hashed.length; a++) {
    for (let b = a + 1; b < hashed.length; b++) {
      const x = hashed[a];
      const y = hashed[b];
      if (x.sha256 === y.sha256) continue;
      const d = hammingDistance(x.phash!, y.phash!);
      if (d > NEAR_DISTANCE) continue;
      if ((isScreenshotLike(x) || isScreenshotLike(y)) && (d !== 0 || x.width !== y.width || x.height !== y.height)) continue;
      union(x.id, y.id);
    }
  }

  const groups = new Map<string, SortItem[]>();
  for (const i of items) {
    const r = find(i.id);
    groups.set(r, [...(groups.get(r) ?? []), i]);
  }
  const marks = new Map<string, DuplicateMark>();
  for (const group of groups.values()) {
    if (group.length < 2) continue;
    const keeper = [...group].sort((a, b) => b.sizeBytes - a.sizeBytes || a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id))[0];
    for (const i of group) {
      if (i.id === keeper.id) continue;
      const exact = i.sha256 === keeper.sha256;
      marks.set(i.id, { keeperId: keeper.id, kind: exact ? "exact" : "near" });
    }
  }
  return marks;
}
