import { describe, expect, it } from "vitest";
import { createStorageSystem, createRegistry } from "@/server/storage/bootstrap";
import { codeFromHttpStatus, redact, StorageError } from "@/server/storage/errors";
import { assertSafeKey, originalObjectKey, sanitizeFilename } from "@/server/storage/keys";
import { backoffDelay, withRetry } from "@/server/storage/retry";

const U1 = "11111111-1111-4111-8111-111111111111";
const U2 = "22222222-2222-4222-8222-222222222222";

describe("retry", () => {
  it("backoff grows exponentially and is capped", () => {
    const max = () => 0.999999;
    expect(backoffDelay(0, 100, 5000, max)).toBe(99);
    expect(backoffDelay(3, 100, 5000, max)).toBe(799);
    expect(backoffDelay(20, 100, 5000, max)).toBe(4999);
  });

  it("retries retryable errors and stops on others", async () => {
    let n = 0;
    await expect(
      withRetry(async () => { if (++n < 3) throw new StorageError("UNAVAILABLE", "x"); return "ok"; }, { sleep: async () => {} }),
    ).resolves.toBe("ok");
    n = 0;
    await expect(
      withRetry(async () => { n++; throw new StorageError("AUTH", "no"); }, { sleep: async () => {} }),
    ).rejects.toMatchObject({ code: "AUTH" });
    expect(n).toBe(1);
  });
});

describe("object keys", () => {
  it("are deterministic and provider-independent", () => {
    expect(originalObjectKey(U1, U2, "IMG_0001.HEIC")).toBe(`u/${U1}/m/${U2}/original/IMG_0001.HEIC`);
  });
  it("sanitize hostile filenames", () => {
    expect(sanitizeFilename("../../etc/passwd")).toBe("passwd");
    expect(sanitizeFilename("a\u0000b?.jpg")).toBe("ab_.jpg");
    expect(sanitizeFilename("....")).toBe("file");
    expect(sanitizeFilename("Nainital trip – day 1.jpg")).toBe("Nainital_trip___day_1.jpg");
  });
  it("reject non-uuid ids and unsafe keys", () => {
    expect(() => originalObjectKey("x", U2, "a")).toThrow();
    expect(() => assertSafeKey("a/../b")).toThrow();
    expect(() => assertSafeKey("/abs")).toThrow();
  });
});

describe("error mapping", () => {
  it("treats 501 as unsupported (no retry, no failover) and 507 as quota", () => {
    expect(codeFromHttpStatus(501)).toBe("UNSUPPORTED");
    expect(new StorageError(codeFromHttpStatus(501), "x").retryable).toBe(false);
    expect(codeFromHttpStatus(503)).toBe("UNAVAILABLE");
    expect(codeFromHttpStatus(507)).toBe("QUOTA");
  });
});

describe("redaction", () => {
  it("removes signatures, PAR tokens and private keys", () => {
    const s = redact(
      "https://x/k?X-Amz-Signature=abcdef123&X-Amz-Credential=AKIA/x https://objectstorage.r.oraclecloud.com/p/AbCdEfGhIjKlMnOpQrSt/n/ns/b/b/o/k -----BEGIN RSA PRIVATE KEY-----\nMIIE\n-----END RSA PRIVATE KEY-----",
    );
    expect(s).not.toMatch(/abcdef123|AKIA|AbCdEfGhIjKlMnOpQrSt|MIIE/);
  });
});

describe("bootstrap", () => {
  it("registers the R2, B2 and OCI kinds", () => {
    expect(createRegistry().listKinds().map((k) => k.kind)).toEqual(["cloudflare-r2", "backblaze-b2", "oracle-object-storage"]);
  });

  it("reports missing secrets by name without starting the provider", () => {
    const sys = createStorageSystem({ R2_PRIMARY_ACCOUNT_ID: "a".repeat(32), R2_PRIMARY_BUCKET: "memora" });
    expect(sys.registry.list()).toHaveLength(0);
    expect(sys.failed[0]).toEqual({
      id: "r2-primary",
      reason: "missing env: R2_PRIMARY_ACCESS_KEY_ID, R2_PRIMARY_SECRET_ACCESS_KEY",
    });
  });

  it("starts R2 when settings and secrets are present (no network call)", () => {
    const sys = createStorageSystem({
      R2_PRIMARY_ACCOUNT_ID: "a".repeat(32),
      R2_PRIMARY_BUCKET: "memora",
      R2_PRIMARY_ACCESS_KEY_ID: "test",
      R2_PRIMARY_SECRET_ACCESS_KEY: "test",
    });
    expect(sys.failed).toEqual([]);
    expect(sys.registry.get("r2-primary").kind).toBe("cloudflare-r2");
  });

  it("starts B2 from B2_* env vars", () => {
    const sys = createStorageSystem({ B2_REGION: "us-east-005", B2_BUCKET: "memora-originals", B2_KEY_ID: "k", B2_APPLICATION_KEY: "s" });
    expect(sys.failed).toEqual([]);
    expect(sys.registry.get("b2").kind).toBe("backblaze-b2");
  });

  it("rejects invalid settings instead of guessing", () => {
    const sys = createStorageSystem({
      R2_PRIMARY_ACCOUNT_ID: "not-an-account",
      R2_PRIMARY_BUCKET: "memora",
      R2_PRIMARY_ACCESS_KEY_ID: "t",
      R2_PRIMARY_SECRET_ACCESS_KEY: "t",
    });
    expect(sys.failed[0].id).toBe("r2-primary");
  });
});
