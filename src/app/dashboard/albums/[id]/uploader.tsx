"use client";

import { createSHA256 } from "hash-wasm";
import { useRouter } from "next/navigation";
import { useCallback, useRef, useState } from "react";
import { formatBytes } from "@/lib/format";
import { prepareMedia, type PreparedMedia } from "@/lib/media/client-details";

type Phase = "queued" | "checking" | "uploading" | "verifying" | "done" | "duplicate" | "error";
interface Item {
  id: string;
  file: File;
  phase: Phase;
  progress: number; // 0..1
  error?: string;
}

const HASH_CHUNK = 8 * 1024 * 1024;
const PART_CONCURRENCY = 3;
const FILE_CONCURRENCY = 2;

async function sha256OfFile(file: File, onProgress: (p: number) => void): Promise<string> {
  const hasher = await createSHA256();
  hasher.init();
  for (let off = 0; off < file.size; off += HASH_CHUNK) {
    hasher.update(new Uint8Array(await file.slice(off, off + HASH_CHUNK).arrayBuffer()));
    onProgress(Math.min(1, (off + HASH_CHUNK) / file.size));
  }
  return hasher.digest("hex");
}

/** PUT with upload progress (fetch has no upload progress). Resolves on 2xx. */
function put(url: string, body: Blob, headers: Record<string, string>, onProgress: (loaded: number) => void): Promise<void> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("PUT", url);
    for (const [k, v] of Object.entries(headers)) xhr.setRequestHeader(k, v);
    xhr.upload.onprogress = (e) => onProgress(e.loaded);
    xhr.onload = () => (xhr.status < 300 ? resolve() : reject(new Error(`storage refused the upload (${xhr.status})`)));
    xhr.onerror = () => reject(new Error("network error"));
    xhr.send(body);
  });
}

async function withRetry<T>(fn: () => Promise<T>, attempts = 4): Promise<T> {
  for (let i = 0; ; i++) {
    try {
      return await fn();
    } catch (e) {
      if (i >= attempts - 1) throw e;
      await new Promise((r) => setTimeout(r, Math.random() * 500 * 2 ** i));
    }
  }
}

/** Previews are optional: a failure here never fails the upload. */
async function sendPreviews(mediaId: string, prepared: PreparedMedia) {
  for (const [variant, blob] of [["thumb", prepared.thumb], ["display", prepared.display]] as const) {
    if (!blob) continue;
    await withRetry(async () => {
      const res = await fetch(`/api/media/${mediaId}/preview?variant=${variant}`, {
        method: "POST",
        headers: { "Content-Type": "image/jpeg" },
        body: blob,
      });
      if (!res.ok && res.status >= 500) throw new Error("preview upload failed");
    }, 2).catch(() => undefined);
  }
}

async function api<T>(path: string, init: RequestInit): Promise<T> {
  const res = await fetch(path, { ...init, headers: { "Content-Type": "application/json" } });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(json.error ?? `request failed (${res.status})`);
  return json as T;
}

type StartResult =
  | { status: "duplicate"; mediaId: string }
  | { status: "single"; jobId: string; url: string; headers: Record<string, string> }
  | { status: "multipart"; jobId: string; partSize: number; totalParts: number; uploadedParts: number[] };

