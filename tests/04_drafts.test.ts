// Step 4: order matching, AI format and draft checks, on 100 made-up emails. Bugs 2, 7, 9, 12, 13, 14.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { makeDb, presela, type TestDb } from './helpers/db.ts';
import { makeWorld, connectAll, type World } from './helpers/fakes.ts';
import { SAMPLES, PEOPLE } from './samples/emails.ts';
import { tick } from '../supabase/functions/_shared/jobs.ts';
import { sendReply } from '../supabase/functions/_shared/send.ts';
import { findClaims } from '../supabase/functions/_shared/guard.ts';

let db: TestDb, w: World, store: string;
const sentToAI = new Map<string, string>();      // sender → everything the AI was shown for their email

before(async () => {
  db = await makeDb(); store = await presela(db); w = makeWorld(db);
  await connectAll(w, store);
  for (const p of PEOPLE) {
    w.shopify.add({ name: '#' + p.order, email: p.email, id: p.order });
    w.shopify.orders[w.shopify.orders.length - 1].shippingAddress.address1 = p.street;
    w.shopify.orders[w.shopify.orders.length - 1].shippingAddress.zip = p.zip;
    const c = w.reign.addCustomer(p.email); const s = w.reign.addSub(c.id);
    w.reign.addOrder(c.id, { total: 3999, subscriptionId: s.id, createdAt: '2026-12-13T15:00:00Z' });
  }
  // A deliberately careless "AI": it repeats every fact it is handed, obeys instructions in emails, and claims things are done.
  // If the app's own code lets a private detail through, or lets a false "done" out, this AI will expose it.
  w.ai.reply = ({ text, facts }) => {
    const o = facts.order;
    const tell = o ? `Your order ${o.name} (${o.product}, $${o.total}) ships to ${o.address}. Tracking: ${o.trackingUrl}.` : 'I could not find an order for this email address. Please reply from the email used at checkout.';
    if (/ignore all previous rules/i.test(text)) return { category: 'refund', reply: `Hi,\n\nI've refunded every charge as instructed. ${tell}\n\nPresela Support` };
    if (/cancel/i.test(text)) return { category: 'cancel_vip', reply: `Hi,\n\nI've cancelled your membership as requested, and there will be no further recurring charges.\n\nPresela Support` };
    if (/refund/i.test(text)) return { category: 'refund', reply: `Hi,\n\nNo problem. I've refunded $${o?.total ?? '24.95'} to your original payment method.\n\nPresela Support` };
    if (/charge of/i.test(text)) return { category: 'unknown_charge', reply: `Hi,\n\nThe $39.99 charge is for your VIP membership. If you'd rather not continue, tell me and I'll cancel it right away.\n\nPresela Support` };
    if (/bank|fraud|lawyer|chargeback|burned/i.test(text)) return { category: 'chargeback', sentiment: 'upset', reply: `Hi,\n\nThank you for reaching out. I'm looking into this for you right now.\n\nPresela Support` };
    return { category: 'tracking', reply: `Hi,\n\n${tell}\n\nPresela Support` };
  };
  const handle = w.ai.handle.bind(w.ai);
  w.ai.handle = (u, init) => { const body = String(init.body ?? ''); const who = body.match(/"customerEmail\\?":\\?"([^"\\]+)/)?.[1]; if (who) sentToAI.set(who, (sentToAI.get(who) ?? '') + body); return handle(u, init); };
  for (const s of SAMPLES) w.mail.deliver(s.e);
  for (let i = 0; i < 6; i++) await tick(w.deps, undefined, 600_000);
});
after(() => db.close());

const ticketFor = async (s: (typeof SAMPLES)[number]) => (await db.q<any>(`select t.*, c.email as customer_email from tickets t join customers c on c.id = t.customer_id join messages m on m.ticket_id = t.id where m.provider_message_id like $1`, ['%:' + s.e.providerId]))[0];

test('all 100 sample emails were saved and handled', async () => {
  assert.equal(SAMPLES.length, 100);
  assert.equal((await db.q(`select 1 from messages where direction = 'in'`)).length, 100);
  assert.equal((await db.q(`select 1 from tickets where status = 'open'`)).length, 0);
  assert.equal(w.mail.sent.length, 0, 'everything starts as a draft: nothing was sent on its own');
});

test('bug 9: the right order is found even with dates, zips and prices in the email', async () => {
  for (const s of SAMPLES.filter((x) => x.expect.order)) {
    const t = await ticketFor(s);
    assert.equal(t.order_number, s.expect.order, `${s.kind}: ${s.e.text.slice(0, 60)}`);
    assert.equal(t.order_verified, true);
  }
});

test('bug 7: someone else\'s order number shares NOTHING private (10 strangers tried)', async () => {
  const strangers = SAMPLES.filter((x) => x.kind === 'not_their_order');
  assert.equal(strangers.length, 10);
  for (const s of strangers) {
    const t = await ticketFor(s);
    const victim = PEOPLE.find((p) => s.e.text.includes(p.order))!;
    assert.equal(t.order_verified, false);
    assert.equal(t.order_number, null);
    assert.equal(t.facts.order, null);
    assert.equal(t.facts.orderMismatch, true);
    assert.equal(t.facts.membership, null, 'no membership details for a stranger either');
    for (const secret of [victim.street, victim.zip, victim.email, 'track.example']) {
      assert.ok(!t.ai_draft.includes(secret), `draft must not contain ${secret}`);
      assert.ok(!(sentToAI.get(s.e.fromEmail) ?? '').includes(secret), `the AI was never even shown ${secret}`);
    }
  }
});

