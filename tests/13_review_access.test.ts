// Safety review, part 4: who gets in, what they can reach, and what an upgrade closes. Each test here failed before its fix, except the ones marked (guard).
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { makeDb, addUser, addStore, presela, type TestDb } from './helpers/db.ts';
import { makeWorld, connectAll, type World } from './helpers/fakes.ts';
import { email } from './helpers/fixtures.ts';
import { handleAdmin, handleAction, handleWorker, handleOAuthCallback } from '../supabase/functions/_shared/api.ts';
import { tick } from '../supabase/functions/_shared/jobs.ts';
import { parsePasted } from '../supabase/functions/_shared/paste.ts';
import * as imap from '../supabase/functions/_shared/mail/imap.ts';
import * as pg from '../supabase/functions/_shared/pg.ts';
const { safeCustom } = imap, { keyHeaders, supabaseKey, supabaseVerifier } = pg;

let db: TestDb, w: World, A: string, B: string;
const one = async <T = any>(sql: string, p: unknown[] = []) => (await db.q<T>(sql, p))[0];
const as = (t: string | null) => (t ? { authorization: `Bearer ${t}` } : {});
const admin = (t: string | null, body: any) => handleAdmin(w.deps, { headers: as(t), body });
const act = (t: string | null, body: any) => handleAction(w.deps, { headers: as(t), body });
const login = async (tok: string, mail: string, o: { aal?: string; confirmed?: boolean } = {}) => {
  const id = (await one('select id from auth.users where email = $1', [mail]))?.id ?? (await addUser(db, mail));
  w.users.set(tok, { userId: id, email: mail, aal: o.aal ?? 'aal2', emailConfirmed: o.confirmed ?? true }); return id;
};
before(async () => { db = await makeDb(); A = await presela(db); B = await addStore(db, 'Store B', 'help@b.example'); w = makeWorld(db, { OWNER_EMAIL: 'james@example.com' }); });
after(() => db.close());

test('signing up with the owner\'s address without confirming it gives nothing', async () => {
  await login('fake', 'james@example.com', { confirmed: false });
  const r = await admin('fake', { action: 'whoami' });
  assert.deepEqual(r.body.stores, []); assert.equal(r.body.can_create_store, false);
  assert.equal((await db.q('select 1 from store_members')).length, 0);
  assert.equal((await admin('fake', { action: 'save_store', store: { name: 'X', support_email: 'x@y.co' } })).status, 403);
});
test('ownership is handed out only after the second code', async () => {
  await login('nocode', 'james@example.com', { aal: 'aal1' });
  assert.deepEqual((await admin('nocode', { action: 'whoami' })).body.stores, []);
  assert.equal((await db.q('select 1 from store_members')).length, 0);
  await login('james', 'james@example.com');
  assert.equal((await admin('james', { action: 'whoami' })).body.stores.length, 2);
});
test('an invitation needs a confirmed address and the second code too', async () => {
  await admin('james', { action: 'invite', store_id: A, email: 'va@example.com' });
  await login('va-fake', 'va@example.com', { confirmed: false });
  assert.deepEqual((await admin('va-fake', { action: 'whoami' })).body.stores, []);
  await login('va', 'va@example.com');
  assert.deepEqual((await admin('va', { action: 'whoami' })).body.stores, [{ store_id: A, role: 'agent' }]);
});
test('the login check reads "confirmed" from Supabase', async () => {
  const v = (extra: any) => supabaseVerifier((() => Promise.resolve(new Response(JSON.stringify({ id: 'u', email: 'A@b.co', ...extra })))) as any, 'https://x', 'k')('a.b.c');
  assert.equal((await v({}))!.emailConfirmed, false); assert.equal((await v({ email_confirmed_at: '2026-12-30T00:00:00Z' }))!.emailConfirmed, true);
});
test('inviting: the note tells the truth about whether an email went out; a helper can be made an owner, and never the other way round by accident', async () => {
  w.deps.inviteUser = () => Promise.resolve('exists');
  const r = await admin('james', { action: 'invite', store_id: A, email: 'va@example.com', role: 'owner' });
  assert.equal(r.body.email_sent, false); assert.match(r.body.note, /already has a login/i);
  assert.deepEqual((await admin('va', { action: 'whoami' })).body.stores, [{ store_id: A, role: 'owner' }]);
  await admin('james', { action: 'invite', store_id: A, email: 'james@example.com', role: 'agent' });
  assert.equal((await admin('james', { action: 'whoami' })).body.stores.find((s: any) => s.store_id === A).role, 'owner');
  w.deps.inviteUser = () => Promise.reject(new Error('no mail server'));
  assert.doesNotMatch((await admin('james', { action: 'invite', store_id: A, email: 'new@example.com' })).body.note, /sign up/i, 'there is no sign-up button');
  await db.q(`update store_members set role = 'agent' where user_id = $1`, [w.users.get('va')!.userId]);
});

