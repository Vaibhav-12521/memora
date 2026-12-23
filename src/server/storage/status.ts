import { createRegistry, createStorageSystem, defaultInstanceConfigs } from "./bootstrap";
import type { Env } from "./registry";

export type ProviderSetupState = "not-configured" | "missing-secrets" | "invalid" | "unreachable" | "connected";

export interface ProviderStatusRow {
  id: string;
  name: string;
  role: string;
  state: ProviderSetupState;
  /** Names of env vars to fill in (never values). */
  missing: string[];
  detail?: string;
  latencyMs?: number;
}

const EXPECTED = [
  { id: "r2-primary", kind: "cloudflare-r2", name: "Cloudflare R2", role: "primary", settings: ["R2_PRIMARY_ACCOUNT_ID", "R2_PRIMARY_BUCKET"] },
  { id: "b2", kind: "backblaze-b2", name: "Backblaze B2", role: "secondary", settings: ["B2_REGION", "B2_BUCKET"] },
  {
    id: "oci-secondary",
    kind: "oracle-object-storage",
    name: "Oracle Cloud Object Storage",
    role: "secondary",
    settings: ["OCI_SECONDARY_REGION", "OCI_SECONDARY_NAMESPACE", "OCI_SECONDARY_BUCKET"],
  },
] as const;

/** Live setup status of the default providers. Runs a fresh health check on each started provider. */
export async function getProviderStatus(env: Env): Promise<ProviderStatusRow[]> {
  const system = createStorageSystem(env);
  const configured = new Set(defaultInstanceConfigs(env).map((c) => c.id));
  const registry = createRegistry();

  return Promise.all(
    EXPECTED.map(async (p): Promise<ProviderStatusRow> => {
      const base = { id: p.id, name: p.name, role: p.role };
      const missingSettings = p.settings.filter((n) => !env[n]?.trim());
      const missingSecrets = registry.missingSecrets({ id: p.id, kind: p.kind }, env);
      if (!configured.has(p.id)) {
        return { ...base, state: "not-configured", missing: [...missingSettings, ...missingSecrets] };
      }
      if (missingSecrets.length) return { ...base, state: "missing-secrets", missing: missingSecrets };
      const failed = system.failed.find((f) => f.id === p.id);
      if (failed) return { ...base, state: "invalid", missing: [], detail: failed.reason };
      const health = await system.router.health.check(system.registry.get(p.id), true);
      return {
        ...base,
        state: health.healthy ? "connected" : "unreachable",
        missing: [],
        detail: health.message,
        latencyMs: health.latencyMs,
      };
    }),
  );
}
