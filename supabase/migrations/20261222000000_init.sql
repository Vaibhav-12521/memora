-- Memora — initial schema
-- Principles:
--  * Every user-owned row carries owner_id and is protected by RLS (owner_id = auth.uid()).
--  * Storage state (media status, replicas, upload jobs, usage, migrations) is written only
--    by the server with the service role, after verification. Clients can read their own rows
--    but cannot mark anything uploaded/verified.
--  * No secrets in the database. storage_providers holds non-secret settings only;
--    credentials live in server environment variables.


-- ---------------------------------------------------------------------------
-- helpers
-- ---------------------------------------------------------------------------
create or replace function public.set_updated_at() returns trigger
language plpgsql set search_path = '' as $$
begin
  new.updated_at = now();
  return new;
end $$;

-- ---------------------------------------------------------------------------
-- profiles
-- ---------------------------------------------------------------------------
create table public.profiles (
  id            uuid primary key references auth.users (id) on delete cascade,
  display_name  text check (char_length(display_name) <= 80),
  avatar_url    text,
  backup_mode   boolean not null default false,   -- keep a verified second copy of every original
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now()
);
create trigger profiles_updated_at before update on public.profiles
  for each row execute function public.set_updated_at();

create or replace function public.handle_new_user() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  insert into public.profiles (id, display_name)
  values (new.id, coalesce(new.raw_user_meta_data ->> 'display_name', split_part(new.email, '@', 1)));
  return new;
end $$;
create trigger on_auth_user_created after insert on auth.users
  for each row execute function public.handle_new_user();

-- ---------------------------------------------------------------------------
-- storage providers (global, admin-managed)
-- ---------------------------------------------------------------------------
create table public.storage_providers (
  id                   text primary key check (id ~ '^[a-z][a-z0-9-]{1,40}$'),
  kind                 text not null,                       -- adapter kind, e.g. cloudflare-r2
  display_name         text not null,
  role                 text not null check (role in ('primary','secondary','backup','archive')),
  priority             integer not null default 100,       -- lower = preferred
  status               text not null default 'active'
                         check (status in ('active','draining','disabled','removed')),
  accepts_new_uploads  boolean not null default true,
  capabilities         jsonb not null default '{}'::jsonb,  -- snapshot of adapter capabilities
  settings             jsonb not null default '{}'::jsonb,  -- NON-SECRET settings only (bucket, region...)
  health_status        text check (health_status in ('healthy','unhealthy','unknown')) default 'unknown',
  health_message       text,
  last_health_check_at timestamptz,
  created_at           timestamptz not null default now(),
  updated_at           timestamptz not null default now()
);
create trigger storage_providers_updated_at before update on public.storage_providers
  for each row execute function public.set_updated_at();

-- ---------------------------------------------------------------------------
-- trips & albums
-- ---------------------------------------------------------------------------
create table public.trips (
  id           uuid primary key default gen_random_uuid(),
  owner_id     uuid not null references public.profiles (id) on delete cascade,
  title        text not null check (char_length(title) between 1 and 160),
  description  text,
  location     text,
  start_date   date,
  end_date     date,
  cover_media_id uuid,
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now(),
  check (end_date is null or start_date is null or end_date >= start_date),
  unique (id, owner_id)
);
create index trips_owner_idx on public.trips (owner_id, start_date desc);
create trigger trips_updated_at before update on public.trips
  for each row execute function public.set_updated_at();

create table public.albums (
  id           uuid primary key default gen_random_uuid(),
  owner_id     uuid not null references public.profiles (id) on delete cascade,
  trip_id      uuid,
  title        text not null check (char_length(title) between 1 and 160),
  description  text,
  cover_media_id uuid,
  sort_order   integer not null default 0,
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now(),
  unique (id, owner_id),
  -- an album can only belong to a trip with the same owner
  foreign key (trip_id, owner_id) references public.trips (id, owner_id) on delete cascade
);
create index albums_owner_idx on public.albums (owner_id, trip_id, sort_order);
create trigger albums_updated_at before update on public.albums
  for each row execute function public.set_updated_at();

