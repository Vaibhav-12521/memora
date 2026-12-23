# Phase 1 — Audit and implementation plan

_Date: 2026-12-22_

## Audit findings

**There was no existing Memora codebase.** Searched `D:\`, `D:\Project` and the user profile (to depth 3) for any folder, `package.json`, `README` or `index.html` mentioning "memora". Nothing matched. The closest related projects were inspected and are **not** Memora:

| Folder | What it is | Relevance |
|---|---|---|
| `D:\Project\photo-share` | Python LAN app: phone → PC photo transfer, 8 MB chunked resumable uploads, view-only gallery | Proves the chunked/resumable idea; different stack, LAN-only. Left untouched. |
| `D:\Project\memory` | Static single page with image panels | Not a storage platform. Left untouched. |
| `D:\Trip\Nainital …` | 5.7 GB of real trip media (732 HEIC, 136 MOV, 720 AAE sidecars, 32 JPG) | Representative real data: large originals, iPhone formats, sidecar files. Used to size limits, never modified. |

Consequences:
- "Do not delete existing functionality" is satisfied trivially: nothing existed. No existing project was modified.
- Decisions the brief left open were confirmed with the owner: location `D:\Project\memora`; **Next.js (App Router) + Supabase** on Vercel; build phase by phase.
- The brief's `VITE_` rule is applied in its Next.js form: only `NEXT_PUBLIC_*` variables reach the browser, and no secret ever uses that prefix.

### What the real media says about requirements
- Originals reach several hundred MB (iPhone MOV), so **multipart, resumable, direct-to-storage uploads are required**. Vercel functions cap request bodies at about 4.5 MB, so file bytes must never pass through the app server.
- HEIC and MOV must be stored byte-for-byte (no transcoding). Previews are a separate, later concern.
- `.AAE` edit sidecars exist. They are preserved as ordinary media files and never silently discarded.

## Stack and key decisions

| Decision | Choice | Why |
|---|---|---|
| App | Next.js 16 (App Router), React 19, TypeScript strict, Tailwind v4 | Server-only code lives beside UI; one Vercel deployment |
| DB / auth | Supabase Postgres + Supabase Auth, RLS on every table | Brief requirement |
| R2 SDK | `@aws-sdk/client-s3` + `@aws-sdk/s3-request-presigner` | Cloudflare's documented, official way to use R2 |
| OCI SDK | `oci-objectstorage` + `oci-common` | Oracle's official TypeScript SDK |
| Validation | `zod` | Provider settings and, later, API input |
| Tests | `vitest`; `@electric-sql/pglite` (dev only) for RLS tests | Fast, and no Docker needed to test the SQL |
| Server-only guard | `server-only` | Importing storage code from a client component fails the build |

## Implementation plan and status

Legend: ✅ implemented and tested · 🟡 implemented, **not yet tested against real cloud credentials** · ⏳ planned

| Phase | Scope | Status |
|---|---|---|
| 1 | Audit and plan | ✅ this document |
| 2 | Storage interface, capability model, registry, settings validation (zod), error conventions | ✅ |
| 3 | R2 adapter, B2 adapter, OCI adapter (shared S3-compatible base for R2/B2), health checks, connection validation, conformance suite | ✅ suite passes on the mock provider · ✅ **Backblaze B2: 15/15 live conformance tests passed on 2026-12-23** (incl. signed browser multipart) · 🟡 R2 and OCI not yet run against real buckets (both need a card on file to activate) |
| 4 | Priority routing, health/capability checks, fallback, retry/backoff, circuit breaker, idempotency, routing decisions | ✅ (router tests); persisting decisions to `upload_jobs.routing_decision` ⏳ Phase 5 |
| 5 | Upload sessions API (single and multipart, signed parts), resume, verification, download router, backup-mode replication | ⏳ |
| 6 | Schema, migrations, RLS | ✅ SQL tested in PGlite with Supabase-style grants · auth wiring and share-link service ⏳ |
| 7 | Storage dashboard: providers, health, usage, upload history, recovery, safe removal (drain → migrate → verify → switch) | ⏳ |
| 8 | Photography-first UI, using the 11 reference repos (inspected before use) | ⏳ |
| 9 | Integration tests, security checks, build and type checks | Partial: typecheck, lint and unit tests run now |
| 10 | Remaining docs (SYSTEM_ARCHITECTURE, SECURITY, UPLOAD_SYSTEM, BACKUP_AND_MIGRATION, DEPLOYMENT, TROUBLESHOOTING) and the deployment guide | ⏳ (storage docs written now) |

### Next step that needs the owner
Fill `.env.local` with the real R2 and OCI values (see `.env.example`), then run `npm run test:live`. That runs the same conformance suite against the real buckets, writing only under `conformance/<uuid>/` and deleting what it wrote. Until it passes, both adapters stay marked 🟡.
