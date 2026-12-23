-- Sorting, previews and profile art.
--
-- * categories: each person's sorting folders (defaults from claude-photo-sorter, MIT),
--   which they can rename, describe, add to or remove.
-- * media gains: the folder it is sorted into (and why), small previews kept next to the
--   original, a perceptual fingerprint for finding near-duplicates, and camera/place details.
-- * profiles gain the drawing style of their profile card.
--
-- Nothing here changes or removes an original. Sorting only ever writes labels.

-- ---------------------------------------------------------------------------
-- categories (sorting folders)
-- ---------------------------------------------------------------------------
create table public.categories (
  id          uuid primary key default gen_random_uuid(),
  owner_id    uuid not null references public.profiles (id) on delete cascade,
  key         text not null check (key ~ '^[a-z0-9][a-z0-9-]{0,39}$'),
  kind        text not null check (kind in ('photo', 'video')),
  label       text not null check (char_length(label) between 1 and 60),
  emoji       text not null default '' check (char_length(emoji) <= 16),
  rule        text not null default '' check (char_length(rule) <= 400),
  position    integer not null default 0,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  unique (owner_id, key)
);
create trigger categories_updated_at before update on public.categories
  for each row execute function public.set_updated_at();

alter table public.categories enable row level security;
create policy categories_all on public.categories for all to authenticated
  using (owner_id = (select auth.uid())) with check (owner_id = (select auth.uid()));

-- Default folders for a person. Safe to run again: existing keys are left alone.
create or replace function public.seed_default_categories(uid uuid) returns void
language sql security definer set search_path = '' as $$
  insert into public.categories (owner_id, key, kind, label, emoji, rule, position)
  select uid, d.key, d.kind, d.label, d.emoji, d.rule, d.position
  from (values
    ('selfies',     'photo', 'Selfies',                 '🤳', 'front-camera and mirror selfies of one person', 10),
    ('people',      'photo', 'People & family',         '👨‍👩‍👧', 'photos of other people, groups, family, friends, portraits taken by someone else', 20),
    ('pets',        'photo', 'Pets & animals',          '🐶', 'dogs, cats, any animal is the main subject', 30),
    ('food',        'photo', 'Food & drinks',           '🍜', 'meals, snacks, drinks, cafes, the food is the subject', 40),
    ('travel',      'photo', 'Travel & nature',         '🏔️', 'mountains, beaches, landscapes, monuments, trips, sky and sunsets', 50),
    ('city',        'photo', 'City & nights out',       '🌃', 'streets, buildings, malls, cars, concerts, events, night city', 60),
    ('home',        'photo', 'Home & everyday',         '🏠', 'rooms, desk setups, objects, shopping, products, anything everyday', 70),
    ('docs',        'photo', 'Documents & receipts',    '🧾', 'photos of paper (IDs, bills, notes, whiteboards) and screenshots of payments, bookings, tickets, orders', 80),
    ('memes',       'photo', 'Memes & saved posts',     '💡', 'screenshots of other people''s posts, reels, tweets, articles, memes, ideas saved for later', 90),
    ('screenshots', 'photo', 'Other screenshots',       '📱', 'any other screenshot: chats, apps, settings, maps, emails', 100),
    ('vtalk',       'video', 'Talking & selfie videos', '🎙️', 'a person talking to the camera, vlogs, selfie videos', 110),
    ('vtravel',     'video', 'Travel clips',            '🚗', 'trips, landscapes, roads, outdoor scenery', 120),
    ('vscreen',     'video', 'Screen recordings',       '🖥️', 'recordings of a phone or computer screen', 130),
    ('vclips',      'video', 'Everyday clips',          '🎬', 'every other video: friends, family, pets, food, events', 140)
  ) as d(key, kind, label, emoji, rule, position)
  on conflict (owner_id, key) do nothing;
$$;
revoke execute on function public.seed_default_categories(uuid) from public, anon, authenticated;

create or replace function public.profiles_seed_categories() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  perform public.seed_default_categories(new.id);
  return new;
end $$;
create trigger profiles_seed_categories after insert on public.profiles
  for each row execute function public.profiles_seed_categories();

-- people who already have an account
select public.seed_default_categories(id) from public.profiles;

-- ---------------------------------------------------------------------------
-- media: sorting, duplicates, previews, details
-- ---------------------------------------------------------------------------
alter table public.media
  add column category_key        text,
  add column sort_source         text check (sort_source in ('rules', 'manual', 'ai')),
  add column sort_reason         text check (char_length(sort_reason) <= 200),
  add column sorted_at           timestamptz,
  add column duplicate_of        uuid,
  add column duplicate_kind      text check (duplicate_kind in ('exact', 'near')),
  add column phash               text check (phash ~ '^[0-9a-f]{16}$'),
  add column camera_make         text check (char_length(camera_make) <= 100),
  add column camera_model        text check (char_length(camera_model) <= 100),
  add column lens                text check (char_length(lens) <= 200),
  add column latitude            double precision check (latitude between -90 and 90),
  add column longitude           double precision check (longitude between -180 and 180),
  add column thumb_provider_id   text references public.storage_providers (id),
  add column display_provider_id text references public.storage_providers (id),
  -- a folder or a "duplicate of" always belongs to the same person
  add constraint media_category_fk foreign key (owner_id, category_key)
    references public.categories (owner_id, key) on delete set null (category_key),
  add constraint media_duplicate_fk foreign key (duplicate_of, owner_id)
    references public.media (id, owner_id) on delete set null (duplicate_of),
  add constraint media_not_own_duplicate check (duplicate_of is null or duplicate_of <> id);

create index media_album_category_idx on public.media (album_id, category_key);
create index media_duplicate_of_idx on public.media (duplicate_of) where duplicate_of is not null;

-- People may sort their own media (folder + duplicate marks). Fingerprints, details and
-- previews are written by the server only, after it has checked them.
grant update (category_key, sort_source, sort_reason, sorted_at, duplicate_of, duplicate_kind)
  on public.media to authenticated;

-- ---------------------------------------------------------------------------
-- profiles: profile-card drawing style
-- ---------------------------------------------------------------------------
alter table public.profiles
  add column art_style text not null default 'engraving'
    check (art_style in ('engraving', 'paper', 'sumi', 'riso'));
