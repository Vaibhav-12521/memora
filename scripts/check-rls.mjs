import { PGlite } from "@electric-sql/pglite";
// Applies every migration to an in-process Postgres (PGlite) with a stub of Supabase's
// auth schema and default grants, then checks RLS as two different users.
// Run: npm run test:db
import { readdirSync, readFileSync } from "node:fs";
const dir = new URL("../supabase/migrations/", import.meta.url);
const sql = readdirSync(dir).filter((f) => f.endsWith(".sql")).sort().map((f) => readFileSync(new URL(f, dir), "utf8")).join("\n");
const db = new PGlite();
await db.exec(`
create role authenticated; create role anon; create role service_role bypassrls;
create schema auth;
create table auth.users (id uuid primary key, email text, raw_user_meta_data jsonb default '{}');
create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
grant usage on schema auth to authenticated; grant usage, create on schema public to authenticated; alter default privileges in schema public grant all on tables to authenticated, anon, service_role; alter default privileges in schema public grant all on functions to authenticated, anon; grant execute on function auth.uid() to authenticated;
`);
try { await db.exec(sql); } catch (e) { const pos=Number(e.position)||0; console.log('MIGRATION ERROR:', e.message, '@', JSON.stringify(sql.slice(Math.max(0,pos-200), pos+40))); process.exit(1); }
await db.exec(`grant usage on schema public to authenticated, service_role;
grant select, insert, update, delete on all tables in schema public to service_role;
`);
const A='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', B='bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
await db.exec(`insert into auth.users(id,email) values ('${A}','a@x.com'),('${B}','b@x.com');`);
const sha='a'.repeat(64);
// service-role setup
await db.exec(`
insert into trips(id,owner_id,title) values ('10000000-0000-4000-8000-000000000001','${A}','Nainital');
insert into albums(id,owner_id,trip_id,title) values ('20000000-0000-4000-8000-000000000001','${A}','10000000-0000-4000-8000-000000000001','Day 1');
insert into albums(id,owner_id,title) values ('20000000-0000-4000-8000-000000000002','${B}','B album');
insert into media(id,owner_id,album_id,original_filename,mime_type,size_bytes,sha256) values ('30000000-0000-4000-8000-000000000001','${A}','20000000-0000-4000-8000-000000000001','IMG.HEIC','image/heic',1000,'${sha}');
insert into media_replicas(media_id,provider_id,object_key,is_primary) values ('30000000-0000-4000-8000-000000000001','r2-primary','k',true);
`);
const q = async (s) => (await db.query(s)).rows;
const expectFail = async (label, s) => { try { await db.exec(s); console.log('FAIL (allowed):', label); process.exitCode=1; } catch(e){ console.log('ok  rejected:', label, '-', e.message.split('\n')[0]); } };
const check = (label, cond) => { console.log(cond ? 'ok ' : 'FAIL', label); if(!cond) process.exitCode=1; };
check('profiles auto-created', (await q('select count(*)::int n from profiles'))[0].n === 2);
check('unverified replica not counted', (await q('select count(*)::int n from storage_usage'))[0].n === 0);
await db.exec(`update media_replicas set verified_at=now() where media_id='30000000-0000-4000-8000-000000000001'`);
check('verified replica counted', JSON.stringify(await q('select bytes::int, object_count from storage_usage')) === '[{"bytes":1000,"object_count":1}]');
await expectFail('album in another owner\'s trip', `insert into albums(owner_id,trip_id,title) values ('${B}','10000000-0000-4000-8000-000000000001','x')`);
await expectFail('second primary replica', `insert into storage_providers(id,kind,display_name,role) values ('extra','memory','x','backup'); insert into media_replicas(media_id,provider_id,object_key,is_primary) values ('30000000-0000-4000-8000-000000000001','extra','k',true)`);
// as user B
await db.exec(`set role authenticated; select set_config('request.jwt.claim.sub','${B}',false);`);
check('B sees no A trips', (await q('select count(*)::int n from trips'))[0].n === 0);
check('B sees no A media', (await q('select count(*)::int n from media'))[0].n === 0);
check('B sees no A usage', (await q('select count(*)::int n from storage_usage'))[0].n === 0);
check('B sees only own folders', (await q(`select count(*)::int n from categories where owner_id <> '${B}'`)).at(0).n === 0);
check('B can see provider list', (await q('select count(*)::int n from storage_providers'))[0].n >= 2);
await expectFail('B inserts trip as A', `insert into trips(owner_id,title) values ('${A}','evil')`);
const upd = await db.query(`update albums set title='pwned' where owner_id='${A}'`); check('B update on A album affects 0 rows', upd.affectedRows === 0);
// as user A
await db.exec(`select set_config('request.jwt.claim.sub','${A}',false);`);
check('A sees own media', (await q('select count(*)::int n from media'))[0].n === 1);
await expectFail('A marks own media ready (status is server-only)', `update media set status='ready'`);
await expectFail('A inserts replica', `insert into media_replicas(media_id,provider_id,object_key) values ('30000000-0000-4000-8000-000000000001','oci-secondary','k')`);
await expectFail('A inserts share link directly', `insert into share_links(owner_id,token_hash) values ('${A}','${sha}')`);
await expectFail('A links B album to share', `reset role; insert into share_links(id,owner_id,token_hash) values ('40000000-0000-4000-8000-000000000001','${A}','${sha}'); set role authenticated; insert into share_link_albums(share_link_id,album_id,owner_id) values ('40000000-0000-4000-8000-000000000001','20000000-0000-4000-8000-000000000002','${A}')`);
await db.exec(`update media set album_id=null`); check('A can move media between albums', true);
check('A sees zero migration rows', (await q('select count(*)::int n from storage_migrations')).at(0).n === 0);
await expectFail('A updates share token_hash', `update share_links set token_hash='${'b'.repeat(64)}'`);
await expectFail('A updates media size', `update media set size_bytes=1`);
// sorting (migration 3)
check('A got the 14 default folders', (await q('select count(*)::int n from categories')).at(0).n === 14);
await db.exec(`update media set category_key='food', sort_source='manual', sort_reason='moved by you', sorted_at=now()`);
check('A can sort own media into a folder', (await q('select category_key from media')).at(0).category_key === 'food');
await expectFail('A sorts into a folder that does not exist', `update media set category_key='nope'`);
await expectFail('A writes a fingerprint (server-only)', `update media set phash='${'0'.repeat(16)}'`);
await expectFail('A points preview at a provider (server-only)', `update media set thumb_provider_id='r2-primary'`);
await expectFail('A marks own media duplicate of B media', `update media set duplicate_of='30000000-0000-4000-8000-000000000002', duplicate_kind='near'`);
await expectFail('A marks media duplicate of itself', `update media set duplicate_of=id, duplicate_kind='exact'`);
await db.exec(`insert into categories(owner_id,key,kind,label) values ('${A}','beaches','photo','Beaches')`); check('A adds own folder', true);
await expectFail('A adds folder for B', `insert into categories(owner_id,key,kind,label) values ('${B}','x','photo','X')`);
await expectFail('A adds folder with a bad key', `insert into categories(owner_id,key,kind,label) values ('${A}','Bad Key','photo','X')`);
await db.exec(`delete from categories where key='food'`);
check('deleting a folder un-sorts its media (kept, not deleted)', JSON.stringify(await q('select category_key from media')) === '[{"category_key":null}]');
await db.exec(`update profiles set art_style='sumi'`); check('A picks a profile art style', (await q('select art_style from profiles')).at(0).art_style === 'sumi');
await expectFail('A picks an unknown art style', `update profiles set art_style='neon'`);
await db.exec('reset role');
await db.exec(`delete from media where id='30000000-0000-4000-8000-000000000001'`);
check('deleting media releases usage', JSON.stringify(await q('select bytes::int, object_count from storage_usage')) === '[{"bytes":0,"object_count":0}]');
// Deleting a whole account must remove everything it owns (and must not fail).
await db.exec(`insert into media(id,owner_id,original_filename,mime_type,size_bytes,sha256) values ('30000000-0000-4000-8000-000000000009','${A}','b.jpg','image/jpeg',500,'${sha}');
insert into media_replicas(media_id,provider_id,object_key,is_primary,verified_at) values ('30000000-0000-4000-8000-000000000009','r2-primary','k2',true,now());`);
try { await db.exec(`delete from auth.users where id='${A}'`); check('deleting an account succeeds', true); }
catch (e) { check('deleting an account succeeds (' + e.message.split('\n')[0] + ')', false); }
for (const t of ['trips','albums','media','storage_usage']) {
  check(`account deletion removed ${t}`, (await q(`select count(*)::int n from ${t} where owner_id = '${A}'`)).at(0).n === 0);
}
check('account deletion removed profile', (await q(`select count(*)::int n from profiles where id = '${A}'`)).at(0).n === 0);
check('account deletion removed replicas', (await q(`select count(*)::int n from media_replicas`)).at(0).n === 0);
if (!process.exitCode) console.log('\nall database checks passed');
