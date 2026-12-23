-- Shared trips: friends who were on a trip see every album and photo in it, and can add
-- their own albums and photos. Folders (sorting) and storage usage stay personal.
--
-- Joining: the trip owner adds a friend's email (they see the trip as soon as they sign in
-- with it), or shares an invite link. Only a hash of the link's token is stored.
-- Nothing is deleted by this migration; deleting a trip now keeps its albums.

-- ---------------------------------------------------------------------------
-- members and invites
-- ---------------------------------------------------------------------------
create table public.trip_members (
  trip_id    uuid not null references public.trips (id) on delete cascade,
  user_id    uuid not null references public.profiles (id) on delete cascade,
  role       text not null check (role in ('owner', 'member')),
  added_by   uuid references public.profiles (id) on delete set null,
  joined_at  timestamptz not null default now(),
  primary key (trip_id, user_id)
);
create index trip_members_user_idx on public.trip_members (user_id);

create table public.trip_invites (
  trip_id     uuid not null references public.trips (id) on delete cascade,
  email       text not null check (email = lower(email) and char_length(email) <= 254 and email ~ '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$'),
  invited_by  uuid not null references public.profiles (id) on delete cascade,
  created_at  timestamptz not null default now(),
  primary key (trip_id, email)
);

alter table public.trips
  add column invite_token_hash text unique check (invite_token_hash ~ '^[0-9a-f]{64}$'),
  add column invite_created_at timestamptz;

