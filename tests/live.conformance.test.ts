/**
 * Live conformance against real buckets. Skipped unless credentials are present.
 *   npm run test:live
 * Writes only under conformance/<uuid>/ and deletes what it wrote.
 */
import { describe, it } from "vitest";
import { createStorageSystem } from "@/server/storage/bootstrap";
import { runProviderConformance } from "./conformance/provider-conformance";

const system = createStorageSystem(process.env);
const live = process.env.MEMORA_LIVE_TESTS === "1";

for (const { config, provider } of system.registry.list()) {
  if (live) {
    runProviderConformance(`${config.displayName} (${config.id}, LIVE)`, () => provider, {
      multipart: true,
      fetchSignedUrls: true,
      timeoutMs: 60_000,
    });
  }
}

describe("live provider configuration", () => {
  it.skipIf(!live)("reports providers that failed to start", () => {
    for (const f of system.failed) console.warn(`[live] ${f.id} not started: ${f.reason}`);
  });
  it.skipIf(live)("live tests disabled (set MEMORA_LIVE_TESTS=1 and fill .env.local)", () => {});
});
