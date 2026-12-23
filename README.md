# Memora

Private, multi-cloud storage for original photos and videos. Built with Next.js and Supabase, with storage on Cloudflare R2 and Oracle Cloud Object Storage behind one provider interface.

> **Status: Phases 1–4 of 10 (foundation).** The storage core, routing and database schema are built and tested. There is no UI, upload API or dashboard yet. See [docs/PHASE_1_AUDIT_AND_PLAN.md](docs/PHASE_1_AUDIT_AND_PLAN.md) for the plan and the status of each phase.

## Commands

```bash
npm install
npm run typecheck   # tsc --noEmit
npm run lint
npm test            # unit + router + mock-provider conformance tests
npm run test:db     # applies the Supabase migration to in-process Postgres and checks RLS
npm run test:live   # conformance suite against the REAL buckets in .env.local (MEMORA_LIVE_TESTS=1)
npm run build
```

## Configuration

Copy `.env.example` to `.env.local` and fill it in. Only `NEXT_PUBLIC_*` variables reach the browser. Storage credentials and the Supabase service-role key are server-only.

## Docs

- [Storage architecture](docs/STORAGE_ARCHITECTURE.md)
- [Storage routing](docs/STORAGE_ROUTING.md)
- [Adding a storage provider](docs/STORAGE_PROVIDER_DEVELOPMENT.md)
- [Database schema](docs/DATABASE_SCHEMA.md)
