-- Fix: deleting an account failed.
-- When a user is deleted, their media rows are removed, which removes their replicas,
-- which fired track_replica_usage(). Its DELETE branch first INSERTed a usage row for the
-- owner, whose profile was already gone, violating storage_usage_owner_id_fkey and
-- aborting the whole account deletion.
-- Now a removed replica only ever decrements an existing usage row, and does nothing
-- when the owner's profile no longer exists (the usage row is cascaded away with it).

create or replace function public.track_replica_usage() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  m record;
begin
  if tg_op = 'DELETE' then
    if old.verified_at is null then return old; end if;
    select owner_id, size_bytes into m from public.media where id = old.media_id;
    if m is null then return old; end if;
    if not exists (select 1 from public.profiles where id = m.owner_id) then return old; end if;
    update public.storage_usage
       set bytes = greatest(0, bytes - m.size_bytes),
           object_count = greatest(0, object_count - 1),
           updated_at = now()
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
