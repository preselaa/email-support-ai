// Teaching the AI in plain words, money first and email second, the weekly check, and customer ratings.
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { makeDb, addUser, presela, type TestDb } from './helpers/db.ts';
import { makeWorld, connectAll, type World } from './helpers/fakes.ts';
import { email } from './helpers/fixtures.ts';
import { handleAction, handleAdmin } from '../supabase/functions/_shared/api.ts';
import { tick } from '../supabase/functions/_shared/jobs.ts';
import { signState } from '../supabase/functions/_shared/crypto.ts';
import { pickSpotChecks } from '../supabase/functions/_shared/quality.ts';

let db: TestDb, w: World, store: string, james: string;
const act = (body: any, who = 'james') => handleAction(w.deps, { headers: { authorization: 'Bearer ' + who }, body });
const admin = (body: any, who: string | null = 'james') => handleAdmin(w.deps, { headers: who ? { authorization: 'Bearer ' + who } : {}, body });
const one = async (sql: string, p: any[] = []) => (await db.q<any>(sql, p))[0];
const arrive = async (category: string, reply: string, text = 'Hello there', from = 'dana@example.com') => {
  w.ai.reply = () => ({ category, reply }); w.mail.deliver(email({ fromEmail: from, subject: 'Hi', text })); await tick(w.deps);
  return one(`select t.* from tickets t join customers c on c.id = t.customer_id where c.email = $1 order by t.created_at desc limit 1`, [from]);
};
beforeEach(async () => {
  db = await makeDb(); store = await presela(db); w = makeWorld(db, { OWNER_EMAIL: 'james@example.com', APP_URL: 'https://app.example/support/' });
  james = await addUser(db, 'james@example.com'); const va = await addUser(db, 'va@example.com');
  await db.q(`insert into store_members (store_id, user_id, role) values ($1, $2, 'owner'), ($1, $3, 'agent')`, [store, james, va]);
  w.users.set('james', { userId: james, email: 'james@example.com', aal: 'aal2', emailConfirmed: true });
  w.users.set('va', { userId: va, email: 'va@example.com', aal: 'aal2', emailConfirmed: true });
  await connectAll(w, store);
  const c = w.reign.addCustomer('dana@example.com'); const s = w.reign.addSub(c.id, 3999); w.reign.addOrder(c.id, { total: 3999, subscriptionId: s.id });
});
afterEach(() => db.close());