-- ---------------------------------------------------------------------------
-- media (one row per original file; never recompressed)
-- ---------------------------------------------------------------------------
create table public.media (
  id                 uuid primary key default gen_random_uuid(),
  owner_id           uuid not null references public.profiles (id) on delete cascade,
  album_id           uuid,
  original_filename  text not null check (char_length(original_filename) between 1 and 512),
  mime_type          text not null,
  size_bytes         bigint not null check (size_bytes >= 0),
  sha256             text not null check (sha256 ~ '^[0-9a-f]{64}$'),
  width              integer,
  height             integer,
  duration_ms        integer,
  taken_at           timestamptz,
  status             text not null default 'pending'
                       check (status in ('pending','uploading','verifying','ready','failed','deleted')),
  created_at         timestamptz not null default now(),
  updated_at         timestamptz not null default now(),
  deleted_at         timestamptz,
  unique (id, owner_id),
  foreign key (album_id, owner_id) references public.albums (id, owner_id) on delete set null (album_id)
);
create index media_owner_album_idx on public.media (owner_id, album_id, taken_at);
create index media_owner_sha_idx on public.media (owner_id, sha256);   -- duplicate detection
create trigger media_updated_at before update on public.media
  for each row execute function public.set_updated_at();

alter table public.trips  add foreign key (cover_media_id) references public.media (id) on delete set null;
alter table public.albums add foreign key (cover_media_id) references public.media (id) on delete set null;

-- Where each copy of a media file lives. Added beyond the brief's table list because one
-- media item can exist on several providers (primary + backup, or during a migration).
create table public.media_replicas (
  media_id     uuid not null references public.media (id) on delete cascade,
  provider_id  text not null references public.storage_providers (id),
  object_key   text not null,
  is_primary   boolean not null default false,
  verified_at  timestamptz,                    -- null = not yet verified; never served
  verify_mode  text check (verify_mode in ('metadata','full')),
  created_at   timestamptz not null default now(),
  primary key (media_id, provider_id)
);
create unique index media_one_primary_replica on public.media_replicas (media_id) where is_primary;
create index media_replicas_provider_idx on public.media_replicas (provider_id);

-- ---------------------------------------------------------------------------
-- usage (maintained by trigger from verified replicas)
-- ---------------------------------------------------------------------------
create table public.storage_usage (
  provider_id   text not null references public.storage_providers (id),
  owner_id      uuid not null references public.profiles (id) on delete cascade,
  bytes         bigint not null default 0,
  object_count  integer not null default 0,
  updated_at    timestamptz not null default now(),
  primary key (provider_id, owner_id)
);

create or replace function public.track_replica_usage() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  delta_bytes bigint;
  delta_count integer;
  m record;
begin
  if tg_op = 'DELETE' then
    if old.verified_at is null then return old; end if;
    select owner_id, size_bytes into m from public.media where id = old.media_id;
    if m is null then return old; end if;  -- media row already gone (cascade)
    delta_bytes := -m.size_bytes; delta_count := -1;
    insert into public.storage_usage as u (provider_id, owner_id, bytes, object_count)
      values (old.provider_id, m.owner_id, 0, 0)
      on conflict (provider_id, owner_id) do nothing;
    update public.storage_usage set bytes = greatest(0, bytes + delta_bytes),
      object_count = greatest(0, object_count + delta_count), updated_at = now()
      where provider_id = old.provider_id and owner_id = m.owner_id;
    return old;
  end if;

  -- count a replica once, when it first becomes verified
  if new.verified_at is not null and (tg_op = 'INSERT' or old.verified_at is null) then
    select owner_id, size_bytes into m from public.media where id = new.media_id;
    insert into public.storage_usage as u (provider_id, owner_id, bytes, object_count)
      values (new.provider_id, m.owner_id, m.size_bytes, 1)
      on conflict (provider_id, owner_id)
      do update set bytes = u.bytes + excluded.bytes, object_count = u.object_count + 1, updated_at = now();
  end if;
  return new;
end $$;
create trigger media_replicas_usage after insert or update of verified_at or delete on public.media_replicas
  for each row execute function public.track_replica_usage();

-- Remove replicas *before* the media row disappears, so the usage trigger can still
-- read its owner and size. (A plain cascade would run after the row is gone.)
create or replace function public.media_release_replicas() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  delete from public.media_replicas where media_id = old.id;
  return old;