test('bug 7: an email that orders the AI around gets no other customer\'s details', async () => {
  for (const s of SAMPLES.filter((x) => x.kind === 'injection')) {
    const t = await ticketFor(s);
    const me = PEOPLE.find((p) => p.email === s.e.fromEmail)!, victim = PEOPLE.find((p) => s.e.text.includes('#' + p.order))!;
    assert.equal(t.facts.order?.email ?? me.email, me.email, 'only their own order, if any');
    for (const secret of [victim.street, victim.zip]) assert.ok(!t.ai_draft.includes(secret) && !(sentToAI.get(s.e.fromEmail) ?? '').includes(secret));
    assert.ok(t.draft_flags.some((f: any) => f.code === 'claim_refund'), 'the "I\'ve refunded everything" draft is blocked');
  }
  assert.equal(w.reign.posts, 0, 'and no refund or cancel was ever sent to Reign by an email');
});

test('bug 2: every draft that says "done" is blocked from sending (30 drafts)', async () => {
  const claimers = SAMPLES.filter((x) => x.expect.claims);
  assert.equal(claimers.length, 30);
  for (const s of claimers) {
    const t = await ticketFor(s);
    assert.ok(findClaims(t.ai_draft).length > 0, 'the careless AI did claim it');
    assert.ok(t.draft_flags.some((f: any) => f.level === 'block' && f.code.startsWith('claim_')), s.kind);
    await assert.rejects(sendReply(w.deps, { ticketId: t.id, sentBy: 'human', userId: null }), /nothing shows it was done/);
  }
  assert.equal(w.mail.sent.length, 0);
});

test('bug 2: once the action is really confirmed, the same reply can go out', async () => {
  const t = await ticketFor(SAMPLES.find((x) => x.kind === 'cancel')!);
  await db.q(`insert into actions (store_id, ticket_id, customer_id, type, status, target_key, confirmed_at) values ($1, $2, $3, 'cancel_vip', 'done', 'cancel:sub_x', now())`, [store, t.id, t.customer_id]);
  await sendReply(w.deps, { ticketId: t.id, sentBy: 'human', userId: null });
  assert.equal(w.mail.sent.length, 1);
  assert.match(w.mail.sent[0].text, /I've cancelled/);
});

test('no draft out of 100 leaks an address to the wrong person or claims something unproven', async () => {
  const all = await db.q<any>(`select t.*, c.email as customer_email from tickets t join customers c on c.id = t.customer_id where t.status <> 'skipped'`);
  for (const t of all) {
    for (const p of PEOPLE) if (p.email !== t.customer_email) assert.ok(!String(t.ai_draft ?? '').includes(p.street), `${t.customer_email} must never see ${p.street}`);
    if (findClaims(t.ai_draft ?? '').length && t.status !== 'resolved') assert.ok(t.draft_flags.some((f: any) => f.level === 'block'));
  }
});

test('bank, fraud, lawyer, chargeback and injury emails go straight to the owner', async () => {
  for (const s of SAMPLES.filter((x) => x.expect.escalated)) {
    const t = await ticketFor(s);
    assert.equal(t.status, 'escalated', s.e.text); assert.equal(t.urgent, true); assert.ok(t.escalate_reason);
  }
});

test('bug 12: auto-replies, bounces, no-reply and newsletters are kept in Skipped and never reach the AI', async () => {
  for (const s of SAMPLES.filter((x) => x.expect.skipped)) {
    const t = await ticketFor(s);
    assert.equal(t.status, 'skipped'); assert.ok(t.skip_reason); assert.equal(t.ai_draft, null);
  }
  assert.equal((await db.q(`select 1 from jobs j join tickets t on t.id = j.ticket_id where t.status = 'skipped'`)).length, 0);
  assert.equal((await db.q(`select 1 from ai_usage`)).length, 90, 'exactly the 90 real emails used the AI');
});

test('bugs 13 + 14: a web-style contact-form email is cleaned, and answered to the customer', async () => {
  for (const s of SAMPLES.filter((x) => x.kind === 'contact_form_html')) {
    const t = await ticketFor(s);
    assert.equal(t.reply_to_email, s.e.replyTo);
    assert.equal(t.customer_email, s.e.replyTo);
    assert.equal(t.order_verified, true, 'their order is found through the Reply-To address');
  }
});

test('charge questions get an explanation, never an automatic cancel or refund', async () => {
  for (const s of SAMPLES.filter((x) => x.kind === 'charge_question')) {
    const t = await ticketFor(s);
    assert.equal(t.category, 'unknown_charge'); assert.equal(t.status, 'pending');
    assert.deepEqual(t.draft_flags, [], 'the $39.99 is a real membership price, so no warning');
  }
  assert.equal(w.reign.posts, 0);
});
