import { z } from "zod";
import { envPrefix, requireEnv, type ProviderKindDefinition } from "../registry";
import type { ProviderCapabilities } from "../types";
import { S3CompatibleProvider } from "./s3-compatible";

const GiB = 1024 ** 3;
const MiB = 1024 ** 2;

/**
 * Backblaze B2 through its S3-compatible API.
 * Limits from Backblaze docs (10 TB max file, 5 MB–5 GB parts, 10,000 parts).
 * Verified live on 2026-12-23 against a real bucket:
 *  - serverChecksumSha256: supported (wrong x-amz-checksum-sha256 → 400 BadDigest, nothing stored)
 *  - conditionalWrite: NOT supported (If-None-Match → 501 NotImplemented), so the
 *    shared adapter falls back to HEAD-before-PUT.
 */
export const B2_CAPABILITIES: ProviderCapabilities = {
  multipartUpload: true,
  resumableUpload: true,
  signedSingleUpload: true,
  signedPartUpload: true,
  signedDownload: true,
  rangeReads: true,
  conditionalWrite: false,
  serverChecksumSha256: true,
  usageReporting: false,
  maxObjectSizeBytes: 10 * 1000 * GiB,
  minPartSizeBytes: 5 * MiB,
  maxPartSizeBytes: 5 * GiB,
  maxParts: 10_000,
};

export const b2SettingsSchema = z.object({
  /** From the bucket's S3 endpoint, e.g. s3.us-east-005.backblazeb2.com → us-east-005 */
  region: z.string().regex(/^[a-z]+-[a-z]+-\d{3}$/, "B2 region, e.g. us-east-005"),
  bucket: z.string().min(6).max(63),
});
export type B2Settings = z.infer<typeof b2SettingsSchema>;

export class BackblazeB2Provider extends S3CompatibleProvider {
  constructor(id: string, settings: B2Settings, credentials: { accessKeyId: string; secretAccessKey: string }) {
    super(id, {
      kind: "backblaze-b2",
      label: "B2",
      endpoint: `https://s3.${settings.region}.backblazeb2.com`,
      region: settings.region,
      bucket: settings.bucket,
      credentials,
      capabilities: B2_CAPABILITIES,
    });
  }
}

export const backblazeB2Kind: ProviderKindDefinition<B2Settings> = {
  kind: "backblaze-b2",
  displayName: "Backblaze B2",
  capabilities: B2_CAPABILITIES,
  settingsSchema: b2SettingsSchema,
  secretEnvNames: (id) => [`${envPrefix(id)}_KEY_ID`, `${envPrefix(id)}_APPLICATION_KEY`],
  create(config, env) {
    const p = envPrefix(config.id);
    return new BackblazeB2Provider(config.id, config.settings, {
      accessKeyId: requireEnv(env, `${p}_KEY_ID`, config.id),
      secretAccessKey: requireEnv(env, `${p}_APPLICATION_KEY`, config.id),
    });
  },
};
