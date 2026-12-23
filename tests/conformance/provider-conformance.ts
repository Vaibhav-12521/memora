import { randomBytes, randomUUID } from "node:crypto";
import { afterAll, describe, expect, it } from "vitest";
import { sha256Hex, sha256OfStream, verifyObject } from "@/server/storage/checksum";
import { isStorageError } from "@/server/storage/errors";
import { putIdempotent } from "@/server/storage/router";
import type { StorageProvider } from "@/server/storage/types";

export interface ConformanceOptions {
  /** Prefix for every key the suite writes, so runs never touch real data. */
  keyPrefix?: string;
  /** Run the multipart test (uploads minPartSizeBytes + a bit). */
  multipart?: boolean;
  /** Fetch signed URLs over HTTP to prove they work (live providers only). */
  fetchSignedUrls?: boolean;
  timeoutMs?: number;
}

/**
 * The contract every StorageProvider must pass. Run it against a new adapter
 * before registering it. All objects are written under a unique prefix and
 * deleted afterwards.
 */
export function runProviderConformance(name: string, makeProvider: () => StorageProvider, opts: ConformanceOptions = {}) {
  describe(`StorageProvider conformance: ${name}`, () => {
    const provider = makeProvider();
    const prefix = `${opts.keyPrefix ?? "conformance"}/${randomUUID()}`;
    const written = new Set<string>();
    const key = (n: string) => {
      const k = `${prefix}/${n}`;
      written.add(k);
      return k;
    };
    const timeout = opts.timeoutMs ?? 30_000;

    afterAll(async () => {
      for (const k of written) await provider.deleteObject(k).catch(() => undefined);
    }, timeout);

    it("declares a stable id, kind and sane capability limits", () => {
      expect(provider.id).toMatch(/^[a-z][a-z0-9-]+$/);
      expect(provider.kind).toBeTruthy();
      const c = provider.capabilities;
      expect(c.maxObjectSizeBytes).toBeGreaterThan(0);
      expect(c.minPartSizeBytes).toBeLessThanOrEqual(c.maxPartSizeBytes);
      expect(c.signedDownload).toBe(true); // required: private buckets are only read through signed URLs
      if (c.signedPartUpload) expect(c.multipartUpload).toBe(true);
      if (c.resumableUpload) expect(c.multipartUpload).toBe(true);
    });

    it("health check reports healthy without throwing", async () => {
      const h = await provider.healthCheck();
      expect(h.healthy, h.message).toBe(true);
      expect(typeof h.latencyMs).toBe("number");
    }, timeout);

    it("put → head → get round-trips bytes, size, type and checksum", async () => {
      const body = randomBytes(4096);
      const sha256 = sha256Hex(body);
      const k = key("roundtrip.bin");
      const put = await provider.putObject({ key: k, body, contentType: "application/octet-stream", sha256, metadata: { origin: "conformance" } });
      expect(put.sizeBytes).toBe(body.byteLength);

      const head = await provider.headObject(k);
      expect(head).not.toBeNull();
      expect(head!.sizeBytes).toBe(body.byteLength);
      expect(head!.sha256).toBe(sha256);
      expect(head!.metadata.origin).toBe("conformance");

      const got = await provider.getObject(k);
      const streamed = await sha256OfStream(got.body);
      expect(streamed).toEqual({ sha256, bytes: body.byteLength });
    }, timeout);

    it("headObject returns null for a missing key", async () => {
      expect(await provider.headObject(`${prefix}/does-not-exist`)).toBeNull();
    }, timeout);

    it("getObject on a missing key throws NOT_FOUND", async () => {
      const err = await provider.getObject(`${prefix}/does-not-exist`).catch((e) => e);
      expect(isStorageError(err) && err.code).toBe("NOT_FOUND");
    }, timeout);

    it("range reads return the requested bytes", async () => {
      if (!provider.capabilities.rangeReads) return;
      const body = randomBytes(1000);
      const k = key("range.bin");
      await provider.putObject({ key: k, body, contentType: "application/octet-stream", sha256: sha256Hex(body) });
      const { body: stream } = await provider.getObject(k, { start: 100, end: 199 });
      const r = await sha256OfStream(stream);
      expect(r).toEqual({ sha256: sha256Hex(body.subarray(100, 200)), bytes: 100 });
    }, timeout);

    it("conditional write refuses to overwrite, and identical retries are idempotent", async () => {
      if (!provider.capabilities.conditionalWrite) return;
      const body = randomBytes(256);
      const sha256 = sha256Hex(body);
      const k = key("conditional.bin");
      await provider.putObject({ key: k, body, contentType: "application/octet-stream", sha256 });

      const other = randomBytes(256);
      const err = await provider
        .putObject({ key: k, body: other, contentType: "application/octet-stream", sha256: sha256Hex(other) })
        .catch((e) => e);
      expect(isStorageError(err) && err.code).toBe("CONFLICT");

      // Same bytes again (a retried upload) succeeds without rewriting.
      const again = await putIdempotent(provider, { key: k, body, contentType: "application/octet-stream", sha256 });
      expect(again.sizeBytes).toBe(256);
      expect((await provider.headObject(k))!.sha256).toBe(sha256);
    }, timeout);

    it("rejects a body whose checksum does not match", async () => {
      if (!provider.capabilities.serverChecksumSha256) return;
      const body = randomBytes(128);
      const wrong = sha256Hex(randomBytes(128));
      const k = key("bad-checksum.bin");
      const err = await provider.putObject({ key: k, body, contentType: "application/octet-stream", sha256: wrong }).catch((e) => e);
      expect(isStorageError(err)).toBe(true);
      expect(["CHECKSUM_MISMATCH", "INVALID"]).toContain(err.code);
      expect(await provider.headObject(k)).toBeNull();
    }, timeout);

    it("delete removes the object and is idempotent", async () => {
      const body = randomBytes(64);
      const k = key("delete.bin");
      await provider.putObject({ key: k, body, contentType: "application/octet-stream", sha256: sha256Hex(body) });
      await provider.deleteObject(k);
      expect(await provider.headObject(k)).toBeNull();
      await expect(provider.deleteObject(k)).resolves.toBeUndefined();
    }, timeout);

    it("signed download URL is time-limited and (live) serves the bytes", async () => {
      const body = randomBytes(512);
      const k = key("signed.bin");
      await provider.putObject({ key: k, body, contentType: "application/octet-stream", sha256: sha256Hex(body) });
      const signed = await provider.createSignedDownloadUrl(k, { expiresInSeconds: 120 });
      expect(signed.method).toBe("GET");
      const ttl = new Date(signed.expiresAt).getTime() - Date.now();
      expect(ttl).toBeGreaterThan(60_000);
      expect(ttl).toBeLessThanOrEqual(121_000);
      if (opts.fetchSignedUrls) {
        const res = await fetch(signed.url);
        expect(res.status).toBe(200);
        expect(sha256Hex(new Uint8Array(await res.arrayBuffer()))).toBe(sha256Hex(body));
        // The bucket itself must not be public: the same key without a signature is refused.
        const unsigned = signed.url.split("?")[0];
        if (!/\/p\//.test(unsigned)) {
          const raw = await fetch(unsigned);
          expect(raw.status).toBeGreaterThanOrEqual(400);
        }
      }
    }, timeout);

    it("signed upload URL (live) accepts a browser-style PUT", async () => {
      if (!provider.capabilities.signedSingleUpload || !provider.createSignedUploadUrl) return;
      const body = randomBytes(300);
      const k = key("signed-upload.bin");
      const signed = await provider.createSignedUploadUrl(k, { expiresInSeconds: 120, contentType: "application/octet-stream", contentLength: body.byteLength });
      expect(signed.method).toBe("PUT");
      if (!opts.fetchSignedUrls) return;
      const res = await fetch(signed.url, { method: "PUT", headers: signed.headers, body });
      expect(res.status, await res.text()).toBeLessThan(300);
      const head = await provider.headObject(k);
      expect(head?.sizeBytes).toBe(body.byteLength);
    }, timeout);

    it("multipart upload: create → parts → list (resume) → complete → verify", async () => {
      if (!opts.multipart || !provider.capabilities.multipartUpload) return;
      const part = provider.capabilities.minPartSizeBytes;
      const body = randomBytes(part + 1024);
      const sha256 = sha256Hex(body);
      const k = key("multipart.bin");
      const ref = await provider.createMultipartUpload!({ key: k, contentType: "application/octet-stream", metadata: { sha256 } });
      try {
        const p1 = await provider.uploadPart!(ref, 1, body.subarray(0, part));
        if (provider.capabilities.resumableUpload) {
          const listed = await provider.listParts!(ref);
          expect(listed.map((p) => p.partNumber)).toEqual([1]);
        }
        const p2 = await provider.uploadPart!(ref, 2, body.subarray(part));
        await provider.completeMultipartUpload!(ref, [p2, p1]); // order must not matter
      } catch (e) {
        await provider.abortMultipartUpload!(ref).catch(() => undefined);
        throw e;
      }
      const v = await verifyObject(provider, k, { sizeBytes: body.byteLength, sha256 }, "full");
      expect(v.ok, v.reason).toBe(true);
    }, Math.max(timeout, 120_000));

    it("signed part URLs (live) let a browser upload parts directly", async () => {
      if (!opts.fetchSignedUrls || !provider.capabilities.signedPartUpload) return;
      const part = provider.capabilities.minPartSizeBytes;
      const body = randomBytes(part + 2048);
      const sha256 = sha256Hex(body);
      const k = key("signed-multipart.bin");
      const ref = await provider.createMultipartUpload!({ key: k, contentType: "application/octet-stream", metadata: { sha256 } });
      try {
        const chunks = [body.subarray(0, part), body.subarray(part)];
        const parts = [];
        for (const [i, chunk] of chunks.entries()) {
          const signed = await provider.createSignedPartUrl!(ref, i + 1, { expiresInSeconds: 300, contentLength: chunk.byteLength });
          const res = await fetch(signed.url, { method: "PUT", headers: signed.headers, body: chunk });
          expect(res.status, await res.text()).toBeLessThan(300);
          const etag = res.headers.get("etag");
          expect(etag).toBeTruthy();
          parts.push({ partNumber: i + 1, etag: etag! });
        }
        await provider.completeMultipartUpload!(ref, parts);
      } catch (e) {
        await provider.abortMultipartUpload!(ref).catch(() => undefined);
        throw e;
      }
      const v = await verifyObject(provider, k, { sizeBytes: body.byteLength, sha256 }, "full");
      expect(v.ok, v.reason).toBe(true);
    }, Math.max(timeout, 120_000));

    it("abort discards an in-progress multipart upload", async () => {
      if (!provider.capabilities.multipartUpload) return;
      const k = key("aborted.bin");
      const ref = await provider.createMultipartUpload!({ key: k, contentType: "application/octet-stream" });
      await provider.abortMultipartUpload!(ref);
      expect(await provider.headObject(k)).toBeNull();
    }, timeout);

    it("usage report (if supported) returns non-negative numbers", async () => {
      if (!provider.capabilities.usageReporting || !provider.getUsage) return;
      const u = await provider.getUsage();
      expect(u.bytes).toBeGreaterThanOrEqual(0);
      expect(u.objectCount).toBeGreaterThanOrEqual(0);
    }, timeout);
  });
}
