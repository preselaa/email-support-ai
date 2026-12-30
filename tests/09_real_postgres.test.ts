// The same flows again, but on a REAL Postgres server through the REAL production database driver (postgres.js),
// to prove the SQL and the driver glue work outside the in-memory test database.
// Needs a Postgres to talk to: set TEST_PG_URL, or have one on 127.0.0.1:54329. Skipped (not failed) when there is none.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import postgres from 'postgres';
import { readFileSync, readdirSync } from 'node:fs';
import { SUPABASE_STUBS } from './helpers/db.ts';
import { makeWorld, connectAll, type World } from './helpers/fakes.ts';
import { email } from './helpers/fixtures.ts';
import { pgDb } from '../supabase/functions/_shared/pg.ts';
import { handleAdmin, handleAction, handleWorker } from '../supabase/functions/_shared/api.ts';
import type { Db } from '../supabase/functions/_shared/types.ts';

const base = process.env.TEST_PG_URL ?? 'postgres://postgres@127.0.0.1:54329/postgres';
const name = 'support_ai_test_' + Date.now();
let root: any, sql: any, db: Db, w: World, store: string, skip = false;

before(async () => {
  root = postgres(base, { max: 1, connect_timeout: 3, onnotice: () => {} });
  try { await root`select 1`; } catch { skip = true; await root.end({ timeout: 1 }).catch(() => {}); return; }
  await root.unsafe(`create database ${name}`);
  sql = postgres(base.replace(/\/[^/]*$/, '/' + name), { prepare: false, max: 3, onnotice: () => {} });
  await sql.unsafe(SUPABASE_STUBS);
  const dir = new URL('../supabase/migrations/', import.meta.url);
  for (const f of readdirSync(dir).filter((x) => x.endsWith('.sql')).sort()) await sql.unsafe(readFileSync(new URL(f, dir), 'utf8'));
  await sql.unsafe(readFileSync(new URL('002_safe_launch.sql', dir), 'utf8'));       // twice: must be safe to re-run
  db = pgDb(sql);
  store = (await db.q(`select id from stores where slug = 'presela'`))[0].id;
  w = makeWorld(db, { OWNER_EMAIL: 'james@example.com' });
  const [u] = await db.q(`insert into auth.users (email) values ('james@example.com') returning id`);
  w.users.set('james', { userId: u.id, email: 'james@example.com', aal: 'aal2', emailConfirmed: true });
  await connectAll(w, store);
  w.shopify.add({ name: '#48213', email: 'dana@example.com', id: '48213' });
  const c = w.reign.addCustomer('dana@example.com'); const s = w.reign.addSub(c.id); w.reign.addOrder(c.id, { total: 3999, subscriptionId: s.id });
});
after(async () => { if (skip) return; await sql.end({ timeout: 2 }); await root.unsafe(`drop database if exists ${name} with (force)`); await root.end({ timeout: 2 }); });

const admin = (body: any) => handleAdmin(w.deps, { headers: { authorization: 'Bearer james' }, body });
const act = (body: any) => handleAction(w.deps, { headers: { authorization: 'Bearer james' }, body });
const run = () => handleWorker(w.deps, { headers: { 'x-worker-secret': w.env.WORKER_SECRET }, body: {} });