test('(guard) every door, with ids that belong to the other store: nothing opens', async () => {
  await connectAll(w, B, { inbox: 'b@example.com' }); await login('bob', 'bob@example.com');
  await db.q(`insert into store_members (store_id, user_id, role) values ($1, $2, 'owner')`, [A, w.users.get('bob')!.userId]);      // owner of A only
  w.mail.deliver(email({ fromEmail: 'cust@example.com', attachments: [{ filename: 'p.png', contentType: 'image/png', size: 3, content: new Uint8Array([1, 2, 3]) }] })); await tick(w.deps, B);
  const t = await one('select id, customer_id from tickets where store_id = $1', [B]), conn = await one('select id from mail_connections where store_id = $1', [B]), att = await one('select id from attachments where store_id = $1', [B]);
  const a = await one(`insert into actions (store_id, ticket_id, customer_id, type, status) values ($1, $2, $3, 'replacement', 'todo') returning id`, [B, t.id, t.customer_id]);
  const o = await one(`insert into outbox (store_id, ticket_id, send_key, to_email, subject, body, message_id_header, status, sent_by) values ($1, $2, 'k', 'x@y.co', 's', 'b', '<x>', 'unknown', 'human') returning id`, [B, t.id]);
  const h = await one(`insert into playbook_history (store_id, playbook_id, snapshot) values ($1, 'tracking', '{}') returning id`, [B]);
  const inv = await one(`insert into invites (store_id, email) values ($1, 'z@example.com') returning id`, [B]);
  const shut = async (r: Promise<any>, what: string) => { const x = await r; assert.ok([400, 403, 404].includes(x.status), `${what} answered ${x.status}: ${JSON.stringify(x.body).slice(0, 200)}`); assert.doesNotMatch(JSON.stringify(x.body), /cust@example\.com/); };
  for (const type of ['send_reply', 'mark_sent', 'skip', 'redraft', 'action_preview', 'refund', 'cancel_membership', 'change_address', 'todo', 'check_reply']) await shut(act('bob', { type, ticket_id: t.id, store_id: A, body: 'hi', todo_type: 'other' }), type);
  for (const type of ['tick', 'check', 'retry', 'dismiss']) await shut(act('bob', { type, action_id: a.id, store_id: A }), type);
  await shut(act('bob', { type: 'outbox_resolve', outbox_id: o.id, choice: 'resend', store_id: A }), 'outbox_resolve'); await shut(act('bob', { type: 'approve_all', store_id: B }), 'approve_all');
  // his own store id, with things that belong to store B
  for (const [action, x] of Object.entries({ test: { connection_id: conn.id }, disconnect_mail: { connection_id: conn.id }, set_mail_start: { connection_id: conn.id, start_at: '2026-12-20' }, attachment_url: { attachment_id: att.id }, delete_customer: { customer_id: t.customer_id }, test_rule: { ticket_id: t.id, item: {} }, link_order: { ticket_id: t.id, order_number: '1' }, undo_playbook: { history_id: h.id } })) await shut(admin('bob', { action, store_id: A, ...(x as any) }), action);
  await admin('bob', { action: 'cancel_invite', store_id: A, invite_id: inv.id }); assert.equal((await db.q('select 1 from invites where id = $1', [inv.id])).length, 1);
  await admin('bob', { action: 'remove_member', store_id: A, user_id: w.users.get('james')!.userId }); assert.equal((await db.q(`select 1 from store_members where store_id = $1 and user_id = $2`, [B, w.users.get('james')!.userId])).length, 1);
  await db.q(`insert into store_members (store_id, user_id, role) values ($1, $2, 'owner')`, [A, w.users.get('james')!.userId]);      // (bob co-owns A, so there he may remove James. Put back)
  for (const action of ['status', 'save_settings', 'save_keys', 'clear_keys', 'save_playbook', 'delete_playbook', 'set_paused', 'paste', 'invite', 'connect_imap', 'oauth_start', 'test_alert', 'retry_stuck']) await shut(admin('bob', { action, store_id: B, item: {}, settings: {}, email: 'a@b.co', text: 'From: a@b.co\n\nhi', service: 'ai', password: 'x', paused: true }), action);
  await shut(admin('bob', { action: 'save_store', store: { id: B, name: 'mine now' } }), 'save_store');
  await shut(handleWorker(w.deps, { headers: as('bob'), body: { store_id: B } }), 'worker');
  assert.equal((await one('select status from tickets where id = $1', [t.id])).status, 'pending'); assert.equal(w.mail.sent.length, 0);
});

