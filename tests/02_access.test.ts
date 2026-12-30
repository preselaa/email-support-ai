// Bug 5: anyone who signed up got full access, and test mode needed no login at all.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { makeDb, addUser, addStore, presela, type TestDb } from './helpers/db.ts';

let db: TestDb, james: string, stranger: string, vaOther: string, storeA: string, storeB: string;

before(async () => {
  db = await makeDb();
  storeA = await presela(db);
  storeB = await addStore(db, 'Detify', 'help@detify.example');
  james = await addUser(db, 'james@example.com');
  stranger = await addUser(db, 'stranger@example.com');      // signed up on their own, never invited
  vaOther = await addUser(db, 'va@example.com');
  await db.q(`insert into store_members (store_id, user_id, role) values ($1, $2, 'owner'), ($3, $4, 'agent')`, [storeA, james, storeB, vaOther]);
  for (const [sid, mail] of [[storeA, 'dana@example.com'], [storeB, 'omar@example.com']]) {
    const [c] = await db.q(`insert into customers (store_id, email, name) values ($1, $2, 'X') returning id`, [sid, mail]);
    const [t] = await db.q(`insert into tickets (store_id, customer_id, subject, status) values ($1, $2, 'Hi', 'pending') returning id`, [sid, c.id]);
    await db.q(`insert into messages (store_id, ticket_id, direction, sent_by, from_email, body) values ($1, $2, 'in', 'customer', $3, 'my address is 12 Oak St')`, [sid, t.id, mail]);
    await db.q(`insert into store_credentials (store_id, service, secret_enc) values ($1, 'reign', 'enc')`, [sid]);
    await db.q(`insert into mail_connections (store_id, provider, email, secret_enc) values ($1, 'imap', $2, 'enc')`, [sid, 'inbox@' + mail.split('@')[1]]);
  }
});
after(() => db.close());

const TABLES = ['stores', 'customers', 'tickets', 'messages', 'actions', 'events', 'playbook', 'playbook_examples', 'jobs', 'outbox', 'attachments', 'action_log', 'store_members', 'invites', 'ai_usage'];

test('bug 5 (old schema): a brand new sign-up could read every customer email and change anything', async () => {
  const old = await makeDb({ migrations: ['001_init.sql'], oldDefaults: true });
  const sid = await presela(old);
  const [c] = await old.q(`insert into customers (store_id, email) values ($1, 'dana@example.com') returning id`, [sid]);
  await old.q(`insert into tickets (store_id, customer_id, subject) values ($1, $2, 'private')`, [sid, c.id]);
  const someone = await addUser(old, 'anyone@example.com');
  const rows = await old.asUser(someone, (u) => u.q('select subject from tickets'));
  assert.equal(rows.length, 1);
  await old.asUser(someone, (u) => u.q(`update stores set paused = true`));          // and could change settings
  assert.equal((await old.q('select paused from stores'))[0].paused, true);
  await old.close();
});

test('bug 5: with no login, nothing can be read', async () => {
  for (const t of [...TABLES, 'store_credentials', 'store_secrets', 'mail_connections', 'support_stats', 'health']) {
    await assert.rejects(db.asUser(null, (u) => u.q(`select * from ${t}`)), /permission denied/, t);
  }
});

test('bug 5: a stranger who signs up gets nothing', async () => {
  for (const t of TABLES) assert.equal((await db.asUser(stranger, (u) => u.q(`select * from ${t}`))).length, 0, t);
  assert.equal((await db.asUser(stranger, (u) => u.q('select * from support_stats'))).length, 0);
});

test('bug 5: nobody can change data straight from the browser, not even the owner', async () => {
  await assert.rejects(db.asUser(james, (u) => u.q(`update stores set paused = true`)), /permission denied/);
  await assert.rejects(db.asUser(james, (u) => u.q(`insert into store_members (store_id, user_id, role) values ($1, $2, 'owner')`, [storeB, james])), /permission denied/);
  await assert.rejects(db.asUser(stranger, (u) => u.q(`insert into store_members (store_id, user_id, role) values ($1, $2, 'owner')`, [storeA, stranger])), /permission denied/);
  await assert.rejects(db.asUser(james, (u) => u.q(`delete from tickets`)), /permission denied/);
  await assert.rejects(db.asUser(james, (u) => u.q(`select claim_jobs(5)`)), /permission denied/);
});

test('bug 5: keys can never be read from the browser, even by the owner', async () => {
  await assert.rejects(db.asUser(james, (u) => u.q('select * from store_credentials')), /permission denied/);
  await assert.rejects(db.asUser(james, (u) => u.q('select * from store_secrets')), /permission denied/);
  await assert.rejects(db.asUser(james, (u) => u.q('select secret_enc from mail_connections')), /permission denied/);
  await assert.rejects(db.asUser(james, (u) => u.q('select * from mail_connections')), /permission denied/);
  const safe = await db.asUser(james, (u) => u.q('select id, email, provider, status from mail_connections'));
  assert.equal(safe.length, 1);
});

test('step 10: two stores cannot see each other', async () => {
  for (const t of ['customers', 'tickets', 'messages', 'playbook', 'store_members']) {
    const a = await db.asUser(james, (u) => u.q<{ store_id: string }>(`select store_id from ${t}`));
    const b = await db.asUser(vaOther, (u) => u.q<{ store_id: string }>(`select store_id from ${t}`));
    assert.ok(a.length > 0 && a.every((r) => r.store_id === storeA), `${t}: owner of A sees only A`);
    assert.ok(b.length > 0 && b.every((r) => r.store_id === storeB), `${t}: member of B sees only B`);
  }
  assert.deepEqual((await db.asUser(james, (u) => u.q('select name from stores'))).map((r) => r.name), ['Presela']);
  assert.deepEqual((await db.asUser(vaOther, (u) => u.q('select name from stores'))).map((r) => r.name), ['Detify']);
  assert.deepEqual((await db.asUser(vaOther, (u) => u.q('select store_id from support_stats'))).map((r) => r.store_id), [storeB]);
});

test('bug 5: without the second code (authenticator app), even a member reads nothing', async () => {
  assert.equal((await db.asUser(james, (u) => u.q('select * from tickets'), { aal: 'aal1' })).length, 0);
  assert.equal((await db.asUser(james, (u) => u.q('select * from stores'), { aal: 'aal1' })).length, 0);
  assert.equal((await db.asUser(james, (u) => u.q('select * from tickets'), { aal: 'aal2' })).length, 1);
});

test('the action log cannot be edited or deleted by anyone', async () => {
  await db.q(`insert into action_log (store_id, event, detail) values ($1, 'requested', '{"a":1}')`, [storeA]);
  await assert.rejects(db.q(`update action_log set event = 'x'`), /cannot be changed/);
  await assert.rejects(db.q(`delete from action_log`), /cannot be changed/);
  await assert.rejects(db.q(`truncate action_log`), /cannot be changed/);
  assert.equal((await db.q('select * from action_log')).length, 1);
});

test('the migration can be run twice', async () => {
  const { readFileSync } = await import('node:fs');
  await db.pg.exec(readFileSync(new URL('../supabase/migrations/002_safe_launch.sql', import.meta.url), 'utf8'));
  assert.equal((await db.asUser(stranger, (u) => u.q('select * from tickets'))).length, 0);
});