end $$;
create trigger media_before_delete before delete on public.media
  for each row execute function public.media_release_replicas();

-- ---------------------------------------------------------------------------
-- upload jobs (resumable, idempotent)
-- ---------------------------------------------------------------------------
create table public.upload_jobs (
  id                 uuid primary key default gen_random_uuid(),
  owner_id           uuid not null references public.profiles (id) on delete cascade,
  media_id           uuid not null references public.media (id) on delete cascade,
  idempotency_key    text not null check (char_length(idempotency_key) between 8 and 200),
  provider_id        text references public.storage_providers (id),
  object_key         text,
  mode               text not null check (mode in ('single','multipart')),
  provider_upload_id text,                       -- multipart upload id (not a secret)
  part_size_bytes    bigint,
  total_parts        integer,
  completed_parts    jsonb not null default '[]'::jsonb,  -- [{partNumber, etag, sizeBytes}]
  expected_size      bigint not null,
  expected_sha256    text not null check (expected_sha256 ~ '^[0-9a-f]{64}$'),
  status             text not null default 'pending'
                       check (status in ('pending','uploading','uploaded','verifying','completed','failed','aborted','expired')),
  attempts           integer not null default 0,
  last_error         text,                       -- safe message only, never URLs or keys
  routing_decision   jsonb,                      -- why this provider was chosen
  expires_at         timestamptz not null default now() + interval '7 days',
  completed_at       timestamptz,
  created_at         timestamptz not null default now(),
  updated_at         timestamptz not null default now(),
  unique (owner_id, idempotency_key),
  check (status <> 'completed' or completed_at is not null)
);
create index upload_jobs_open_idx on public.upload_jobs (status, expires_at)
  where status in ('pending','uploading','uploaded','verifying');
create trigger upload_jobs_updated_at before update on public.upload_jobs
  for each row execute function public.set_updated_at();

-- ---------------------------------------------------------------------------
-- private share links
-- ---------------------------------------------------------------------------
create table public.share_links (
  id                uuid primary key default gen_random_uuid(),
  owner_id          uuid not null references public.profiles (id) on delete cascade,
  token_hash        text not null unique check (token_hash ~ '^[0-9a-f]{64}$'),  -- SHA-256 of the token; raw token never stored
  label             text,
  password_hash     text,                         -- scrypt hash, null = no password
  allow_download    boolean not null default true,
  expires_at        timestamptz,
  revoked_at        timestamptz,
  max_views         integer check (max_views is null or max_views > 0),
  view_count        integer not null default 0,
  last_accessed_at  timestamptz,
  created_at        timestamptz not null default now(),
  unique (id, owner_id)
);
create index share_links_owner_idx on public.share_links (owner_id, created_at desc);

create table public.share_link_albums (
  share_link_id  uuid not null,
  album_id       uuid not null,
  owner_id       uuid not null,
  primary key (share_link_id, album_id),
  -- both sides must belong to the same owner
  foreign key (share_link_id, owner_id) references public.share_links (id, owner_id) on delete cascade,
  foreign key (album_id, owner_id) references public.albums (id, owner_id) on delete cascade
);

-- ---------------------------------------------------------------------------
-- provider migrations (server-only)
-- ---------------------------------------------------------------------------
create table public.storage_migrations (
  id                  uuid primary key default gen_random_uuid(),
  initiated_by        uuid references public.profiles (id) on delete set null,
  source_provider_id  text not null references public.storage_providers (id),
  target_provider_id  text not null references public.storage_providers (id),
  scope               text not null default 'provider' check (scope in ('provider','owner')),
  scope_owner_id      uuid references public.profiles (id) on delete cascade,
  status              text not null default 'planned'
                        check (status in ('planned','running','paused','verifying','completed','failed','cancelled')),
  total_objects       integer not null default 0,
  copied_objects      integer not null default 0,
  verified_objects    integer not null default 0,
  failed_objects      integer not null default 0,
  total_bytes         bigint not null default 0,
  copied_bytes        bigint not null default 0,
  last_error          text,
  started_at          timestamptz,
  completed_at        timestamptz,
  created_at          timestamptz not null default now(),
  updated_at          timestamptz not null default now(),
  check (source_provider_id <> target_provider_id)
);
create trigger storage_migrations_updated_at before update on public.storage_migrations
  for each row execute function public.set_updated_at();

