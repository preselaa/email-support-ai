// Steps 2, 5 and 10 through the same doors the dashboard uses. Bugs 5, 20, 22 and Paste mode.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { makeDb, addUser, addStore, presela, type TestDb } from './helpers/db.ts';
import { makeWorld, connectAll, type World } from './helpers/fakes.ts';
import { email } from './helpers/fixtures.ts';
import { handleAdmin, handleAction, handleWorker } from '../supabase/functions/_shared/api.ts';
import { tick } from '../supabase/functions/_shared/jobs.ts';

let db: TestDb, w: World, store: string, other: string;
const as = (token: string | null) => (token ? { authorization: `Bearer ${token}` } : {});
const admin = (token: string | null, body: any) => handleAdmin(w.deps, { headers: as(token), body });
const act = (token: string | null, body: any) => handleAction(w.deps, { headers: as(token), body });
const one = async <T = any>(sql: string, p: unknown[] = []) => (await db.q<T>(sql, p))[0];

before(async () => {
  db = await makeDb(); store = await presela(db); w = makeWorld(db, { OWNER_EMAIL: 'james@example.com' });
  other = await addStore(db, 'Second Store', 'help@second.example');
  for (const [tok, mail, aal] of [['james', 'james@example.com', 'aal2'], ['james-nocode', 'james@example.com', 'aal1'], ['stranger', 'stranger@example.com', 'aal2'], ['va', 'va@example.com', 'aal2']] as const) {
    const id = (await db.q<any>('select id from auth.users where email = $1', [mail]))[0]?.id ?? (await addUser(db, mail));
    w.users.set(tok, { userId: id, email: mail, aal, emailConfirmed: true });
  }
  await connectAll(w, store);
  w.shopify.add({ name: '#48213', email: 'dana@example.com', id: '48213' });
  const c = w.reign.addCustomer('dana@example.com'); const s = w.reign.addSub(c.id); w.reign.addOrder(c.id, { total: 3999, subscriptionId: s.id });
});
after(() => db.close());

test('bug 5: with no login every door is shut', async () => {
  for (const body of [{ action: 'status', store_id: store }, { action: 'paste', store_id: store, text: 'hi' }, { action: 'save_keys', store_id: store, service: 'ai', secrets: { key: 'x' } }, { action: 'whoami' }])
    assert.equal((await admin(null, body)).status, 401, JSON.stringify(body));
  assert.equal((await act(null, { type: 'approve_all', store_id: store })).status, 401);
  assert.equal((await handleWorker(w.deps, { headers: {}, body: {} })).status, 401);
  assert.equal((await handleWorker(w.deps, { headers: { 'x-worker-secret': 'wrong' }, body: {} })).status, 401);
  assert.equal((await handleWorker(w.deps, { headers: { 'x-setup-token': 'anything' }, body: {} })).status, 401, 'the old setup password opens nothing');
});

test('bug 5: the first owner is the one named in OWNER_EMAIL, and nobody else', async () => {
  const s = await admin('stranger', { action: 'whoami' });
  assert.deepEqual(s.body.stores, []);
  const j = await admin('james', { action: 'whoami' });
  assert.deepEqual(j.body.stores.map((x: any) => x.role), ['owner', 'owner']);
  assert.equal((await admin('stranger', { action: 'whoami' })).body.stores.length, 0);
});

test('bug 5: a stranger who signed up gets nothing from any door', async () => {
  assert.equal((await admin('stranger', { action: 'status', store_id: store })).status, 403);
  assert.equal((await admin('stranger', { action: 'paste', store_id: store, text: 'From: a@b.co\n\nhi' })).status, 403);
  assert.equal((await admin('stranger', { action: 'save_store', store: { name: 'Mine', support_email: 'x@y.co' } })).status, 403);
  assert.equal((await act('stranger', { type: 'approve_all', store_id: store })).status, 403);
  assert.equal((await handleWorker(w.deps, { headers: as('stranger'), body: { store_id: store } })).status, 403);
});

