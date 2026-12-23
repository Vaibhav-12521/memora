import { randomBytes } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { sha256Hex } from "@/server/storage/checksum";
import { StorageError } from "@/server/storage/errors";
import { HealthTracker } from "@/server/storage/health";
import { MemoryStorageProvider } from "@/server/storage/providers/memory";
import { StorageProviderRegistry } from "@/server/storage/registry";
import { StorageRouter, type RoutingDecision } from "@/server/storage/router";
import type { ProviderInstanceConfig } from "@/server/storage/types";

function cfg(id: string, over: Partial<ProviderInstanceConfig> = {}): ProviderInstanceConfig {
  return { id, kind: "memory", displayName: id, role: "primary", priority: 10, status: "active", acceptsNewUploads: true, settings: {}, ...over };
}

function setup(extra: { cfg?: Partial<ProviderInstanceConfig>; caps?: ConstructorParameters<typeof MemoryStorageProvider>[1] }[] = []) {
  const registry = new StorageProviderRegistry();
  const primary = new MemoryStorageProvider("r2-primary");
  const secondary = new MemoryStorageProvider("oci-secondary", { signedPartUpload: false });
  registry.add(cfg("r2-primary", { priority: 10, ...extra[0]?.cfg }), primary);
  registry.add(cfg("oci-secondary", { role: "secondary", priority: 20, ...extra[1]?.cfg }), secondary);
  const decisions: RoutingDecision[] = [];
  const router = new StorageRouter(registry, {
    health: new HealthTracker({ ttlMs: 0, failureThreshold: 2, cooldownMs: 60_000 }),
    sink: { record: (d) => void decisions.push(structuredClone(d)) },
    retry: { attempts: 2, sleep: async () => {} },
  });
  return { registry, primary, secondary, router, decisions };
}

const obj = (key = "u/a/m/b/original/x.jpg") => {
  const body = randomBytes(1024);
  return { key, body, contentType: "image/jpeg", sha256: sha256Hex(body) };
};