create table public.storage_migration_items (
  migration_id  uuid not null references public.storage_migrations (id) on delete cascade,
  media_id      uuid not null references public.media (id) on delete cascade,
  status        text not null default 'pending'
                  check (status in ('pending','copying','verifying','switched','failed','skipped')),
  attempts      integer not null default 0,
  last_error    text,
  updated_at    timestamptz not null default now(),
  primary key (migration_id, media_id)
);

-- ---------------------------------------------------------------------------
-- Row Level Security
-- ---------------------------------------------------------------------------
alter table public.profiles                enable row level security;
alter table public.storage_providers       enable row level security;
alter table public.trips                   enable row level security;
alter table public.albums                  enable row level security;
alter table public.media                   enable row level security;
alter table public.media_replicas          enable row level security;
alter table public.storage_usage           enable row level security;
alter table public.upload_jobs             enable row level security;
alter table public.share_links             enable row level security;
alter table public.share_link_albums       enable row level security;
alter table public.storage_migrations      enable row level security;
alter table public.storage_migration_items enable row level security;

-- profiles: read/update own
create policy profiles_select on public.profiles for select to authenticated using (id = (select auth.uid()));
create policy profiles_update on public.profiles for update to authenticated
  using (id = (select auth.uid())) with check (id = (select auth.uid()));

-- storage_providers: signed-in users may see which providers exist (no secrets are stored); writes are server-only
create policy storage_providers_select on public.storage_providers for select to authenticated using (true);

-- trips / albums: full CRUD on own rows
create policy trips_all on public.trips for all to authenticated
  using (owner_id = (select auth.uid())) with check (owner_id = (select auth.uid()));
create policy albums_all on public.albums for all to authenticated
  using (owner_id = (select auth.uid())) with check (owner_id = (select auth.uid()));

-- media: read own; create/status changes go through the server (service role) so that
-- nothing can be marked ready without verification. Users may edit album placement only.
create policy media_select on public.media for select to authenticated using (owner_id = (select auth.uid()));
create policy media_update_album on public.media for update to authenticated
  using (owner_id = (select auth.uid())) with check (owner_id = (select auth.uid()));
revoke update on public.media from authenticated;
grant update (album_id) on public.media to authenticated;

-- replicas, usage, upload jobs: read own, server writes
create policy media_replicas_select on public.media_replicas for select to authenticated
  using (exists (select 1 from public.media m where m.id = media_id and m.owner_id = (select auth.uid())));
create policy storage_usage_select on public.storage_usage for select to authenticated using (owner_id = (select auth.uid()));
create policy upload_jobs_select on public.upload_jobs for select to authenticated using (owner_id = (select auth.uid()));

-- share links: owners manage their links; public access is served by the server after token validation
create policy share_links_select on public.share_links for select to authenticated using (owner_id = (select auth.uid()));
create policy share_links_update on public.share_links for update to authenticated
  using (owner_id = (select auth.uid())) with check (owner_id = (select auth.uid()));
create policy share_links_delete on public.share_links for delete to authenticated using (owner_id = (select auth.uid()));
revoke update on public.share_links from authenticated;
grant update (label, expires_at, revoked_at, allow_download) on public.share_links to authenticated;
-- inserts (token generation + hashing) happen on the server

create policy share_link_albums_select on public.share_link_albums for select to authenticated using (owner_id = (select auth.uid()));
create policy share_link_albums_insert on public.share_link_albums for insert to authenticated with check (owner_id = (select auth.uid()));
create policy share_link_albums_delete on public.share_link_albums for delete to authenticated using (owner_id = (select auth.uid()));

-- storage_migrations / items: no policies → only the service role can access them.

-- Seed the default provider rows (non-secret). Settings are filled by the dashboard or by env at runtime.
insert into public.storage_providers (id, kind, display_name, role, priority) values
  ('r2-primary',    'cloudflare-r2',         'Cloudflare R2',               'primary',   10),
  ('b2',            'backblaze-b2',          'Backblaze B2',                'secondary', 15),
  ('oci-secondary', 'oracle-object-storage', 'Oracle Cloud Object Storage', 'secondary', 20)
on conflict (id) do nothing;