export function Uploader({ albumId }: { albumId: string }) {
  const router = useRouter();
  const [items, setItems] = useState<Item[]>([]);
  const [dragging, setDragging] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const running = useRef(0);
  const queue = useRef<Item[]>([]);

  const update = useCallback((id: string, patch: Partial<Item>) => {
    setItems((all) => all.map((it) => (it.id === id ? { ...it, ...patch } : it)));
  }, []);

  const uploadOne = useCallback(
    async (item: Item) => {
      const { file } = item;
      try {
        update(item.id, { phase: "checking", progress: 0, error: undefined });
        // Fingerprint the bytes and, alongside, read camera details and make previews.
        const [sha256, prepared] = await Promise.all([
          sha256OfFile(file, (p) => update(item.id, { progress: p })),
          prepareMedia(file).catch((): PreparedMedia => ({ details: {} })),
        ]);

        update(item.id, { phase: "uploading", progress: 0 });
        const start = await api<StartResult>("/api/uploads", {
          method: "POST",
          body: JSON.stringify({
            albumId,
            filename: file.name,
            sizeBytes: file.size,
            mimeType: file.type || "application/octet-stream",
            sha256,
            takenAt: prepared.takenAt,
            details: prepared.details,
          }),
        });
        if (start.status === "duplicate") {
          update(item.id, { phase: "duplicate", progress: 1 });
          return;
        }

        if (start.status === "single") {
          await withRetry(() => put(start.url, file, start.headers, (loaded) => update(item.id, { progress: loaded / file.size })));
        } else {
          const done = new Set(start.uploadedParts);
          const sent = new Map<number, number>();
          for (const n of done) sent.set(n, Math.min(start.partSize, file.size - (n - 1) * start.partSize));
          const report = () => update(item.id, { progress: [...sent.values()].reduce((a, b) => a + b, 0) / file.size });
          report();
          const todo = Array.from({ length: start.totalParts }, (_, i) => i + 1).filter((n) => !done.has(n));
          for (let i = 0; i < todo.length; i += 10) {
            const batch = todo.slice(i, i + 10);
            const signed = await api<{ partNumber: number; url: string; headers: Record<string, string> }[]>(
              `/api/uploads/${start.jobId}/parts`,
              { method: "POST", body: JSON.stringify({ partNumbers: batch }) },
            );
            let next = 0;
            await Promise.all(
              Array.from({ length: Math.min(PART_CONCURRENCY, signed.length) }, async () => {
                while (next < signed.length) {
                  const p = signed[next++];
                  const from = (p.partNumber - 1) * start.partSize;
                  const blob = file.slice(from, Math.min(file.size, from + start.partSize));
                  await withRetry(() =>
                    put(p.url, blob, p.headers, (loaded) => {
                      sent.set(p.partNumber, loaded);
                      report();
                    }),
                  );
                  sent.set(p.partNumber, blob.size);
                  report();
                }
              }),
            );
          }
        }

        update(item.id, { phase: "verifying", progress: 1 });
        const done = await withRetry(
          () => api<{ mediaId: string }>(`/api/uploads/${start.jobId}/complete`, { method: "POST" }),
          2,
        );
        await sendPreviews(done.mediaId, prepared);
        update(item.id, { phase: "done", progress: 1 });
      } catch (e) {
        update(item.id, { phase: "error", error: e instanceof Error ? e.message : "upload failed" });
      }
    },
    [albumId, update],
  );

  const pump = useCallback(() => {
    // Each finished upload starts the next queued one, keeping FILE_CONCURRENCY files in flight.
    const startNext = () => {
      while (running.current < FILE_CONCURRENCY && queue.current.length) {
        const item = queue.current.shift()!;
        running.current++;
        void uploadOne(item).finally(() => {
          running.current--;
          if (queue.current.length === 0 && running.current === 0) router.refresh();
          startNext();
        });
      }
    };
    startNext();
  }, [router, uploadOne]);

  const add = useCallback(
    (files: FileList | File[]) => {
      const fresh = [...files].map((file) => ({ id: crypto.randomUUID(), file, phase: "queued" as Phase, progress: 0 }));
      if (!fresh.length) return;
      setItems((all) => [...fresh, ...all]);
      queue.current.push(...fresh);
      pump();
    },
    [pump],
  );

  const retry = (item: Item) => {
    update(item.id, { phase: "queued", progress: 0, error: undefined });
    queue.current.push(item);
    pump();
  };

  const active = items.filter((i) => !["done", "duplicate", "error"].includes(i.phase)).length;

  return (
    <div>
      <div
        onDragOver={(e) => {
          e.preventDefault();
          setDragging(true);
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={(e) => {
          e.preventDefault();
          setDragging(false);
          add(e.dataTransfer.files);
        }}
        className={`flex flex-col items-center justify-center rounded-xl border border-dashed px-6 py-12 text-center transition-colors ${
          dragging ? "border-stone-300 bg-stone-900" : "border-stone-700"
        }`}
      >
        <p className="font-serif text-2xl text-stone-100">Drop photos and videos here</p>
        <p className="mt-2 text-sm text-stone-500">Originals are uploaded untouched: HEIC, RAW, MOV, anything.</p>
        <button
          type="button"
          onClick={() => inputRef.current?.click()}
          className="mt-6 rounded-md bg-stone-100 px-5 py-2.5 text-sm font-medium text-stone-950 hover:opacity-90"
        >
          Choose files
        </button>
        <input
          ref={inputRef}
          type="file"
          multiple
          className="hidden"
          onChange={(e) => {
            if (e.target.files) add(e.target.files);
            e.target.value = "";
          }}
        />
      </div>

      {items.length > 0 && (
        <div className="mt-6">
          <p className="text-sm text-stone-500">
            {active > 0 ? `Uploading ${active} of ${items.length}… keep this tab open.` : "All uploads finished."}
          </p>
          <ul className="mt-3 divide-y divide-stone-800/70">
            {items.map((it) => (
              <li key={it.id} className="flex items-center gap-4 py-3 text-sm">
                <div className="min-w-0 flex-1">
                  <p className="truncate text-stone-200">{it.file.name}</p>
                  <div className="mt-2 h-1 overflow-hidden rounded bg-stone-800">
                    <div
                      className={`h-full transition-[width] duration-200 ${it.phase === "error" ? "bg-red-400" : it.phase === "done" || it.phase === "duplicate" ? "bg-emerald-400" : "bg-stone-300"}`}
                      style={{ width: `${Math.round(it.progress * 100)}%` }}
                    />
                  </div>
                  {it.error && <p className="mt-1 text-xs text-red-300">{it.error}</p>}
                </div>
                <span className="w-16 text-right text-xs text-stone-500">{formatBytes(it.file.size)}</span>
                <span className="w-24 text-right text-xs text-stone-400">
                  {it.phase === "error" ? (
                    <button onClick={() => retry(it)} className="text-stone-200 underline">
                      Retry
                    </button>
                  ) : (
                    LABEL[it.phase]
                  )}
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}

const LABEL: Record<Phase, string> = {
  queued: "Waiting",
  checking: "Checking",
  uploading: "Uploading",
  verifying: "Verifying",
  done: "Saved ✓",
  duplicate: "Already here",
  error: "Failed",
};