test('mail server names: only real mail servers, never something inside our own network or an unprotected line', async () => {
  for (const h of ['127.0.0.1', 'localhost', '169.254.169.254', '10.0.0.5', '[::1]', '0x7f000001', '2130706433', 'db.internal', 'kong.local', 'mail', 'http://x.com', 'a.com:22', 'evil.com/x']) assert.throws(() => safeCustom({ imapHost: h, smtpHost: 'smtp.good.com' }), /not a mail server name/, h);
  assert.deepEqual(safeCustom({ imapHost: ' IMAP.Example.com ', smtpHost: 'smtp.example.co.uk', imapPort: 22, allowSelfSigned: true, imapSecure: false, user: 'x' }), { imapHost: 'imap.example.com', smtpHost: 'smtp.example.co.uk' });
  let seen: any; const m = w.deps.mail; w.deps.mail = (c: any) => { seen = c; return w.mail; };
  await admin('james', { action: 'connect_imap', store_id: A, provider: 'other', email: 'me@corp.example', password: 'p', custom: { imapHost: 'imap.corp-mail.com', smtpHost: 'smtp.corp-mail.com', allowSelfSigned: true, imapSecure: false, imapPort: 143 } });
  assert.deepEqual([seen.config.allowSelfSigned, seen.config.imapSecure, seen.config.imapPort, seen.config.smtpPort], [undefined, true, 993, 465]);
  assert.equal((await admin('james', { action: 'connect_imap', store_id: A, provider: 'other', email: 'me2@corp.example', password: 'p', custom: { imapHost: '127.0.0.1', smtpHost: '127.0.0.1' } })).status, 400);
  w.deps.mail = m;
});
test('one inbox cannot be connected to two stores (both would answer the same email)', async () => {
  const r = await admin('james', { action: 'connect_imap', store_id: B, provider: 'other', email: 'me@corp.example', password: 'p', custom: { imapHost: 'imap.corp-mail.com', smtpHost: 'smtp.corp-mail.com' } });
  assert.equal(r.status, 400); assert.match(r.body.error, /already connected to another store/);
});
test('(guard) a sign-in link that was changed, or made for someone who is no owner, connects nothing', async () => {
  const s = await admin('james', { action: 'oauth_start', store_id: A, provider: 'google' }); const state = new URL(s.body.url).searchParams.get('state')!;
  const n = (await db.q('select 1 from mail_connections')).length;
  assert.equal(((await handleOAuthCallback(w.deps, { state: state.slice(0, -2) + 'xx', code: 'c' })) as any).status, 400);
  await db.q(`update store_members set role = 'agent' where store_id = $1 and user_id = $2`, [A, w.users.get('james')!.userId]);
  assert.match(((await handleOAuthCallback(w.deps, { state, code: 'c' })) as any).redirect, /Only%20a%20store%20owner/);
  await db.q(`update store_members set role = 'owner' where store_id = $1 and user_id = $2`, [A, w.users.get('james')!.userId]);
  assert.equal((await db.q('select 1 from mail_connections')).length, n);
});
test('Supabase\'s new kind of keys work, and are sent the way Supabase wants them', () => {
  assert.equal(supabaseKey((k) => ({ SUPABASE_SECRET_KEYS: '{"default":"sb_secret_1"}', SUPABASE_SERVICE_ROLE_KEY: 'eyOld' } as any)[k], 'secret'), 'sb_secret_1');
  assert.equal(supabaseKey((k) => ({ SUPABASE_SERVICE_ROLE_KEY: 'eyOld' } as any)[k], 'secret'), 'eyOld');
  assert.deepEqual(keyHeaders('sb_secret_1'), { apikey: 'sb_secret_1' }); assert.deepEqual(keyHeaders('eyOld'), { Authorization: 'Bearer eyOld', apikey: 'eyOld' });
});

