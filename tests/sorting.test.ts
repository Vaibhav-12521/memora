import { describe, expect, it } from "vitest";
import { hammingDistance, PHASH_SIZE, phashFromGrey, rgbaToGrey } from "@/lib/media/phash";
import { findDuplicates } from "@/lib/sorting/duplicates";
import { classifyOne, rulesClassifier } from "@/lib/sorting/rules";
import type { Category, SortItem } from "@/lib/sorting/types";

const N = PHASH_SIZE;
function scene(seed: number, f: (x: number, y: number) => number = () => 0): number[] {
  // a smooth "picture" made of a few blobs, different per seed
  let s = seed;
  const rnd = () => ((s = (s * 1103515245 + 12345) % 2 ** 31) / 2 ** 31);
  const blobs = Array.from({ length: 5 }, () => ({ x: rnd() * N, y: rnd() * N, r: 4 + rnd() * 10, v: rnd() * 255 }));
  const out: number[] = [];
  for (let y = 0; y < N; y++)
    for (let x = 0; x < N; x++) {
      let v = 40;
      for (const b of blobs) v += b.v * Math.exp(-((x - b.x) ** 2 + (y - b.y) ** 2) / (2 * b.r * b.r));
      out.push(v + f(x, y));
    }
  return out;
}

describe("phash", () => {
  it("is 16 hex chars and stable", () => {
    const h = phashFromGrey(scene(1));
    expect(h).toMatch(/^[0-9a-f]{16}$/);
    expect(phashFromGrey(scene(1))).toBe(h);
  });
  it("barely changes for a brighter or slightly noisy copy; changes a lot for a different picture", () => {
    const base = phashFromGrey(scene(7));
    expect(hammingDistance(base, phashFromGrey(scene(7, () => 25)))).toBe(0);
    expect(hammingDistance(base, phashFromGrey(scene(7, (x, y) => ((x * 7 + y * 13) % 5) - 2)))).toBeLessThanOrEqual(4);
    const others = [11, 23, 42, 99].map((s) => hammingDistance(base, phashFromGrey(scene(s))));
    for (const d of others) expect(d).toBeGreaterThan(10);
  });
  it("hamming distance counts bits", () => {
    expect(hammingDistance("0000000000000000", "000000000000000f")).toBe(4);
    expect(hammingDistance("ffffffffffffffff", "0000000000000000")).toBe(64);
  });
  it("greyscale uses Rec.601 luma", () => {
    expect([...rgbaToGrey([255, 255, 255, 255, 255, 0, 0, 255])]).toEqual([255, 76.245]);
  });
});

const item = (over: Partial<SortItem>): SortItem => ({
  id: over.id ?? crypto.randomUUID(),
  filename: "IMG_0001.JPG",
  mimeType: "image/jpeg",
  sizeBytes: 1000,
  sha256: crypto.randomUUID().replace(/-/g, "").padEnd(64, "0"),
  phash: null,
  width: 4032,
  height: 3024,
  cameraMake: null,
  cameraModel: null,
  lens: null,
  createdAt: "2026-12-23T00:00:00Z",
  ...over,
});

describe("duplicates", () => {
  it("keeps the biggest of identical files and near-identical photos; marks the rest", () => {
    const sha = "a".repeat(64);
    const big = item({ id: "big", sha256: sha, sizeBytes: 5000, phash: "ff00ff00ff00ff00" });
    const copy = item({ id: "copy", sha256: sha, sizeBytes: 5000, phash: "ff00ff00ff00ff00", createdAt: "2026-12-24T00:00:00Z" });
    const burst = item({ id: "burst", sizeBytes: 4000, phash: "ff00ff00ff00ff0f" }); // 4 bits away
    const other = item({ id: "other", phash: "0f0f0f0f0f0f0f0f" });
    const marks = findDuplicates([burst, copy, other, big]);
    expect(marks.get("copy")).toEqual({ keeperId: "big", kind: "exact" });
    expect(marks.get("burst")).toEqual({ keeperId: "big", kind: "near" });
    expect(marks.has("big")).toBe(false);
    expect(marks.has("other")).toBe(false);
  });
  it("does not call similar screenshots duplicates unless they are pixel-identical in size and hash", () => {
    const a = item({ id: "a", mimeType: "image/png", phash: "1234123412341234", width: 1170, height: 2532 });
    const b = item({ id: "b", mimeType: "image/png", phash: "1234123412341235", width: 1170, height: 2532 });
    expect(findDuplicates([a, b]).size).toBe(0);
    const c = item({ id: "c", mimeType: "image/png", phash: "1234123412341234", width: 1170, height: 2532, sizeBytes: 10 });
    expect(findDuplicates([a, c]).get("c")).toEqual({ keeperId: "a", kind: "near" });
  });
});

const ALL = ["selfies", "screenshots", "docs", "vscreen", "vclips"];
const has = (k: string) => ALL.includes(k);

describe("rule sorter", () => {
  it("sorts what it can tell reliably", () => {
    expect(classifyOne(item({ filename: "Screenshot_20261201-101010.png", mimeType: "image/png" }), has).key).toBe("screenshots");
    expect(classifyOne(item({ filename: "IMG_4411.PNG", mimeType: "image/png" }), has)).toEqual({ key: "screenshots", reason: "PNG without camera details" });
    expect(classifyOne(item({ lens: "iPhone 13 front camera 2.71mm f/2.2", cameraMake: "Apple" }), has).key).toBe("selfies");
    expect(classifyOne(item({ filename: "CamScanner 12-01-2026.jpg" }), has).key).toBe("docs");
    expect(classifyOne(item({ filename: "RPReplay_Final1700000000.MP4", mimeType: "video/mp4" }), has).key).toBe("vscreen");
    expect(classifyOne(item({ filename: "VID_20261201.mp4", mimeType: "video/mp4" }), has).key).toBe("vclips");
    expect(classifyOne(item({ filename: "IMG_0001.MOV", mimeType: "" }), has).key).toBe("vclips");
  });
  it("leaves the rest in To sort, with a reason, instead of guessing", () => {
    expect(classifyOne(item({ cameraMake: "Apple", lens: "iPhone 13 back camera" }), has)).toEqual({
      key: null,
      reason: "Camera photo: needs a look to sort",
    });
  });
  it("never uses a folder the person deleted", async () => {
    const cats: Category[] = [{ key: "selfies", kind: "photo", label: "Selfies", emoji: "", rule: "", position: 0 }];
    const out = await rulesClassifier.classify([item({ id: "s", filename: "Screenshot.png", mimeType: "image/png" })], cats);
    expect(out.get("s")?.key).toBeNull();
  });
});

describe("default folders", () => {
  it("match the database seed exactly", async () => {
    const { readFileSync } = await import("node:fs");
    const { DEFAULT_CATEGORIES } = await import("@/lib/sorting/defaults");
    const sql = readFileSync("supabase/migrations/20261223095716_sorting_previews_profiles.sql", "utf8");
    for (const c of DEFAULT_CATEGORIES) {
      expect(sql).toContain(`('${c.key}',`);
      expect(sql).toContain(`'${c.label}'`);
      expect(sql).toContain(`'${c.rule.replace(/'/g, "''")}', ${c.position})`);
    }
    expect(DEFAULT_CATEGORIES).toHaveLength(14);
  });
});