-- ---------------------------------------------------------------------------
-- helpers (security definer so policies don't recurse through each other)
-- ---------------------------------------------------------------------------
create or replace function public.is_trip_member(t uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.trip_members where trip_id = t and user_id = (select auth.uid()));
$$;

create or replace function public.is_trip_owner(t uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.trips where id = t and owner_id = (select auth.uid()));
$$;

-- may the current person see this album / put their photos in it?
create or replace function public.can_use_album(a uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from public.albums al
    where al.id = a
      and (al.owner_id = (select auth.uid())
           or (al.trip_id is not null and exists (
                 select 1 from public.trip_members m where m.trip_id = al.trip_id and m.user_id = (select auth.uid())))));
$$;

create or replace function public.shares_trip_with(other uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from public.trip_members a
    join public.trip_members b on b.trip_id = a.trip_id
    where a.user_id = (select auth.uid()) and b.user_id = other);
$$;

revoke execute on function public.is_trip_member(uuid), public.is_trip_owner(uuid), public.can_use_album(uuid), public.shares_trip_with(uuid) from public, anon;
grant execute on function public.is_trip_member(uuid), public.is_trip_owner(uuid), public.can_use_album(uuid), public.shares_trip_with(uuid) to authenticated;

-- the trip's owner is always its first member
create or replace function public.trips_add_owner_member() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  insert into public.trip_members (trip_id, user_id, role, added_by) values (new.id, new.owner_id, 'owner', new.owner_id)
  on conflict (trip_id, user_id) do nothing;
  return new;
end $$;
create trigger trips_add_owner_member after insert on public.trips
  for each row execute function public.trips_add_owner_member();
insert into public.trip_members (trip_id, user_id, role, added_by)
  select id, owner_id, 'owner', owner_id from public.trips
  on conflict (trip_id, user_id) do nothing;

-- ---------------------------------------------------------------------------
-- joining
-- ---------------------------------------------------------------------------
-- Owner adds a friend by email: joins them now if they have an account, otherwise
-- remembers the invite until they sign up with that email.
create or replace function public.invite_to_trip(t uuid, invitee_email text) returns text
language plpgsql security definer set search_path = '' as $$
declare
  e text := lower(trim(invitee_email));
  uid uuid;
begin
  if not public.is_trip_owner(t) then raise exception 'only the trip owner can invite' using errcode = '42501'; end if;
  select id into uid from auth.users where lower(email) = e limit 1;
  if uid is not null then
    insert into public.trip_members (trip_id, user_id, role, added_by) values (t, uid, 'member', (select auth.uid()))
    on conflict (trip_id, user_id) do nothing;
    return 'added';
  end if;
  insert into public.trip_invites (trip_id, email, invited_by) values (t, e, (select auth.uid()))
  on conflict (trip_id, email) do nothing;
  return 'invited';
end $$;

-- Anyone signed in with a valid invite link joins as a member. The server passes the
-- SHA-256 of the token from the link; the raw token is never stored.
create or replace function public.join_trip(token_hash text) returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  t uuid;
begin
  if (select auth.uid()) is null then raise exception 'sign in first' using errcode = '42501'; end if;
  select id into t from public.trips where invite_token_hash = token_hash;
  if t is null then return null; end if;
  insert into public.trip_members (trip_id, user_id, role) values (t, (select auth.uid()), 'member')
  on conflict (trip_id, user_id) do nothing;
  return t;
end $$;

revoke execute on function public.invite_to_trip(uuid, text), public.join_trip(text) from public, anon;
grant execute on function public.invite_to_trip(uuid, text), public.join_trip(text) to authenticated;

-- New accounts pick up the trips they were invited to by email.
create or replace function public.profiles_accept_invites() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  e text;
begin
  select lower(email) into e from auth.users where id = new.id;
  if e is null then return new; end if;
  insert into public.trip_members (trip_id, user_id, role, added_by)
    select trip_id, new.id, 'member', invited_by from public.trip_invites where email = e
    on conflict (trip_id, user_id) do nothing;
  delete from public.trip_invites where email = e;
  return new;
end $$;
create trigger profiles_accept_invites after insert on public.profiles
  for each row execute function public.profiles_accept_invites();

-- ---------------------------------------------------------------------------
-- albums and media may now belong to a trip/album someone else created
-- ---------------------------------------------------------------------------
alter table public.albums drop constraint albums_trip_id_owner_id_fkey;
alter table public.albums add constraint albums_trip_fk
  foreign key (trip_id) references public.trips (id) on delete set null;

alter table public.media drop constraint media_album_id_owner_id_fkey;
alter table public.media add constraint media_album_fk
  foreign key (album_id) references public.albums (id) on delete set null;

-- ---------------------------------------------------------------------------
-- row-level security
-- ---------------------------------------------------------------------------
drop policy trips_all on public.trips;
create policy trips_select on public.trips for select to authenticated
  using (owner_id = (select auth.uid()) or public.is_trip_member(id));
create policy trips_insert on public.trips for insert to authenticated
  with check (owner_id = (select auth.uid()));
create policy trips_update on public.trips for update to authenticated
  using (owner_id = (select auth.uid())) with check (owner_id = (select auth.uid()));
create policy trips_delete on public.trips for delete to authenticated
  using (owner_id = (select auth.uid()));

drop policy albums_all on public.albums;
create policy albums_select on public.albums for select to authenticated
  using (owner_id = (select auth.uid()) or (trip_id is not null and public.is_trip_member(trip_id)));
create policy albums_insert on public.albums for insert to authenticated
  with check (owner_id = (select auth.uid()) and (trip_id is null or public.is_trip_member(trip_id)));
create policy albums_update on public.albums for update to authenticated
  using (owner_id = (select auth.uid()))
  with check (owner_id = (select auth.uid()) and (trip_id is null or public.is_trip_member(trip_id)));
create policy albums_delete on public.albums for delete to authenticated
  using (owner_id = (select auth.uid()));

drop policy media_select on public.media;
create policy media_select on public.media for select to authenticated
  using (owner_id = (select auth.uid()) or (album_id is not null and public.can_use_album(album_id)));
drop policy media_update_album on public.media;
create policy media_update_own on public.media for update to authenticated
  using (owner_id = (select auth.uid()))
  with check (owner_id = (select auth.uid()) and (album_id is null or public.can_use_album(album_id)));

drop policy media_replicas_select on public.media_replicas;
create policy media_replicas_select on public.media_replicas for select to authenticated
  using (exists (
    select 1 from public.media m
    where m.id = media_id
      and (m.owner_id = (select auth.uid()) or (m.album_id is not null and public.can_use_album(m.album_id)))));

-- people on a trip together can see each other's name and card style
create policy profiles_select_trip_mates on public.profiles for select to authenticated
  using (public.shares_trip_with(id));

alter table public.trip_members enable row level security;
create policy trip_members_select on public.trip_members for select to authenticated
  using (user_id = (select auth.uid()) or public.is_trip_member(trip_id));
-- leave a trip yourself, or (owner) remove a member; the owner row can't be removed
create policy trip_members_delete on public.trip_members for delete to authenticated
  using (role = 'member' and (user_id = (select auth.uid()) or public.is_trip_owner(trip_id)));

alter table public.trip_invites enable row level security;
create policy trip_invites_select on public.trip_invites for select to authenticated using (public.is_trip_owner(trip_id));
create policy trip_invites_delete on public.trip_invites for delete to authenticated using (public.is_trip_owner(trip_id));
