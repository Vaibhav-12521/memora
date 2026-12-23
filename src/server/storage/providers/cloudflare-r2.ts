import { z } from "zod";
import { envPrefix, requireEnv, type ProviderKindDefinition } from "../registry";
import type { ProviderCapabilities } from "../types";
import { S3CompatibleProvider } from "./s3-compatible";

const GiB = 1024 ** 3;
const MiB = 1024 ** 2;

/** Limits from Cloudflare's R2 documentation. R2 requires equal-sized parts (except the last). */
export const R2_CAPABILITIES: ProviderCapabilities = {
  multipartUpload: true,
  resumableUpload: true,
  signedSingleUpload: true,
  signedPartUpload: true,
  signedDownload: true,
  rangeReads: true,
  conditionalWrite: true,
  serverChecksumSha256: true,
  usageReporting: false, // S3 API has no bucket-size call; Cloudflare GraphQL analytics is planned.
  maxObjectSizeBytes: Math.floor(4.995 * 1024 * GiB),
  minPartSizeBytes: 5 * MiB,
  maxPartSizeBytes: 5 * GiB,
  maxParts: 10_000,
};

export const r2SettingsSchema = z.object({
  accountId: z.string().regex(/^[a-f0-9]{32}$/, "Cloudflare account id (32 hex chars)"),
  bucket: z.string().min(3).max(63),
  /** "eu" or "fedramp" for jurisdiction-restricted buckets; omit for default. */
  jurisdiction: z.enum(["eu", "fedramp"]).optional(),
});
export type R2Settings = z.infer<typeof r2SettingsSchema>;

export class CloudflareR2Provider extends S3CompatibleProvider {
  constructor(id: string, settings: R2Settings, credentials: { accessKeyId: string; secretAccessKey: string }) {
    const host = settings.jurisdiction
      ? `${settings.accountId}.${settings.jurisdiction}.r2.cloudflarestorage.com`
      : `${settings.accountId}.r2.cloudflarestorage.com`;
    super(id, {
      kind: "cloudflare-r2",
      label: "R2",
      endpoint: `https://${host}`,
      region: "auto",
      bucket: settings.bucket,
      credentials,
      capabilities: R2_CAPABILITIES,
    });
  }
}

export const cloudflareR2Kind: ProviderKindDefinition<R2Settings> = {
  kind: "cloudflare-r2",
  displayName: "Cloudflare R2",
  capabilities: R2_CAPABILITIES,
  settingsSchema: r2SettingsSchema,
  secretEnvNames: (id) => [`${envPrefix(id)}_ACCESS_KEY_ID`, `${envPrefix(id)}_SECRET_ACCESS_KEY`],
  create(config, env) {
    const p = envPrefix(config.id);
    return new CloudflareR2Provider(config.id, config.settings, {
      accessKeyId: requireEnv(env, `${p}_ACCESS_KEY_ID`, config.id),
      secretAccessKey: requireEnv(env, `${p}_SECRET_ACCESS_KEY`, config.id),
    });
  },
};
