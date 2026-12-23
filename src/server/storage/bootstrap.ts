import { HealthTracker } from "./health";
import { backblazeB2Kind } from "./providers/backblaze-b2";
import { cloudflareR2Kind } from "./providers/cloudflare-r2";
import { oracleObjectStorageKind } from "./providers/oracle-object-storage";
import { StorageProviderRegistry, type Env } from "./registry";
import { StorageRouter, type DecisionSink } from "./router";
import type { ProviderInstanceConfig } from "./types";

/**
 * The provider kinds this deployment knows about.
 * To add a provider: write an adapter in ./providers and add its kind here. Nothing else changes.
 */
export const PROVIDER_KINDS = [cloudflareR2Kind, backblazeB2Kind, oracleObjectStorageKind] as const;

export function createRegistry(): StorageProviderRegistry {
  const registry = new StorageProviderRegistry();
  for (const kind of PROVIDER_KINDS) registry.registerKind(kind as never);
  return registry;
}

/**
 * Default instances, built from non-secret env vars. Phase 3 moves these into the
 * `storage_providers` table (managed from the dashboard); env stays the fallback.
 */
export function defaultInstanceConfigs(env: Env): ProviderInstanceConfig[] {
  const configs: ProviderInstanceConfig[] = [];
  if (env.R2_PRIMARY_ACCOUNT_ID && env.R2_PRIMARY_BUCKET) {
    configs.push({
      id: "r2-primary",
      kind: "cloudflare-r2",
      displayName: "Cloudflare R2",
      role: "primary",
      priority: 10,
      status: "active",
      acceptsNewUploads: true,
      settings: {
        accountId: env.R2_PRIMARY_ACCOUNT_ID,
        bucket: env.R2_PRIMARY_BUCKET,
        ...(env.R2_PRIMARY_JURISDICTION ? { jurisdiction: env.R2_PRIMARY_JURISDICTION } : {}),
      },
    });
  }
  if (env.B2_REGION && env.B2_BUCKET) {
    configs.push({
      id: "b2",
      kind: "backblaze-b2",
      displayName: "Backblaze B2",
      role: "secondary",
      priority: 15,
      status: "active",
      acceptsNewUploads: true,
      settings: { region: env.B2_REGION, bucket: env.B2_BUCKET },
    });
  }
  if (env.OCI_SECONDARY_REGION && env.OCI_SECONDARY_NAMESPACE && env.OCI_SECONDARY_BUCKET) {
    configs.push({
      id: "oci-secondary",
      kind: "oracle-object-storage",
      displayName: "Oracle Cloud Object Storage",
      role: "secondary",
      priority: 20,
      status: "active",
      acceptsNewUploads: true,
      settings: {
        region: env.OCI_SECONDARY_REGION,
        namespace: env.OCI_SECONDARY_NAMESPACE,
        bucket: env.OCI_SECONDARY_BUCKET,
      },
    });
  }
  return configs;
}

export interface StorageSystem {
  registry: StorageProviderRegistry;
  router: StorageRouter;
  /** Instances that could not start, with a safe reason (no secret values). */
  failed: { id: string; reason: string }[];
}

export function createStorageSystem(
  env: Env,
  opts: { configs?: ProviderInstanceConfig[]; sink?: DecisionSink } = {},
): StorageSystem {
  const registry = createRegistry();
  const failed: StorageSystem["failed"] = [];
  for (const config of opts.configs ?? defaultInstanceConfigs(env)) {
    const missing = registry.missingSecrets(config, env);
    if (missing.length) {
      failed.push({ id: config.id, reason: `missing env: ${missing.join(", ")}` });
      continue;
    }
    try {
      registry.instantiate(config, env);
    } catch (err) {
      failed.push({ id: config.id, reason: err instanceof Error ? err.message : "failed to start" });
    }
  }
  const router = new StorageRouter(registry, { health: new HealthTracker(), sink: opts.sink });
  return { registry, router, failed };
}
