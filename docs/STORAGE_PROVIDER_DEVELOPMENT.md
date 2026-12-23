# Adding a storage provider

Adding a provider, such as Backblaze B2, Google Cloud Storage, Azure Blob or AWS S3, is **one new file plus one line**. No other storage service, table, route or UI component changes.

## 1. Write the adapter

Create `src/server/storage/providers/<kind>.ts`. It needs three things:

```ts
export const B2_CAPABILITIES: ProviderCapabilities = { /* be honest; the router trusts this */ };

export class BackblazeB2Provider implements StorageProvider {
  readonly kind = "backblaze-b2";
  readonly capabilities = B2_CAPABILITIES;
  constructor(readonly id: string, settings: B2Settings, creds: B2Credentials) { /* SDK client */ }
  // healthCheck, putObject, headObject, getObject, deleteObject, createSignedDownloadUrl,
  // and the optional methods matching the capabilities you declared.
}

export const backblazeB2Kind: ProviderKindDefinition<B2Settings> = {
  kind: "backblaze-b2",
  displayName: "Backblaze B2",
  capabilities: B2_CAPABILITIES,
  settingsSchema: z.object({ bucket: z.string(), region: z.string() }), // NON-secret only
  secretEnvNames: (id) => [`${envPrefix(id)}_KEY_ID`, `${envPrefix(id)}_APPLICATION_KEY`],
  create: (config, env) => new BackblazeB2Provider(config.id, config.settings, {
    keyId: requireEnv(env, `${envPrefix(config.id)}_KEY_ID`, config.id),
    applicationKey: requireEnv(env, `${envPrefix(config.id)}_APPLICATION_KEY`, config.id),
  }),
};
```

Rules the adapter must follow:

- **Map every SDK error to `StorageError`.** Use `codeFromHttpStatus` as a start, and map the provider's own "precondition failed" error to `CONFLICT`. Never let SDK errors escape.
- **Never put secrets or signed URLs in error messages.** Run SDK messages through `redact()`.
- `headObject` returns `null` for a missing key, and `deleteObject` on a missing key succeeds.
- `putObject` must honour `ifNotExists` (default true) and store `sha256` in object metadata.
- Leave retries to the router: set the SDK's own retries to 1, or disable them.
- Never create public buckets or public objects.

## 2. Register the kind

Add it to `PROVIDER_KINDS` in `src/server/storage/bootstrap.ts`.

## 3. Prove it with the conformance suite

```ts
// tests/b2.conformance.test.ts
runProviderConformance("Backblaze B2", () => makeB2FromEnv(), { multipart: true, fetchSignedUrls: true });
```

The suite (`tests/conformance/provider-conformance.ts`) checks: round-trip bytes and checksum, missing-key behaviour, range reads, conditional writes and idempotent retries, checksum rejection, delete, signed GET and PUT (including that the unsigned URL is refused), multipart create, parts, list, complete and verify, abort, and usage.

A provider is **not** "working" until this suite passes against a real bucket.

## 4. Configure an instance

Add its env vars (see `.env.example` for the pattern) and an instance config (`storage_providers` row or `defaultInstanceConfigs`). Choose a role and priority. Existing media stays where it is. New uploads start using the provider once it is `active` and `accepts_new_uploads`.