test('bug 5: the owner without the second code is asked for it', async () => {
  const r = await admin('james-nocode', { action: 'status', store_id: store });
  assert.equal(r.status, 403); assert.equal(r.body.need_mfa, true);
});

test('invite only: an invited helper gets that one store, as an agent', async () => {
  assert.equal((await admin('va', { action: 'status', store_id: store })).status, 403);
  const inv = await admin('james', { action: 'invite', store_id: store, email: 'VA@example.com' });
  assert.equal(inv.status, 200);
  const me = await admin('va', { action: 'whoami' });
  assert.deepEqual(me.body.stores, [{ store_id: store, role: 'agent' }]);
  assert.equal((await admin('va', { action: 'status', store_id: store })).status, 200);
  assert.equal((await admin('va', { action: 'status', store_id: other })).status, 403, 'not the other store');
});

test('only an owner can refund, cancel, change keys, invite or connect inboxes', async () => {
  w.mail.deliver(email({ fromEmail: 'dana@example.com', subject: 'refund', text: 'please refund me' }));
  await tick(w.deps);
  const t = await one(`select id from tickets where store_id = $1 order by created_at desc limit 1`, [store]);
  for (const body of [{ type: 'refund', ticket_id: t.id, reign_order_id: w.reign.orders[0].id, amount_cents: 100 }, { type: 'cancel_membership', ticket_id: t.id, subscription_id: w.reign.subs[0].id }, { type: 'todo', ticket_id: t.id, todo_type: 'replacement' }])
    assert.equal((await act('va', body)).status, 403, body.type);
  for (const body of [{ action: 'save_keys', store_id: store, service: 'ai', secrets: { key: 'k' } }, { action: 'invite', store_id: store, email: 'x@y.co' }, { action: 'connect_imap', store_id: store, provider: 'yahoo', email: 'a@yahoo.com', password: 'p' }, { action: 'delete_customer', store_id: store, customer_id: 'x' }, { action: 'save_settings', store_id: store, settings: {} }])
    assert.equal((await admin('va', body)).status, 403, body.action);
  assert.equal(w.reign.posts, 0);
  assert.equal((await act('va', { type: 'action_preview', ticket_id: t.id })).status, 200, 'a helper can look, and can send approved replies');
});

test('the worker secret runs the email check, and nothing else', async () => {
  const good = { 'x-worker-secret': w.env.WORKER_SECRET };
  assert.equal((await handleWorker(w.deps, { headers: good, body: {} })).status, 200);
  assert.equal((await handleAction(w.deps, { headers: good, body: { type: 'approve_all', store_id: store } })).status, 403);
  assert.equal((await handleAdmin(w.deps, { headers: good, body: { action: 'status', store_id: store } })).status, 403);
});

test('keys are tested before saving, stored encrypted, and never sent back', async () => {
  const bad = await admin('james', { action: 'save_keys', store_id: store, service: 'reign', secrets: { key: 'sk_live_wrong' } });
  assert.equal(bad.status, 400); assert.match(bad.body.error, /does not look like a Reign key/);
  w.reign.scopes = ['read', 'write'];
  const wide = await admin('james', { action: 'save_keys', store_id: store, service: 'reign', secrets: { key: 'reign_test_wide' } });
  assert.match(wide.body.error, /wide "write" permission/);
  w.reign.scopes = ['read', 'refunds', 'subscriptions'];
  const good = await admin('james', { action: 'save_keys', store_id: store, service: 'reign', secrets: { key: 'reign_test_supersecret999' } });
  assert.equal(good.status, 200); assert.match(good.body.detail, /SANDBOX/);
  const row = await one(`select secret_enc, meta from store_credentials where store_id = $1 and service = 'reign'`, [store]);
  assert.ok(!row.secret_enc.includes('supersecret999') && row.secret_enc.startsWith('v1.'));
  const st = await admin('james', { action: 'status', store_id: store });
  assert.equal(st.body.has.reign, true);
  assert.ok(!JSON.stringify(st.body).includes('supersecret999') && !JSON.stringify(st.body).includes('secret_enc') && !JSON.stringify(st.body).includes('app-pass'));
});

