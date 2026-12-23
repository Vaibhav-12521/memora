/**
 * Runs in the browser while a file uploads: reads camera details (EXIF), makes small JPEG
 * previews and a perceptual fingerprint. The original file is only read, never changed.
 * Everything here is best-effort: if a format can't be decoded, the upload still works.
 */
import { phashFromGrey, PHASH_SIZE, rgbaToGrey } from "./phash";

export interface MediaDetails {
  width?: number;
  height?: number;
  durationMs?: number;
  phash?: string;
  cameraMake?: string;
  cameraModel?: string;
  lens?: string;
  latitude?: number;
  longitude?: number;
}

export interface PreparedMedia {
  details: MediaDetails;
  takenAt?: string;
  thumb?: Blob; // 320px square
  display?: Blob; // 1600px, only for formats browsers can't show (HEIC)
}

const THUMB = 320;
const DISPLAY = 1600;

const isHeic = (f: File) => /^image\/hei[cf]/i.test(f.type) || /\.(heic|heif)$/i.test(f.name);
const isVideo = (f: File) => f.type.startsWith("video/") || /\.(mov|mp4|m4v|webm|3gp)$/i.test(f.name);
const isImage = (f: File) => f.type.startsWith("image/") || /\.(jpe?g|png|gif|webp|avif|heic|heif|bmp)$/i.test(f.name);

const clean = (v: unknown, max: number) => (typeof v === "string" && v.trim() ? v.trim().slice(0, max) : undefined);

async function readExif(file: File): Promise<{ details: MediaDetails; takenAt?: string }> {
  try {
    const exifr = (await import("exifr")).default;
    const tags = await exifr.parse(file, { tiff: true, exif: true, gps: true, xmp: false, icc: false, iptc: false });
    if (!tags) return { details: {} };
    const taken: unknown = tags.DateTimeOriginal ?? tags.CreateDate;
    const lat = Number(tags.latitude);
    const lon = Number(tags.longitude);
    return {
      details: {
        cameraMake: clean(tags.Make, 100),
        cameraModel: clean(tags.Model, 100),
        lens: clean(tags.LensModel, 200),
        ...(Number.isFinite(lat) && Number.isFinite(lon) && Math.abs(lat) <= 90 && Math.abs(lon) <= 180 && (lat || lon)
          ? { latitude: lat, longitude: lon }
          : {}),
      },
      takenAt: taken instanceof Date && !Number.isNaN(taken.getTime()) ? taken.toISOString() : undefined,
    };
  } catch {
    return { details: {} };
  }
}

type Source = { draw: CanvasImageSource; width: number; height: number; close?: () => void };

async function decodeImage(file: File): Promise<Source | null> {
  try {
    if (isHeic(file)) {
      const { heicTo } = await import("heic-to/next");
      const bmp = await heicTo({ blob: file, type: "bitmap" });
      return { draw: bmp, width: bmp.width, height: bmp.height, close: () => bmp.close() };
    }
    const bmp = await createImageBitmap(file);
    return { draw: bmp, width: bmp.width, height: bmp.height, close: () => bmp.close() };
  } catch {
    return null;
  }
}

function decodeVideoFrame(file: File): Promise<(Source & { durationMs: number }) | null> {
  return new Promise((resolve) => {
    const url = URL.createObjectURL(file);
    const v = document.createElement("video");
    let settled = false;
    const done = (r: (Source & { durationMs: number }) | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (!r) URL.revokeObjectURL(url);
      resolve(r);
    };
    const timer = setTimeout(() => done(null), 15_000);
    v.muted = true;
    v.playsInline = true;
    v.preload = "auto";
    v.onerror = () => done(null);
    v.onloadedmetadata = () => {
      v.currentTime = Number.isFinite(v.duration) && v.duration > 2 ? 1 : 0;
    };
    v.onseeked = () =>
      done({
        draw: v,
        width: v.videoWidth,
        height: v.videoHeight,
        durationMs: Number.isFinite(v.duration) ? Math.round(v.duration * 1000) : 0,
        close: () => URL.revokeObjectURL(url),
      });
    v.src = url;
  });
}

function canvas(w: number, h: number) {
  const c = document.createElement("canvas");
  c.width = w;
  c.height = h;
  const ctx = c.getContext("2d", { willReadFrequently: true })!;
  ctx.imageSmoothingQuality = "high";
  return { c, ctx };
}

const toJpeg = (c: HTMLCanvasElement, q: number) =>
  new Promise<Blob | undefined>((r) => c.toBlob((b) => r(b ?? undefined), "image/jpeg", q));

/** Centre square crop of the source drawn at `size`×`size`. */
function square(src: Source, size: number) {
  const { c, ctx } = canvas(size, size);
  const side = Math.min(src.width, src.height);
  ctx.drawImage(src.draw, (src.width - side) / 2, (src.height - side) / 2, side, side, 0, 0, size, size);
  return { c, ctx };
}

export async function prepareMedia(file: File): Promise<PreparedMedia> {
  const video = isVideo(file);
  const [{ details, takenAt }, src] = await Promise.all([
    video || !isImage(file) ? Promise.resolve({ details: {} as MediaDetails, takenAt: undefined }) : readExif(file),
    video ? decodeVideoFrame(file) : isImage(file) ? decodeImage(file) : Promise.resolve(null),
  ]);
  const out: PreparedMedia = { details, takenAt };
  if (!src || !src.width || !src.height) return out;
  try {
    out.details.width = src.width;
    out.details.height = src.height;
    if ("durationMs" in src && typeof src.durationMs === "number" && src.durationMs > 0) out.details.durationMs = src.durationMs;

    const thumb = square(src, THUMB);
    out.thumb = await toJpeg(thumb.c, 0.8);
    // fingerprint from the square preview, as claude-photo-sorter does
    const small = canvas(PHASH_SIZE, PHASH_SIZE);
    small.ctx.drawImage(thumb.c, 0, 0, PHASH_SIZE, PHASH_SIZE);
    out.details.phash = phashFromGrey(rgbaToGrey(small.ctx.getImageData(0, 0, PHASH_SIZE, PHASH_SIZE).data));

    if (isHeic(file)) {
      const scale = Math.min(1, DISPLAY / Math.max(src.width, src.height));
      const { c, ctx } = canvas(Math.round(src.width * scale), Math.round(src.height * scale));
      ctx.drawImage(src.draw, 0, 0, c.width, c.height);
      out.display = await toJpeg(c, 0.85);
    }
  } catch {
    // previews are optional
  } finally {
    src.close?.();
  }
  return out;
}
