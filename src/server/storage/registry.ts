import { z } from "zod";
import { StorageError } from "./errors";
import type { ProviderCapabilities, ProviderInstanceConfig, StorageProvider } from "./types";

export type Env = Record<string, string | undefined>;

/**
 * Everything the platform needs to know about one *kind* of storage
 * (e.g. "cloudflare-r2"). Register a kind once; create any number of instances.
 */
export interface ProviderKindDefinition<S = Record<string, unknown>> {
  kind: string;
  displayName: string;
  capabilities: ProviderCapabilities;
  /** Validates the non-secret settings stored in `storage_providers.settings`. */
  settingsSchema: z.ZodType<S>;
  /**
   * Names of the environment variables holding this instance's secrets.
   * Secrets live only in server env vars — never in the database, never in the browser.
   */
  secretEnvNames(instanceId: string): string[];
  create(config: ProviderInstanceConfig & { settings: S }, env: Env): StorageProvider;
}

/** `r2-primary` -> `R2_PRIMARY`. Used to namespace each instance's env vars. */
export function envPrefix(instanceId: string): string {
  return instanceId.toUpperCase().replace(/[^A-Z0-9]+/g, "_");
}

export function requireEnv(env: Env, name: string, providerId: string): string {
  const v = env[name];
  if (!v || !v.trim()) {
    throw new StorageError("NOT_CONFIGURED", `Missing server env var ${name}`, { providerId });
  }
  return v;
}

const instanceIdSchema = z.string().regex(/^[a-z][a-z0-9-]{1,40}$/, "lowercase letters, digits and dashes");

export class StorageProviderRegistry {
  private kinds = new Map<string, ProviderKindDefinition<never>>();
  private instances = new Map<string, { config: ProviderInstanceConfig; provider: StorageProvider }>();

  registerKind<S>(def: ProviderKindDefinition<S>): void {
    if (this.kinds.has(def.kind)) throw new Error(`Provider kind already registered: ${def.kind}`);
    this.kinds.set(def.kind, def as unknown as ProviderKindDefinition<never>);
  }

  getKind(kind: string): ProviderKindDefinition<unknown> | undefined {
    return this.kinds.get(kind) as ProviderKindDefinition<unknown> | undefined;
  }

  listKinds(): ProviderKindDefinition<unknown>[] {
    return [...this.kinds.values()] as ProviderKindDefinition<unknown>[];
  }

  /** Report which secrets are missing without revealing any values. */
  missingSecrets(config: Pick<ProviderInstanceConfig, "id" | "kind">, env: Env): string[] {
    const def = this.kinds.get(config.kind);
    if (!def) return [];
    return def.secretEnvNames(config.id).filter((n) => !env[n]?.trim());
  }

  /** Validate config, build the adapter, and add it. */
  instantiate(config: ProviderInstanceConfig, env: Env): StorageProvider {
    const def = this.kinds.get(config.kind);
    if (!def) throw new StorageError("NOT_CONFIGURED", `Unknown provider kind: ${config.kind}`, { providerId: config.id });
    instanceIdSchema.parse(config.id);
    const settings = def.settingsSchema.parse(config.settings);
    const provider = def.create({ ...config, settings } as never, env);
    this.add(config, provider);
    return provider;
  }

  /** Add a pre-built provider (tests, mocks). */
  add(config: ProviderInstanceConfig, provider: StorageProvider): void {
    if (config.id !== provider.id) throw new Error(`Config id ${config.id} != provider id ${provider.id}`);
    if (this.instances.has(config.id)) throw new Error(`Provider instance already registered: ${config.id}`);
    this.instances.set(config.id, { config, provider });
  }

  get(id: string): StorageProvider {
    const entry = this.instances.get(id);
    if (!entry) throw new StorageError("NOT_CONFIGURED", `Unknown provider instance: ${id}`, { providerId: id });
    return entry.provider;
  }

  has(id: string): boolean {
    return this.instances.has(id);
  }

  getConfig(id: string): ProviderInstanceConfig {
    const entry = this.instances.get(id);
    if (!entry) throw new StorageError("NOT_CONFIGURED", `Unknown provider instance: ${id}`, { providerId: id });
    return entry.config;
  }

  /** Change routing-relevant config at runtime (status, priority...). */
  updateConfig(id: string, patch: Partial<Omit<ProviderInstanceConfig, "id" | "kind" | "settings">>): void {
    const entry = this.instances.get(id);
    if (!entry) throw new StorageError("NOT_CONFIGURED", `Unknown provider instance: ${id}`, { providerId: id });
    entry.config = { ...entry.config, ...patch };
  }

  /** All instances, sorted by priority (lower first), then id for stability. */
  list(): { config: ProviderInstanceConfig; provider: StorageProvider }[] {
    return [...this.instances.values()].sort(
      (a, b) => a.config.priority - b.config.priority || a.config.id.localeCompare(b.config.id),
    );
  }
}