test('old plain-text keys are moved into the encrypted table and blanked', async () => {
  await db.q(`insert into store_secrets (store_id, anthropic_api_key, shopify_admin_token, atomic_mail_api_key) values ($1, 'sk-ant-old-plain', 'shpat_old_plain', 'atomic-old') on conflict (store_id) do update set anthropic_api_key = excluded.anthropic_api_key, shopify_admin_token = excluded.shopify_admin_token`, [other]);
  await db.q(`update stores set shopify_domain = 'second.myshopify.com' where id = $1`, [other]);
  const st = await admin('james', { action: 'status', store_id: other });
  assert.equal(st.body.has.ai, true); assert.equal(st.body.has.shopify, true);
  const old = await one(`select * from store_secrets where store_id = $1`, [other]);
  assert.equal(old.anthropic_api_key, null); assert.equal(old.shopify_admin_token, null); assert.equal(old.atomic_mail_api_key, null);
  assert.ok(!(await one(`select secret_enc from store_credentials where store_id = $1 and service = 'ai'`, [other])).secret_enc.includes('old-plain'));
});

// ---------- Step 5: Paste mode ----------
test('step 5: a pasted email gives a correct reply with order and membership facts, and sends nothing', async () => {
  w.ai.reply = ({ facts }) => ({ category: 'tracking', reply: `Hi Dana,\n\nYour order ${facts.order.name} is on its way. Track it here: ${facts.order.trackingUrl}\n\nPresela Support` });
  const before = w.mail.sent.length;
  const r = await admin('james', { action: 'paste', store_id: store, text: 'From: Dana Lee <dana@example.com>\nSubject: Where is my order?\nDate: Mon, Dec 28 2026\n\nHi, I ordered on Dec 3 2026 and it has not come. Zip is 33602.\n\nOn Mon, Dec 20, 2026 at 3:14 PM Presela Support <support@presela.com>\nwrote:\n> old' });
  assert.equal(r.status, 200);
  const t = r.body.ticket;
  assert.equal(r.body.customer_email, 'dana@example.com');
  assert.equal(t.order_number, '48213'); assert.equal(t.order_verified, true);
  assert.match(t.ai_draft, /#48213 is on its way.*https:\/\/track\.example\/YT123/s);
  assert.equal(t.facts.membership.memberships[0].status, 'active');
  assert.deepEqual(t.draft_flags, []);
  const m = await one(`select body, body_original from messages where ticket_id = $1`, [t.id]);
  assert.equal(m.body, 'Hi, I ordered on Dec 3 2026 and it has not come. Zip is 33602.');
  assert.match(m.body_original, /From: Dana Lee/);
  assert.equal(w.mail.sent.length, before, 'Paste mode never sends');
  const send = await act('james', { type: 'send_reply', ticket_id: t.id });
  assert.equal(send.status, 400); assert.match(send.body.error, /Copy the reply into your own inbox/);
  const marked = await act('james', { type: 'mark_sent', ticket_id: t.id });
  assert.equal(marked.status, 200);
  assert.equal(w.mail.sent.length, before);
  assert.equal((await one(`select status, resolution from tickets where id = $1`, [t.id])).resolution, 'ai_approved');
});

test('step 5: a paste with no email address asks for it instead of guessing', async () => {
  w.ai.reply = ({ facts }) => ({ category: 'tracking', reply: facts.order ? 'Found it.' : 'Hi,\n\nI could not find an order for this email address. Which email did you use at checkout?\n\nPresela Support' });
  const r = await admin('james', { action: 'paste', store_id: store, text: 'where is my stuff??' });
  assert.equal(r.status, 400); assert.equal(r.body.need_email, true);
  const ok = await admin('james', { action: 'paste', store_id: store, text: 'where is my stuff??', customer_email: 'nobody@example.org' });
  assert.equal(ok.status, 200);
  assert.equal(ok.body.ticket.order_verified, false);
  assert.equal(ok.body.ticket.facts.order, null);
});

// ---------- Playbook ----------
test('bug 22: a new email type is saved in the database, can be tested on an old email, and can be undone', async () => {
  const made = await admin('james', { action: 'save_playbook', store_id: store, item: { name: 'Wholesale question', rule: 'Say we do not offer wholesale.', example: 'Hi {first_name}, thanks for asking!' } });
  assert.equal(made.status, 200); assert.equal(made.body.item.id, 'wholesale_question'); assert.equal(made.body.item.custom, true);
  assert.equal((await one(`select count(*)::int n from playbook where store_id = $1 and id = 'wholesale_question'`, [store])).n, 1);

  await admin('james', { action: 'save_playbook', store_id: store, item: { id: 'tracking', rule: 'NEW RULE: always mention the 3 to 5 day delivery time.' } });
  assert.match((await one(`select rule from playbook where store_id = $1 and id = 'tracking'`, [store])).rule, /NEW RULE/);
  const t = await one(`select id from tickets where store_id = $1 and source = 'paste' limit 1`, [store]);
  const beforeDraft = (await one(`select ai_draft from tickets where id = $1`, [t.id])).ai_draft;
  w.ai.reply = ({ system }) => ({ category: 'tracking', reply: /TEST RULE 42/.test(system) ? 'Draft that follows TEST RULE 42.' : 'Old style draft.' });
  const tested = await admin('james', { action: 'test_rule', store_id: store, ticket_id: t.id, item: { id: 'tracking', rule: 'TEST RULE 42', example: '' } });
  assert.equal(tested.body.draft, 'Draft that follows TEST RULE 42.');
  assert.equal((await one(`select ai_draft from tickets where id = $1`, [t.id])).ai_draft, beforeDraft, 'testing a rule changes nothing');

  const undone = await admin('james', { action: 'undo_playbook', store_id: store, playbook_id: 'tracking' });
  assert.doesNotMatch(undone.body.item.rule, /NEW RULE/);
});

test('auto-send stays locked until 50 approved drafts with 90% unchanged, and some types can never be auto', async () => {
  const early = await admin('james', { action: 'save_playbook', store_id: store, item: { id: 'tracking', mode: 'auto' } });
  assert.equal(early.status, 400); assert.match(early.body.error, /unlocks after 50 approved drafts/);
  for (let i = 0; i < 50; i++) await db.q(`insert into draft_reviews (store_id, category, outcome) values ($1, 'tracking', $2)`, [store, i < 44 ? 'unchanged' : 'edited']);
  assert.match((await admin('james', { action: 'save_playbook', store_id: store, item: { id: 'tracking', mode: 'auto' } })).body.error, /50 reviewed, 44 unchanged/);
  await db.q(`insert into draft_reviews (store_id, category, outcome) select $1, 'tracking', 'unchanged' from generate_series(1, 50)`, [store]);
  assert.equal((await admin('james', { action: 'save_playbook', store_id: store, item: { id: 'tracking', mode: 'auto' } })).status, 200, 'now the owner may turn it on');
  for (const id of ['refund', 'cancel_vip', 'unknown_charge', 'chargeback', 'multi_refund']) {
    await db.q(`insert into draft_reviews (store_id, category, outcome) select $1, $2, 'unchanged' from generate_series(1, 60)`, [store, id]);
    const r = await admin('james', { action: 'save_playbook', store_id: store, item: { id, mode: 'auto' } });
    assert.equal(r.status, 400, id); assert.match(r.body.error, /can never send on its own/);
  }
  await admin('james', { action: 'save_playbook', store_id: store, item: { id: 'tracking', mode: 'draft' } });
});

// ---------- Settings, pause, alerts, data ----------
test('bug 20: the alert setting sends a real phone alert (and the fake phone-number setting is gone)', async () => {
  assert.match((await admin('james', { action: 'save_settings', store_id: store, settings: { alert_topic: 'short' } })).body.error, /at least 12/);
  assert.equal((await admin('james', { action: 'save_settings', store_id: store, settings: { alert_topic: 'presela-alerts-9f3k2m' } })).status, 200);
  const n = w.alerts.length;
  await admin('james', { action: 'test_alert', store_id: store });
  assert.equal(w.alerts.length, n + 1);
  assert.ok(w.requests.some((r) => r === 'POST https://ntfy.sh/presela-alerts-9f3k2m'));
});

test('Pause saves email; Resume drafts everything that waited', async () => {
  await admin('james', { action: 'set_paused', store_id: store, paused: true });
  w.ai.reply = () => ({ category: 'product_q', reply: 'Hi, happy to help.' });
  w.mail.deliver(email({ fromEmail: 'p1@example.com' }), email({ fromEmail: 'p2@example.com' }));
  await handleWorker(w.deps, { headers: { 'x-worker-secret': w.env.WORKER_SECRET }, body: {} });
  assert.equal((await one(`select count(*)::int n from jobs where status = 'waiting'`)).n, 2);
  const r = await admin('james', { action: 'set_paused', store_id: store, paused: false });
  assert.equal(r.body.caught_up.done, 2);
  assert.equal((await one(`select count(*)::int n from jobs where status = 'waiting'`)).n, 0);
});

test('one customer\'s data can be deleted; the action log stays', async () => {
  const c = await one(`select id from customers where store_id = $1 and email = 'dana@example.com'`, [store]);
  await db.q(`insert into action_log (store_id, event, detail) values ($1, 'confirmed', '{"refund_id":"rfd_x"}')`, [store]);
  const r = await admin('james', { action: 'delete_customer', store_id: store, customer_id: c.id });
  assert.equal(r.status, 200);
  assert.equal((await one(`select count(*)::int n from messages m join tickets t on t.id = m.ticket_id where t.customer_id = $1`, [c.id])).n, 0);
  assert.equal((await one(`select count(*)::int n from customers where id = $1`, [c.id])).n, 0);
  assert.ok((await one(`select count(*)::int n from action_log where store_id = $1`, [store])).n >= 1);
});

test('step 10: a second store is set up the same way and the two never mix', async () => {
  const made = await admin('james', { action: 'save_store', store: { name: 'Modolight', support_email: 'help@modolight.example', shopify_domain: 'https://modolight.myshopify.com/admin' } });
  assert.equal(made.status, 200);
  const sid = made.body.store.id;
  assert.equal(made.body.store.shopify_domain, 'modolight.myshopify.com');
  assert.equal((await one(`select count(*)::int n from playbook where store_id = $1`, [sid])).n, 10, 'it gets its own copy of the playbook');
  assert.equal((await admin('va', { action: 'status', store_id: sid })).status, 403, 'the helper invited to Presela cannot see it');
  await connectAll(w, sid, { inbox: null });
  const p = await admin('james', { action: 'paste', store_id: sid, text: 'From: omar@example.com\n\nDo you ship to Canada?' });
  assert.equal(p.status, 200);
  assert.equal((await one(`select store_id from tickets where id = $1`, [p.body.ticket_id])).store_id, sid);
  assert.equal((await one(`select count(*)::int n from customers where store_id = $1 and email = 'omar@example.com'`, [store])).n, 0);
  const james = w.users.get('james')!.userId;
  const seen = await db.asUser(james, (u) => u.q<any>(`select distinct store_id from tickets`));
  assert.ok(seen.length >= 2);
  const va = w.users.get('va')!.userId;
  assert.deepEqual((await db.asUser(va, (u) => u.q<any>(`select distinct store_id from tickets`))).map((r) => r.store_id), [store]);
});