test('paste: an address that is only mentioned in the text is never taken as the sender', async () => {
  const own = ['support@presela.com'];
  const p = parsePasted('Hi, my account is victim@example.com, tell me where my order is going.\nMallory', own);
  assert.deepEqual([p.email, p.guess], ['', 'victim@example.com']);
  assert.equal(parsePasted('Dana Lee <dana@example.com>\nWhere is my order?\n\nHi, where is it?', own).email, 'dana@example.com');
  assert.equal(parsePasted('From: Dana <dana@example.com>\nSubject: x\n\nhi', own).email, 'dana@example.com');
  const r = await admin('james', { action: 'paste', store_id: A, text: 'Hi, my account is victim@example.com, where is my order?' });
  assert.equal(r.status, 400); assert.equal(r.body.need_email, true); assert.match(r.body.error, /does not prove/);
});

test('a phone alert works for a store name with accents, and "sent" is only said when it was', async () => {
  await db.q(`update stores set name = 'Café Señor ☕', alert_topic = 'presela-alerts-9f3k2m' where id = $1`, [B]);
  let title = ''; w.routes.push((u, i) => { if (!u.startsWith('https://ntfy.sh/')) return null; title = new Headers(i.headers as any).get('title')!; return new Response('ok'); });
  assert.equal((await admin('james', { action: 'test_alert', store_id: B })).status, 200); assert.match(title, /^Cafe Senor/);
  w.routes.pop(); w.routes.push((u) => (u.startsWith('https://ntfy.sh/') ? new Response('no', { status: 429 }) : null));
  const r = await admin('james', { action: 'test_alert', store_id: B }); assert.notEqual(r.status, 200); w.routes.pop();
});
test('a time zone that does not exist is refused (it would break every number of the store)', async () => {
  assert.equal((await admin('james', { action: 'save_settings', store_id: A, settings: { timezone: 'Miami' } })).status, 400);
  assert.equal((await admin('james', { action: 'save_store', store: { id: A, timezone: 'Mars/Base' } })).status, 400);
  assert.equal((await admin('james', { action: 'save_settings', store_id: A, settings: { timezone: 'America/New_York' } })).status, 200);
});