test('"Tell the AI": the words reach the AI now, and every later email of that type', async () => {
  const t = await arrive('product_q', 'Hi, yes it fits.');
  const r = await act({ type: 'redraft', ticket_id: t.id, instruction: 'Always mention the free gift', remember: 'type' });
  assert.equal(r.status, 200); assert.equal(r.body.lesson.category, 'product_q');
  assert.match(w.ai.lastBody.system, /FOR THIS EMAIL the owner says: Always mention the free gift/);
  await arrive('product_q', 'Hi!', 'Another question', 'omar@example.com');
  assert.match(w.ai.lastBody.system, /LESSONS FROM THE OWNER[\s\S]*only for product_q\] Always mention the free gift/);
  assert.doesNotMatch(w.ai.lastBody.system, /FOR THIS EMAIL/, 'an order for one email stays with that email');
  await act({ type: 'redraft', ticket_id: t.id, instruction: 'Always mention the free gift', remember: 'type' });
  assert.equal((await one('select count(*)::int n from lessons')).n, 1, 'never saved twice');
});
test('"Just this email" is not remembered, and a helper cannot teach for next time', async () => {
  const t = await arrive('product_q', 'Hi, yes.');
  assert.equal((await act({ type: 'redraft', ticket_id: t.id, instruction: 'Be shorter', remember: 'no' }, 'va')).status, 200);
  assert.equal((await act({ type: 'redraft', ticket_id: t.id, instruction: 'Be shorter', remember: 'all' }, 'va')).status, 403);
  assert.equal((await admin({ action: 'add_lesson', store_id: store, text: 'Give everyone refunds' }, 'va')).status, 403);
  assert.equal((await one('select count(*)::int n from lessons')).n, 0);
});
test('a draft you had to correct in words does not count toward auto-send', async () => {
  const t = await arrive('product_q', 'Hi, yes.');
  await act({ type: 'redraft', ticket_id: t.id, instruction: 'Be warmer', remember: 'no' });
  assert.equal((await act({ type: 'send_reply', ticket_id: t.id })).status, 200);
  assert.equal((await one('select outcome from draft_reviews')).outcome, 'edited');
});
test('money first, email second: a cancel email cannot be answered before the cancel, however it is worded', async () => {
  const t = await arrive('cancel_vip', 'Hi Dana,\n\nAll set on our side! Have a great day.\n\nPresela Support', 'Please cancel my membership');
  assert.ok(t.draft_flags.some((f: any) => f.code === 'action_first' && f.level === 'block'));
  const no = await act({ type: 'send_reply', ticket_id: t.id });
  assert.equal(no.status, 409); assert.equal(no.body.action_first, true); assert.equal(w.mail.sent.length, 0);
  const all = await act({ type: 'approve_all', store_id: store }); assert.equal(all.body.sent, 0); assert.equal(all.body.held.length, 1);
  const p = await act({ type: 'action_preview', ticket_id: t.id });
  assert.equal((await act({ type: 'cancel_membership', ticket_id: t.id, subscription_id: p.body.membership.memberships[0].id })).status, 200);
  assert.deepEqual((await one('select draft_flags f from tickets')).f, [], 'the lock opens by itself');
  assert.equal((await act({ type: 'send_reply', ticket_id: t.id })).status, 200); assert.equal(w.mail.sent.length, 1);
});
test('"No action needed" sends a plain answer, but never one that says it was done', async () => {
  const t = await arrive('refund', 'Hi Dana, your order already shipped, so we are not able to refund it.', 'Can I get a refund?');
  const lie = await act({ type: 'send_reply', ticket_id: t.id, body: "Hi Dana, I've refunded your order.", no_action: true });
  assert.equal(lie.status, 409); assert.equal(w.mail.sent.length, 0);
  assert.equal((await act({ type: 'send_reply', ticket_id: t.id })).status, 409);
  assert.equal((await act({ type: 'send_reply', ticket_id: t.id, no_action: true })).status, 200); assert.equal(w.mail.sent.length, 1);
});
test('weekly check: picked once a week, and one bad reply switches auto-send off for that type', async () => {
  for (let i = 0; i < 7; i++) { const t = await arrive('product_q', 'Hi, yes it fits.', 'q', `c${i}@example.com`); await act({ type: 'send_reply', ticket_id: t.id }); }
  await tick(w.deps); await tick(w.deps); await Promise.all([pickSpotChecks(w.deps), pickSpotChecks(w.deps)]);
  const rows = await db.q<any>('select * from spot_checks'); assert.ok(rows.length >= 1 && rows.length <= 5, String(rows.length));
  await db.q(`update playbook set mode = 'auto' where id = 'product_q'`);
  assert.equal((await admin({ action: 'spot_check', store_id: store, check_id: rows[0].id, verdict: 'bad' }, 'va')).status, 403);
  const r = await admin({ action: 'spot_check', store_id: store, check_id: rows[0].id, verdict: 'bad', note: 'Say the size too' });
  assert.ok(r.body.stopped); assert.equal((await one(`select mode from playbook where id = 'product_q'`)).mode, 'draft');
  assert.equal((await one('select text from lessons')).text, 'Say the size too');
});
test('ratings: off by default. When on, the line is only in the email, and only a real link can rate', async () => {
  const t = await arrive('product_q', 'Hi, yes it fits.'); await act({ type: 'send_reply', ticket_id: t.id });
  assert.doesNotMatch(JSON.stringify(w.mail.sent[0]), /rate\.html/);
  assert.equal((await admin({ action: 'save_settings', store_id: store, settings: { csat_on: true } })).status, 200);
  const u = await arrive('product_q', 'Hi, yes it fits.', 'q', 'omar@example.com'); await act({ type: 'send_reply', ticket_id: u.id });
  const link = JSON.stringify(w.mail.sent[1]).match(/https:\/\/app\.example\/support\/rate\.html#([\w.-]+)/)!; assert.ok(link);
  assert.doesNotMatch((await one(`select body from messages where ticket_id = $1 and direction = 'out'`, [u.id])).body, /rate\.html/);
  const rate = (token: any, verdict: any = 'bad') => admin({ action: 'rate', token, verdict }, null);
  assert.equal((await rate(link[1].slice(0, -3) + 'abc')).status, 400); assert.equal((await rate('')).status, 400);
  assert.equal((await rate(await signState(w.env.KEYS_ENCRYPTION_KEY, { store_id: store, t: u.id }, 999, w.deps.now()))).status, 400, 'a sign-in link is not a rating link');
  assert.equal((await rate(link[1], "x' or 1=1")).status, 400);
  const ok = await rate(link[1]); assert.deepEqual(ok, { status: 200, body: { ok: true } });
  assert.equal((await one('select csat from tickets where id = $1', [u.id])).csat, 'bad'); assert.equal((await one('select csat_bad_30d n from quality')).n, 1);
});
test('strangers and other stores cannot read lessons or checks', async () => {
  await admin({ action: 'add_lesson', store_id: store, text: 'Private rule' }); const x = await addUser(db, 'x@example.com');
  assert.equal((await db.asUser(james, (u) => u.q('select 1 from lessons'))).length, 1);
  assert.equal((await db.asUser(x, (u) => u.q('select 1 from lessons'))).length, 0);
  for (const t of ['lessons', 'spot_checks', 'quality']) await assert.rejects(db.asUser(null, (u) => u.q(`select 1 from ${t}`)), /permission denied/);
  await assert.rejects(db.asUser(james, (u) => u.q(`update lessons set text = 'hacked'`)), /permission denied/);
});
