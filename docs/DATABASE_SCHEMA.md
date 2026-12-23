# Database schema

Migration: `supabase/migrations/20261222000000_init.sql`. Test it with `npm run test:db`, which applies the migration to an in-process Postgres (PGlite) with Supabase-style roles and grants, then checks RLS as two different users.

```mermaid
erDiagram
  profiles ||--o{ trips : owns
  profiles ||--o{ albums : owns
  profiles ||--o{ media : owns
  trips ||--o{ albums : contains
  albums ||--o{ media : contains
  media ||--o{ media_replicas : "stored as"
  storage_providers ||--o{ media_replicas : holds
  media ||--o{ upload_jobs : "uploaded by"
  profiles ||--o{ share_links : creates
  share_links ||--o{ share_link_albums : exposes
  albums ||--o{ share_link_albums : "shared in"
  storage_providers ||--o{ storage_usage : measures
  storage_migrations ||--o{ storage_migration_items : tracks
```

| Table | Purpose | Client access (RLS) |
|---|---|---|
| `profiles` | One row per auth user (auto-created by trigger); `backup_mode` flag | read/update own |
| `storage_providers` | Provider **instances**: kind, role, priority, status, non-secret settings, last health | read (signed-in); write server-only |
| `trips` | Trips | full CRUD own |
| `albums` | Albums, optionally inside a trip of the **same owner** (composite FK) | full CRUD own |
| `media` | One row per original: filename, mime, size, SHA-256, status | read own; may change `album_id` only. Status and size are server-only |
| `media_replicas` | Where each copy lives (`provider_id`, `object_key`, `is_primary`, `verified_at`) | read own; write server-only |
| `storage_usage` | Bytes and object count per user per provider, maintained by trigger | read own |
| `upload_jobs` | Resumable upload state: mode, multipart upload id, completed parts, expected checksum, routing decision, status | read own; write server-only |
| `share_links` | Hashed token, optional password hash, expiry, revocation, view limits | read/delete own; update label, expiry, revoke and download only; create server-only (the server generates and hashes the token) |
| `share_link_albums` | Albums exposed by a link; both sides must share the same owner (composite FKs) | own |
| `storage_migrations`, `storage_migration_items` | Provider migration progress | **none** (service role only) |

## Why `media_replicas` was added

The brief's table list has no place to record that one file exists in two clouds (backup mode, migrations). Putting `provider_id` on `media` would have tied each media row to a single cloud, the very coupling the architecture forbids. `media_replicas` keys copies by provider **instance id**, so adding or retiring a cloud never changes the media table.

## Invariants enforced by the database

- One primary replica per media item (partial unique index).
- A media item cannot be marked `ready`, nor its size or checksum changed, by a client. Table-level `UPDATE` is revoked; only `album_id` is granted.
- Usage counts only **verified** replicas, and is released before a media row is deleted. A `BEFORE DELETE` trigger removes replicas while the owner and size are still readable.
- `upload_jobs.status = 'completed'` requires `completed_at`.
- `(owner_id, idempotency_key)` is unique on `upload_jobs`.
- Share tokens are stored only as SHA-256 hex. The raw token is never in the DB.

## Verified by `npm run test:db`

Profiles are auto-created. Unverified replicas are not counted and verified ones are. An album cannot be placed in another user's trip, and a second primary replica is rejected. User B cannot see user A's trips, media or usage, cannot insert as A, and updates to A's rows affect 0 rows. User A cannot mark media ready, change its size, insert replicas, insert share links directly, change a token hash, or link another user's album, and sees zero migration rows. A can move media between albums. Deleting media releases usage.