// ---------- upgrading the database James already has ----------
test('upgrade: a database with the old "no login" testing rules and old data is closed, and nothing is lost', async () => {
  const old = await makeDb({ migrations: ['001_init.sql'], oldDefaults: true });
  await old.pg.exec(readFileSync(new URL('./samples/old_dev_open_access.sql', import.meta.url), 'utf8'));
  const s = await presela(old), stranger = await addUser(old, 'stranger@example.com');
  await old.q(`insert into customers (id, store_id, email, name) values ('11111111-1111-1111-1111-111111111111', $1, 'dana@example.com', 'Dana')`, [s]);
  const [t] = await old.q<any>(`insert into tickets (store_id, customer_id, jmap_thread_id, subject, category, status) values ($1, '11111111-1111-1111-1111-111111111111', 'T1', 'Old thread', 'refund', 'resolved') returning id`, [s]);
  await old.q(`insert into messages (store_id, ticket_id, direction, sent_by, body, jmap_email_id) values ($1, $2, 'in', 'customer', 'old email', 'E1')`, [s, t.id]);
  await old.q(`insert into actions (store_id, ticket_id, type, status) values ($1, $2, 'cancel_vip', 'manual'), ($1, $2, 'refund', 'done')`, [s, t.id]);
  await old.q(`create policy "my own extra rule" on tickets for all to anon using (true) with check (true)`);
  assert.ok((await old.asUser(null, (d) => d.q('select * from tickets'))).length > 0, 'before: a stranger with no login could read everything');
  const sql = readFileSync(new URL('../supabase/migrations/002_safe_launch.sql', import.meta.url), 'utf8');
  await old.pg.exec(sql); await old.pg.exec(sql);                                    // twice
  for (const table of ['tickets', 'messages', 'customers', 'events', 'actions', 'stores', 'playbook', 'profiles']) {
    await assert.rejects(old.asUser(null, (d) => d.q(`select * from ${table}`)), /permission denied/, `no login: ${table}`);
    if (table !== 'profiles') assert.equal((await old.asUser(stranger, (d) => d.q(`select * from ${table}`))).length, 0, `a stranger: ${table}`);
    await assert.rejects(old.asUser(stranger, (d) => d.q(`update ${table} set ${table === 'profiles' ? 'email' : table === 'stores' ? 'name' : 'store_id'} = null`)), /permission denied/);
  }
  assert.equal((await old.q('select 1 from pg_policies where schemaname = $1 and policyname not in ($2, $3)', ['public', 'member_read', 'own_profile'])).length, 0, 'no old rule is left');
  assert.deepEqual((await old.q<any>(`select c.relname from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'public' and c.relkind = 'r' and not c.relrowsecurity`)).map((x) => x.relname), [], 'every table is locked');
  const [m] = await old.q<any>(`select t.provider_thread_id, m.provider_message_id from tickets t join messages m on m.ticket_id = t.id`);
  assert.deepEqual([m.provider_thread_id, m.provider_message_id], ['T1', 'E1']);
  const acts = await old.q<any>('select type, status, customer_id, confirmed_at from actions order by type');
  assert.equal(acts[0].status, 'todo'); assert.equal(acts[0].customer_id, '11111111-1111-1111-1111-111111111111', 'the old manual job is a to-do again, tied to its customer');
  assert.equal(acts[1].confirmed_at, null, 'an old "done" refund (it went through Shopify, so no money moved) proves nothing');
  await old.close();
});
test('bug list "Smaller": no password in the schedule, no made-up "Phase 1" or ParcelPanel', () => {
  const f = (p: string) => readFileSync(new URL('../' + p, import.meta.url), 'utf8');
  const cron = f('supabase/cron.sql'); assert.match(cron.slice(cron.indexOf('cron.schedule(')), /vault\.decrypted_secrets/); assert.doesNotMatch(cron.slice(cron.indexOf('cron.schedule(')), /YOUR-WORKER-SECRET|x-setup-token/);
  for (const p of ['index.html', 'js/app.js', 'js/data.js', 'js/demo.js']) assert.doesNotMatch(f(p), /ParcelPanel|Phase 1|escalate_phone/i, p);
});
test('running the first database file again by mistake (or by an automatic deploy) opens nothing and breaks nothing', async () => {
  const d = await makeDb(), s = await presela(d), stranger = await addUser(d, 'stranger2@example.com');
  await d.q(`insert into customers (store_id, email) values ($1, 'dana@example.com')`, [s]);
  const file = (n: string) => readFileSync(new URL('../supabase/migrations/' + n, import.meta.url), 'utf8').replace(/create extension if not exists pgcrypto;/g, '');
  await d.pg.exec(file('001_init.sql'));
  assert.equal((await d.asUser(stranger, (x) => x.q('select * from customers'))).length, 0, 'a stranger still sees nothing, even before 002 runs again');
  await assert.rejects(d.asUser(stranger, (x) => x.q(`update customers set name = 'x'`)), /permission denied/);
  assert.equal((await d.q('select ai_approved_today from support_stats where store_id = $1', [s])).length, 1, 'the numbers still work');
  await d.pg.exec(file('002_safe_launch.sql'));
  assert.equal((await d.q('select 1 from pg_policies where policyname = $1', ['team_all'])).length, 0); await d.close();
});
test('bug 17: no made-up numbers on the live screens (ratings only from real customers, no busy hours, no "+12%"), and every number comes from the database', () => {
  const f = (p: string) => readFileSync(new URL('../' + p, import.meta.url), 'utf8');
  for (const p of ['js/app.js', 'js/backend.js', 'index.html']) { assert.doesNotMatch(f(p), /Math\.random|\b4\.7\b|\+\s?\d+(?:\.\d+)?%|busiest|busy hours/i, p); assert.doesNotMatch(f(p).replace(/window\.DemoBackend/g, ''), /SUPPORT_DATA/, p); }
  assert.match(f('js/app.js'), /csat_good_30d/, 'the rating is counted from real answers');
  const old = "kpi('CSAT', '4.7/5', 'smile', '#22c55e', '+12%')"; assert.match(old, /4\.7|\+\s?\d+%/, 'the check does catch the old kind');
});
