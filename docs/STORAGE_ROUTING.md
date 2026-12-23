# Storage routing

`StorageRouter` (`src/server/storage/router.ts`) decides where bytes go and where they are read from. It has no cloud-specific code.

## Upload routing

For each registered instance, in priority order (lower number first), the router applies these checks and records a verdict for each one:

```mermaid
flowchart LR
  A[instance] --> B{excluded?}
  B -- no --> C{status active?}
  C -- yes --> D{accepts new uploads?}
  D -- yes --> E{role allowed?<br/>upload: primary/secondary<br/>replicate: any}
  E -- yes --> F{has required<br/>capabilities?}
  F -- yes --> G{size ≤ provider max?}
  G -- yes --> H{circuit closed?}
  H -- yes --> I{health check OK?<br/>cached 30s}
  I -- yes --> OK[eligible]
```

The output is a `RoutingDecision`: the eligible list, every candidate with a reason, and each attempt. It is passed to the `DecisionSink`, and from Phase 5 it is saved in `upload_jobs.routing_decision`, so you can always answer "why did this file go to OCI?".

## Execution, retry and fallback

`executeWithFallback(decision, op)`:

1. Takes the first eligible provider and runs `op` with retries. The backoff is exponential with full jitter (`retry.ts`); defaults are 4 attempts, a 200 ms base and a 5 s cap. Only `UNAVAILABLE` and `UNKNOWN` errors are retried.
2. Moves to the next provider if it still fails with `UNAVAILABLE`, `AUTH`, `QUOTA`, `NOT_CONFIGURED` or `UNKNOWN`.
3. Stops immediately on `INVALID`, `CHECKSUM_MISMATCH` or `CONFLICT`. These are caller or data problems, and another cloud would not fix them.
4. Reports each failure to the health tracker. After 3 consecutive failures the circuit **opens**, and the provider is skipped for 60 s. A passing health check does not close it early: a bucket can answer HEAD while its writes fail.

## Idempotency

Object keys are deterministic: `u/<owner>/m/<media>/original/<sanitized-filename>`. Writes are conditional, so retrying the same upload, whether from the client or the router, is safe:

- If the key is free, the write proceeds.
- If the key exists with the same SHA-256 and size, that counts as success and nothing is rewritten.
- If it exists with a different checksum, the result is `CONFLICT`, and nothing is overwritten.

At the API level (Phase 5), `upload_jobs (owner_id, idempotency_key)` is unique, so a retried "start upload" returns the existing job.

## Download routing

`planDownload(replicas)` keeps only **verified** replicas on providers that are not disabled or removed and whose circuit is closed. It orders them active-first, then by priority. Draining providers still serve reads while their data is migrated away. `signedDownload` tries them in order, so if R2 is down a signed OCI URL is returned instead.

## Usage monitoring

- **Per user, per provider**: the `storage_usage` table is maintained by a trigger. A replica is counted once, when it becomes verified, and uncounted when it is removed.
- **Per bucket**: `provider.getUsage()` is used where the provider supports it (currently OCI). R2 bucket metrics need the Cloudflare GraphQL Analytics API, which is planned.