describe("StorageRouter — upload routing", () => {
  it("prefers the lowest priority number", async () => {
    const { router } = setup();
    const d = await router.planUpload({ sizeBytes: 10 });
    expect(d.eligible).toEqual(["r2-primary", "oci-secondary"]);
  });

  it("falls back to the secondary when the primary is unhealthy, and records why", async () => {
    const { router, primary, secondary, decisions } = setup();
    primary.healthy = false;
    const input = obj();
    const res = await router.putWithFallback(input);
    expect(res.providerId).toBe("oci-secondary");
    expect(await secondary.headObject(input.key)).not.toBeNull();
    const verdict = decisions[0].candidates.find((c) => c.providerId === "r2-primary");
    expect(verdict).toMatchObject({ accepted: false });
    expect(verdict!.reason).toMatch(/unhealthy/);
  });

  it("fails over mid-request when the primary errors during the write", async () => {
    const { router, primary, decisions } = setup();
    vi.spyOn(primary, "putObject").mockRejectedValue(new StorageError("UNAVAILABLE", "503"));
    const res = await router.putWithFallback(obj());
    expect(res.providerId).toBe("oci-secondary");
    expect(decisions[0].attempts.map((a) => [a.providerId, a.ok])).toEqual([
      ["r2-primary", false],
      ["oci-secondary", true],
    ]);
  });

  it("retries a transient error on the same provider before failing over", async () => {
    const { router, primary } = setup();
    const real = primary.putObject.bind(primary);
    const spy = vi.spyOn(primary, "putObject").mockRejectedValueOnce(new StorageError("UNAVAILABLE", "blip")).mockImplementation(real);
    const res = await router.putWithFallback(obj());
    expect(res.providerId).toBe("r2-primary");
    expect(spy).toHaveBeenCalledTimes(2);
  });

  it("does not fail over on a checksum mismatch (client problem)", async () => {
    const { router } = setup();
    const input = { ...obj(), sha256: sha256Hex(randomBytes(4)) };
    await expect(router.putWithFallback(input)).rejects.toMatchObject({ code: "CHECKSUM_MISMATCH" });
  });

  it("skips providers missing a required capability", async () => {
    const { router } = setup();
    const d = await router.planUpload({ sizeBytes: 10, requires: ["signedPartUpload"] });
    expect(d.eligible).toEqual(["r2-primary"]);
    expect(d.candidates.find((c) => c.providerId === "oci-secondary")!.reason).toMatch(/signedPartUpload/);
  });

  it("skips draining and non-accepting providers, and backup-role providers for primary uploads", async () => {
    const { router } = setup([{ cfg: { status: "draining" } }, { cfg: { role: "backup" } }]);
    const d = await router.planUpload({ sizeBytes: 10 });
    expect(d.eligible).toEqual([]);
    await expect(router.putWithFallback(obj())).rejects.toMatchObject({ code: "NO_PROVIDER" });
  });

  it("uses backup-role providers for replication", async () => {
    const { router } = setup([{}, { cfg: { role: "backup" } }]);
    const d = await router.planUpload({ sizeBytes: 10, operation: "replicate", exclude: ["r2-primary"] });
    expect(d.eligible).toEqual(["oci-secondary"]);
  });

  it("rejects objects larger than a provider's limit", async () => {
    const { router } = setup();
    const d = await router.planUpload({ sizeBytes: 10 * 1024 ** 3 });
    expect(d.eligible).toEqual([]);
  });

  it("opens the circuit after repeated failures", async () => {
    const { router, primary } = setup();
    vi.spyOn(primary, "putObject").mockRejectedValue(new StorageError("UNAVAILABLE", "down"));
    await router.putWithFallback(obj("k1"));
    await router.putWithFallback(obj("k2"));
    const d = await router.planUpload({ sizeBytes: 10 });
    expect(d.eligible).toEqual(["oci-secondary"]);
    expect(d.candidates[0].reason).toMatch(/circuit open/);
  });

  it("is idempotent: retrying the same upload succeeds, a different body at the same key does not", async () => {
    const { router } = setup();
    const input = obj();
    await router.putWithFallback(input);
    await expect(router.putWithFallback(input)).resolves.toMatchObject({ providerId: "r2-primary" });
    const other = obj(input.key);
    await expect(router.putWithFallback(other)).rejects.toMatchObject({ code: "CONFLICT" });
  });
});

describe("StorageRouter — downloads", () => {
  it("serves from the preferred verified replica and falls back when it fails", async () => {
    const { router, primary } = setup();
    const replicas = [
      { providerId: "oci-secondary", key: "k", verified: true },
      { providerId: "r2-primary", key: "k", verified: true },
    ];
    const ok = await router.signedDownload(replicas, { expiresInSeconds: 60 });
    expect(ok.providerId).toBe("r2-primary");

    vi.spyOn(primary, "createSignedDownloadUrl").mockRejectedValue(new StorageError("UNAVAILABLE", "down"));
    const fb = await router.signedDownload(replicas, { expiresInSeconds: 60 });
    expect(fb.providerId).toBe("oci-secondary");
  });

  it("never serves unverified replicas", async () => {
    const { router } = setup();
    const { ordered, skipped } = router.planDownload([{ providerId: "r2-primary", key: "k", verified: false }]);
    expect(ordered).toEqual([]);
    expect(skipped[0].reason).toMatch(/not verified/);
  });

  it("still reads from a draining provider (data being migrated away)", () => {
    const { router } = setup([{ cfg: { status: "draining" } }]);
    const { ordered } = router.planDownload([
      { providerId: "r2-primary", key: "k", verified: true },
      { providerId: "oci-secondary", key: "k", verified: true },
    ]);
    expect(ordered.map((r) => r.providerId)).toEqual(["oci-secondary", "r2-primary"]);
  });
});
