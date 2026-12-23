# Storage architecture

Memora stores original photos and videos in private object storage on more than one cloud. The application never depends on a specific cloud. It depends on one interface, and every cloud is an adapter behind it.

```mermaid
flowchart TB
  subgraph App["Next.js server (Vercel)"]
    API["Route handlers / server actions"] --> Router["StorageRouter"]
    Router --> Health["HealthTracker<br/>(cached checks + circuit breaker)"]
    Router --> Registry["StorageProviderRegistry"]
    Registry --> R2["CloudflareR2Provider"]
    Registry --> B2["BackblazeB2Provider"]
    Registry --> OCI["OracleObjectStorageProvider"]
    Registry -.-> Next["…next provider<br/>(one new file)"]
  end
  Browser["Browser"] -- "signed PUT/GET URLs only" --> R2B[("R2 bucket<br/>private")]
  Browser -- "signed PUT/GET URLs only" --> OCIB[("OCI bucket<br/>private")]
  R2 --> R2B
  OCI --> OCIB
  API --> DB[("Supabase Postgres<br/>RLS")]
```

## Layers

| Layer | File | Knows about clouds? |
|---|---|---|
| Contract | `src/server/storage/types.ts` | No |
| Errors | `src/server/storage/errors.ts` | No. A shared error vocabulary (`NOT_FOUND`, `CONFLICT`, `UNAVAILABLE`, `AUTH`, …) |
| Registry | `src/server/storage/registry.ts` | No. It holds provider *kinds* (factories) and *instances* |
| Router | `src/server/storage/router.ts` | No. It chooses instances by priority, role, status, capability, size and health |
| Health | `src/server/storage/health.ts` | No |
| Checksums | `src/server/storage/checksum.ts` | No. SHA-256 helpers and `verifyObject` |
| Keys | `src/server/storage/keys.ts` | No. Deterministic, provider-independent object keys |
| Adapters | `src/server/storage/providers/*.ts` | **Yes. The only files allowed to import a cloud SDK.** `s3-compatible.ts` is shared by R2 and B2 (and any future S3-compatible service); vendor files only set endpoint, settings and capabilities |
| Wiring | `src/server/storage/bootstrap.ts`, `index.ts` | It lists the adapter kinds |

`index.ts` imports `server-only`, so importing storage code from a client component fails the build.

## Provider kinds vs instances

- A **kind** is an adapter type, for example `cloudflare-r2`. It declares its capabilities, a zod schema for its non-secret settings, the names of the env vars that hold its secrets, and a factory.
- An **instance** is a configured bucket, for example `r2-primary`. It has a role (`primary`, `secondary`, `backup` or `archive`), a priority, a status (`active`, `draining`, `disabled` or `removed`) and settings.

Database rows only ever reference the **instance id** (`media_replicas.provider_id`). Moving data between clouds is therefore a metadata change after a verified copy, not a schema change.

## Secrets

The DB stores non-secret settings only (bucket, region, namespace, account id). Credentials are read from server environment variables named after the instance: `r2-primary` reads `R2_PRIMARY_ACCESS_KEY_ID` and `R2_PRIMARY_SECRET_ACCESS_KEY`. If any are missing, the instance is reported as not started, naming the missing **variables** and never printing values. `redact()` also strips signatures, PAR tokens and PEM keys from error messages before they can reach a log.

## Capabilities

See `ProviderCapabilities` in `types.ts`. The router never sends a request to a provider lacking a required capability. Current matrix:

| Capability | R2 | B2 | OCI | Memory (mock) |
|---|---|---|---|---|
| multipartUpload | ✓ | ✓ | ✓ | ✓ |
| resumableUpload (list parts) | ✓ | ✓ | ✓ | ✓ |
| signedSingleUpload | ✓ presigned PUT | ✓ presigned PUT | ✓ object-write PAR | ✓ |
| signedPartUpload (browser multipart) | ✓ | ✓ | ✗ (PAR multipart planned) | ✓ |
| signedDownload | ✓ presigned GET | ✓ presigned GET | ✓ object-read PAR | ✓ |
| rangeReads | ✓ | ✓ | ✓ | ✓ |
| conditionalWrite (`If-None-Match: *`) | ✓ | ✗ verified: 501 NotImplemented → HEAD-before-PUT | ✓ | ✓ |
| serverChecksumSha256 | ✓ | ✓ verified live (400 BadDigest on mismatch) | ✓ | ✓ |
| usageReporting | ✗ (Cloudflare analytics planned) | ✗ | ✓ approximate | ✓ |
| max object | ~4.995 TiB | 10 TB | 10 TiB | 64 MiB |
| min part | 5 MiB (parts must be equal size) | 5 MiB | 10 MiB (conservative) | 5 MiB |

Because OCI lacks `signedPartUpload`, large browser uploads route to R2 by default. OCI still receives large files through server-side replication (backup mode and migrations).

## Data safety rules enforced in code

- Originals are stored byte-for-byte. Every put carries a SHA-256, which is sent to the provider for validation and also recorded in object metadata.
- Writes are conditional (`If-None-Match: *`), so a retry never overwrites. If the object already exists with the **same** checksum, the write counts as success (`putIdempotent`). A **different** checksum is a `CONFLICT`.
- `verifyObject` checks size and checksum: from metadata (cheap) or by streaming and hashing every byte (used for migrations and backups).
- Only verified replicas are ever served (`planDownload`).
- Buckets stay private. The live conformance suite checks that an unsigned URL is refused.
