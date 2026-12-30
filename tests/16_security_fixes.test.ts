// The things Supabase's security check warned about, and who can read what after login. Checked against the real migration files,
// with the defaults of a NEW Supabase project (like the live one) and of an OLD one.
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { makeDb, addUser, presela, type TestDb } from './helpers/db.ts';

const noFixedPath = (d: TestDb) => d.q(`select p.proname from pg_proc p join pg_namespace n on n.oid = p.pronamespace
  where n.nspname = 'public' and p.prokind = 'f' and not exists (select 1 from unnest(coalesce(p.proconfig, '{}')) c where c like 'search_path=%')
    and not exists (select 1 from pg_depend e where e.objid = p.oid and e.deptype = 'e')`);
const openToStrangers = (d: TestDb) => d.q(`select p.proname from pg_proc p join pg_namespace n on n.oid = p.pronamespace
  where n.nspname = 'public' and p.prosecdef and has_function_privilege('anon', p.oid, 'execute')`);

for (const [kind, oldDefaults] of [['new project', false], ['old project', true]] as const) describe(kind, () => {
let db: TestDb, store: string, james: string, stranger: string;
before(async () => {
  db = await makeDb({ oldDefaults }); store = await presela(db); james = await addUser(db, 'james@example.com'); stranger = await addUser(db, 'x@example.com');
  await db.q(`insert into store_members (store_id, user_id, role) values ($1, $2, 'owner')`, [store, james]);
});
after(() => db.close());

test(`${kind}: every function has a fixed search_path`, async () => assert.deepEqual(await noFixedPath(db), []));
test(`${kind}: no function with extra rights can be run without logging in`, async () => {
  assert.deepEqual(await openToStrangers(db), []);
  await assert.rejects(db.asUser(null, (u) => u.q('select is_member($1)', [store])), /permission denied/);
  await assert.rejects(db.asUser(null, (u) => u.q('select mfa_ok()')), /permission denied/);
});
test(`${kind}: after login everything still shows: the owner sees the store, a stranger does not, and the second code still counts`, async () => {
  const count = async (id: string, aal: string, t: string) => (await db.asUser(id, (u) => u.q(`select 1 from ${t}`), { aal })).length;
  assert.equal(await count(james, 'aal2', 'stores'), 1); assert.equal(await count(james, 'aal2', 'playbook'), 10);
  assert.equal(await count(james, 'aal1', 'stores'), 0, 'password only, no code');
  assert.equal(await count(stranger, 'aal2', 'stores'), 0);
});
test(`${kind}: the owner can read every table and view the page asks for`, async () => {
  const js = readFileSync(new URL('../js/backend.js', import.meta.url), 'utf8');
  const asked = [...new Set([...js.matchAll(/(?:sb\.from|\bq)\('([a-z_]+)'\)/g)].map((m) => m[1]))];
  assert.ok(asked.length >= 12 && asked.includes('stores') && asked.includes('health'), asked.join(' '));
  for (const t of asked) await db.asUser(james, (u) => u.q(`select * from ${t} limit 1`)).catch((e) => assert.fail(`${t}: ${e.message}`));
  assert.equal((await db.asUser(james, (u) => u.q('select * from health'))).length, 1);
});
test(`${kind}: a profile is only shown to the person it belongs to`, async () => {
  if (!oldDefaults) { await assert.rejects(db.asUser(james, (u) => u.q('select 1 from profiles')), /permission denied/, 'the page never reads profiles, so it stays closed'); return; }
  await db.q(`insert into profiles (id, email) values ($1, 'james@example.com'), ($2, 'x@example.com')`, [james, stranger]);
  const p = await db.asUser(james, (u) => u.q<{ id: string }>('select id from profiles')); assert.deepEqual(p.map((r) => r.id), [james]);
});
test(`${kind}: the three locked tables stay locked: rules on, none written, no access`, async () => {
  for (const t of ['app_config', 'store_credentials', 'store_secrets']) {
    const [r] = await db.q<{ rls: boolean; n: number }>(`select c.relrowsecurity as rls, (select count(*)::int from pg_policies p where p.schemaname = 'public' and p.tablename = $1) as n from pg_class c where c.oid = ('public.' || $1)::regclass`, [t]);
    assert.deepEqual(r, { rls: true, n: 0 }, t);
    for (const who of [null, james, stranger]) await assert.rejects(db.asUser(who, (u) => u.q(`select * from ${t}`)), /permission denied/, t);
  }
});
test(`${kind}: the four functions still do their job, also when the caller has a different search_path`, async () => {
  await db.pg.exec(`set search_path = pg_catalog`);
  try {
    const [s] = await db.q<{ id: string }>(`insert into public.stores (slug, name, support_email, signature) values ('b', 'B', 'help@b.example', 'B Support') returning id`);
    assert.equal((await db.q('select 1 from public.playbook where store_id = $1', [s.id])).length, 10, 'a new store gets its playbook');
    const [t] = await db.q<{ id: string }>(`insert into public.tickets (store_id, subject, updated_at) values ($1, 'Hi', '2020-01-01') returning id`, [s.id]);
    const [m] = await db.q<{ id: string }>(`insert into public.messages (store_id, ticket_id, direction, sent_by, body) values ($1, $2, 'in', 'customer', 'Hi') returning id`, [s.id, t.id]);
    await db.q(`insert into public.jobs (store_id, ticket_id, message_id) values ($1, $2, $3)`, [s.id, t.id, m.id]);
    const got = await db.q<{ message_id: string; status: string }>('select * from public.claim_jobs(5, $1)', [s.id]);
    assert.equal(got.length, 1); assert.equal(got[0].status, 'running');
    assert.equal((await db.q('select * from public.claim_jobs(5, $1)', [s.id])).length, 0, 'never taken twice');
    const [u] = await db.q<{ fresh: boolean }>(`update public.tickets set subject = 'Hi again' where id = $1 returning updated_at > '2021-01-01' as fresh`, [t.id]);
    assert.equal(u.fresh, true);
    await db.q(`insert into public.action_log (store_id, event) values ($1, 'requested')`, [s.id]);
    await assert.rejects(db.q(`update public.action_log set event = 'x'`), /cannot be changed or deleted/);
    await assert.rejects(db.q(`delete from public.action_log`), /cannot be changed or deleted/);
  } finally { await db.pg.exec(`set search_path = public`); }
});
test(`${kind}: running all the upgrade files again changes nothing for the worse`, async () => {
  for (const f of ['001_init.sql', '002_safe_launch.sql', '003_settings_in_database.sql', '004_security_fixes.sql', '004_security_fixes.sql'])
    await db.pg.exec(readFileSync(new URL('../supabase/migrations/' + f, import.meta.url), 'utf8').replace(/create extension if not exists pgcrypto;/g, ''));
  assert.deepEqual(await noFixedPath(db), []); assert.deepEqual(await openToStrangers(db), []);
  assert.equal((await db.asUser(james, (u) => u.q('select 1 from stores'))).length, 1);
});
});