test('real Postgres: migrations, login, inbox reading, drafting, sending, actions, settings and deletion all work', async (t) => {
  if (skip) return t.skip('no Postgres server to test against');
  assert.equal((await admin({ action: 'whoami' })).body.stores.length, 1);

  // read + draft + approve
  w.ai.reply = ({ facts }) => ({ category: 'tracking', reply: `Hi Dana,\n\nYour order ${facts.order?.name} is on its way: ${facts.order?.trackingUrl}\n\nPresela Support` });
  w.mail.deliver(email({ fromEmail: 'dana@example.com', subject: 'Where is order #48213?' }), email({ fromEmail: 'mailer-daemon@x.example', subject: 'Undelivered Mail Returned to Sender' }));
  const r1 = await run();
  assert.equal(r1.status, 200, JSON.stringify(r1.body)); assert.equal(r1.body.jobs.done, 1); assert.equal(r1.body.inboxes[0].skipped, 1);
  const [t1] = await db.q(`select id, order_number, facts, draft_flags, status from tickets where status = 'pending'`);
  assert.equal(t1.order_number, '48213'); assert.equal(t1.facts.order.name, '#48213'); assert.deepEqual(t1.draft_flags, []);
  const all = await act({ type: 'approve_all', store_id: store });
  assert.equal(all.body.sent, 1); assert.equal(w.mail.sent.length, 1);

  // cancel + refund, with the blocked reply in between
  w.ai.reply = () => ({ category: 'multi_refund', reply: "Hi Dana,\n\nYour membership is now cancelled and I'm refunding your most recent payment of $39.99.\n\nPresela Support" });
  const firstId = (await db.q(`select message_id_header from messages where direction = 'out'`))[0].message_id_header;
  w.mail.deliver(email({ fromEmail: 'dana@example.com', subject: 'Re: Where is order #48213?', text: 'Cancel my membership and refund the charge.', inReplyTo: firstId, references: [firstId] }));
  await run();
  assert.equal((await db.q('select 1 from tickets where status <> $1', ['skipped'])).length, 1, 'same thread');
  assert.equal((await act({ type: 'send_reply', ticket_id: t1.id })).status, 409);
  const prev = await act({ type: 'action_preview', ticket_id: t1.id });
  const charge = prev.body.membership.charges[0], sub = prev.body.membership.memberships[0];
  assert.equal((await act({ type: 'cancel_membership', ticket_id: t1.id, subscription_id: sub.id })).body.status, 'done');
  const [a, b] = await Promise.all([act({ type: 'refund', ticket_id: t1.id, reign_order_id: charge.orderId, amount_cents: 3999 }), act({ type: 'refund', ticket_id: t1.id, reign_order_id: charge.orderId, amount_cents: 3999 })]);
  assert.equal(w.reign.refundsMade.length, 1, 'two clicks at once, one refund'); assert.ok(a.body.status === 'done' || b.body.status === 'done');
  assert.equal((await act({ type: 'send_reply', ticket_id: t1.id })).status, 200);
  const todo = await act({ type: 'todo', ticket_id: t1.id, todo_type: 'replacement' });
  assert.equal((await act({ type: 'tick', action_id: todo.body.action.id })).body.status, 'done_manual');
  await assert.rejects(db.q(`update action_log set event = 'x'`), /cannot be changed/);

  // paste, playbook, settings, pause/resume, status, numbers
  const p = await admin({ action: 'paste', store_id: store, text: 'From: omar@example.com\nSubject: Question\n\nDo you ship to Canada?' });
  assert.equal(p.status, 200, JSON.stringify(p.body));
  assert.equal((await admin({ action: 'save_playbook', store_id: store, item: { name: 'Wholesale', rule: 'No wholesale.', example: 'Hi!' } })).status, 200);
  assert.equal((await admin({ action: 'save_playbook', store_id: store, item: { id: 'tracking', rule: 'Changed.' } })).status, 200);
  assert.equal((await admin({ action: 'undo_playbook', store_id: store, playbook_id: 'tracking' })).status, 200);
  assert.equal((await admin({ action: 'save_settings', store_id: store, settings: { rep_hourly_rate: 20, retention_days: 30, auto_daily_cap: 10, signature: 'Presela Team', alert_topic: '' } })).status, 200);
  assert.equal((await admin({ action: 'set_paused', store_id: store, paused: true })).status, 200);
  assert.equal((await admin({ action: 'set_paused', store_id: store, paused: false })).status, 200);
  const st = await admin({ action: 'status', store_id: store });
  assert.equal(st.status, 200); assert.equal(st.body.health.stuck_jobs, 0); assert.equal(st.body.people.length, 1);
  const [practice] = await db.q('select refunds_30d, vip_cancels_30d from support_stats where store_id = $1', [store]);
  assert.deepEqual([practice.refunds_30d, practice.vip_cancels_30d], [0, 0], 'made with a sandbox key: no real money, so not in the numbers');
  await db.q(`update actions set detail = detail - 'sandbox'`);                       // the same actions, as if made with a live key
  const [stats] = await db.q('select * from support_stats where store_id = $1', [store]);
  assert.equal(stats.ai_approved_today >= 1, true); assert.equal(stats.refunds_30d, 1); assert.equal(stats.refund_cents_30d, 3999); assert.equal(stats.vip_cancels_30d, 1);
  assert.ok(Number(stats.ai_cost_today) > 0);
  assert.equal((await db.q('select * from daily_volume where store_id = $1', [store])).length, 14);
  assert.ok((await db.q('select * from analytics_by_type where store_id = $1', [store])).length >= 1);

  // the browser's view on the real server: a stranger sees nothing
  const [stranger] = await db.q(`insert into auth.users (email) values ('stranger@example.com') returning id`);
  const seen = await sql.begin(async (tx: any) => { await tx.unsafe(`select set_config('request.jwt.claims', '${JSON.stringify({ sub: stranger.id, aal: 'aal2', emailConfirmed: true })}', true)`); await tx.unsafe('set local role authenticated'); return [...(await tx.unsafe('select * from tickets'))]; });
  assert.equal(seen.length, 0);

  // delete one customer
  const [cust] = await db.q(`select id from customers where email = 'dana@example.com'`);
  assert.equal((await admin({ action: 'delete_customer', store_id: store, customer_id: cust.id })).status, 200);
  assert.equal((await db.q(`select 1 from messages m join tickets t on t.id = m.ticket_id where t.customer_id = $1`, [cust.id])).length, 0);
});
