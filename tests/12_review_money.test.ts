// Safety review, part 3: refunds, cancels, to-dos and what counts as proof. Each test here failed before its fix.
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { makeDb, addUser, presela, type TestDb } from './helpers/db.ts';
import { makeWorld, connectAll, type World } from './helpers/fakes.ts';
import { email } from './helpers/fixtures.ts';
import { tick, cleanup } from '../supabase/functions/_shared/jobs.ts';
import { sendReply } from '../supabase/functions/_shared/send.ts';
import { handleAction, handleAdmin } from '../supabase/functions/_shared/api.ts';
import { actionPreview, runRefund, runCancel, checkAction, retryAction, addTodo, tickOff, dismissAction, changeAddress } from '../supabase/functions/_shared/actions.ts';

let db: TestDb, w: World, store: string, ticket: string, cus: any, sub: any, rebill: any;
const one = async <T = any>(sql: string, p: unknown[] = []) => (await db.q<T>(sql, p))[0];
const act = (body: any) => handleAction(w.deps, { headers: { authorization: 'Bearer james' }, body });
const admin = (body: any) => handleAdmin(w.deps, { headers: { authorization: 'Bearer james' }, body });
const refund = (cents: number, extra: any = {}) => runRefund(w.deps, { ticketId: ticket, reignOrderId: rebill.id, amountCents: cents, userId: null, ...extra });
const say = (text: string, id = ticket) => sendReply(w.deps, { ticketId: id, text, sentBy: 'human', userId: null });

before(async () => { db = await makeDb(); store = await presela(db); });
after(() => db.close());
beforeEach(async () => {
  for (const t of ['tickets', 'customers', 'mail_connections', 'events', 'actions']) await db.q(`delete from ${t}`);
  w = makeWorld(db, { OWNER_EMAIL: 'james@example.com' }); await connectAll(w, store);
  const u = await one(`select id from auth.users where email = 'james@example.com'`);
  w.users.set('james', { userId: u?.id ?? (await addUser(db, 'james@example.com')), email: 'james@example.com', aal: 'aal2', emailConfirmed: true }); await admin({ action: 'whoami' });
  w.shopify.add({ name: '#48213', email: 'dana@example.com', id: '48213' });
  cus = w.reign.addCustomer('dana@example.com'); sub = w.reign.addSub(cus.id, 3999);
  rebill = w.reign.addOrder(cus.id, { total: 3999, subscriptionId: sub.id });
  w.mail.deliver(email({ messageId: '<m1@x>', subject: 'Refund', text: 'I want my charge back.' })); await tick(w.deps);
  ticket = (await one('select id from tickets')).id;
});
/** makes an action look N days old */
const age = (days: number) => db.q(`update actions set confirmed_at = now() - ($1 || ' days')::interval`, [String(days)]);
const freshThread = async () => { w.mail.deliver(email({ messageId: `<n${Math.random()}@x>`, subject: 'Another charge', text: 'Please refund the new charge too.' })); await tick(w.deps); return (await one('select id from tickets where id <> $1', [ticket])).id as string; };

test('a refund from months ago does not let a new "I\'ve refunded you" through', async () => {
  await refund(3999); await age(90);
  await db.q(`update tickets set created_at = now() - interval '91 days'`); await db.q(`update messages set created_at = now() - interval '91 days'`);
  const later = await freshThread(); assert.notEqual(later, ticket);
  await assert.rejects(say("I've refunded your charge.", later), /nothing shows it was done/);
  await assert.rejects(say("I've refunded your charge."), /nothing shows it was done/, 'not in the old thread either, if the customer writes back there');
  assert.equal(w.mail.sent.length, 0);
});
test('...but the true sentence with the real date is allowed', async () => {
  await refund(3999); await db.q(`update actions set confirmed_at = '2026-10-03T18:00:00Z'`);
  const later = await freshThread();
  await assert.rejects(say('Your refund was issued on October 4.', later), /nothing shows/);
  await say('Your refund of $39.99 was issued on October 3.', later);
  assert.equal(w.mail.sent.length, 1);
});
test('the normal way still works: do it, then send. Also when the button was pressed in the customer\'s other open thread', async () => {
  const second = await freshThread();
  await refund(3999);
  await say("I've refunded $39.99 to your card.", second); await say("I've refunded $39.99 to your card.");
  assert.equal(w.mail.sent.length, 2);
});
test('a small refund does not prove a bigger one', async () => {
  await refund(1000);
  await assert.rejects(say("I've refunded $39.99 to your card."), /really went through was \$10\.00/);
  await say("I've refunded $10.00 to your card.");
});
test('practice refunds made with a sandbox key prove nothing once a live key is in use, and are not counted in the numbers', async () => {
  await refund(3999);
  assert.equal((await one('select refunds_30d from support_stats where store_id = $1', [store])).refunds_30d, 0, 'no real money moved');
  await db.q(`update store_credentials set meta = '{"mode":"live"}' where service = 'reign'`);
  await assert.rejects(say("I've refunded $39.99 to your card."), /nothing shows/);
  await db.q(`update store_credentials set meta = '{}' where service = 'reign'`);
});
test('cancelling a membership does not prove the order was cancelled; the order to-do does', async () => {
  await runCancel(w.deps, { ticketId: ticket, subscriptionId: sub.id, userId: null });
  await assert.rejects(say("I've cancelled your order."), /order was cancelled/);
  const t = await addTodo(w.deps, { ticketId: ticket, type: 'cancel_order', userId: null }); await tickOff(w.deps, t.action.id, null);
  await say("I've cancelled your order.");
});

// ---------- refunds ----------
test('a refund Reign only accepted ("pending") is not shown as done until the money has settled', async () => {
  const real = w.reign.handle.bind(w.reign);
  w.reign.handle = (url: string, init: any) => (/\/refund$/.test(url) ? new Response(JSON.stringify({ object: 'refund', id: 'rfd_p', orderId: rebill.id, amount: { amount: 3999, currency: 'USD' }, outcome: 'pending', warnings: [] }), { status: 200 }) : real(url, init));
  const r = await refund(3999);
  assert.equal(r.status, 'unknown'); assert.match(r.message!, /has not settled/);
  await assert.rejects(say("I've refunded $39.99."), /nothing shows/);
  rebill.refundedAmount.amount = 3999;
  assert.equal((await checkAction(w.deps, r.action.id, null)).status, 'done');
});
test('an answer from Reign that does not say what happened is "not sure", not "done"', async () => {
  const real = w.reign.handle.bind(w.reign);
  w.reign.handle = (url: string, init: any) => (/\/refund$/.test(url) ? new Response('{}', { status: 200 }) : real(url, init));
  assert.equal((await refund(3999)).status, 'unknown');
});
test('a same-day refund that Reign records as a void is recognised', async () => {
  const real = w.reign.handle.bind(w.reign);
  w.reign.handle = (url: string, init: any) => { if (/\/refund$/.test(url)) { rebill.voidedAmount = { amount: 3999, currency: 'USD' }; return new Response(JSON.stringify({ code: 'OUTCOME_UNKNOWN' }), { status: 504 }); } return real(url, init); };
  const r = await refund(3999); assert.equal(r.status, 'unknown');
  assert.equal((await checkAction(w.deps, r.action.id, null)).status, 'done');
  const c = (await actionPreview(w.deps, ticket)).membership!.charges[0];
  assert.deepEqual([c.refunded?.amount, c.refundable], [3999, 0], 'shown as given back');
});
test('a second partial refund needs a deliberate yes, and pressing that yes twice still refunds once', async () => {
  const a = await refund(1000); assert.equal(a.status, 'done');
  assert.equal(((await refund(500)) as any).already, true, 'the same button again does nothing by itself');
  const b = await refund(500, { againAfter: a.action.id }); assert.equal(b.status, 'done');
  const c = await refund(500, { againAfter: a.action.id }); assert.equal((c as any).already, true);
  assert.deepEqual(w.reign.refundsMade.map((x) => x.amount), [1000, 500]);
});
test('"Try again" on a refund that failed is refused when another refund of that charge went through since', async () => {
  w.reign.capExceeded = true; const a = await refund(1000); assert.equal(a.status, 'failed'); w.reign.capExceeded = false;
  assert.equal((await refund(1000)).status, 'done');
  const again = await retryAction(w.deps, a.action.id, null);
  assert.equal((again as any).already, true); assert.equal(w.reign.refundsMade.length, 1);
});
test('a "not sure" refund cannot be waved away while it may still land; if Reign shows it, it becomes done', async () => {
  w.reign.unknownNotDone = 1; const a = await refund(1000);
  await assert.rejects(dismissAction(w.deps, a.action.id, null), /too early/i);
  assert.equal(((await refund(1000)) as any).already, true, 'and no second refund can be started');
  rebill.refundedAmount.amount = 1000;
  const d = await dismissAction(w.deps, a.action.id, null); assert.equal(d.status, 'done');
});
test('an action whose server stopped half-way does not hang on "running" for ever', async () => {
  await refund(1000); await db.q(`update actions set status = 'running', confirmed_at = null, updated_at = now() - interval '10 minutes'`);
  rebill.refundedAmount.amount = 0;
  await cleanup(w.deps);
  const a = await one('select id, status from actions'); assert.equal(a.status, 'unknown');
  assert.equal((await one(`select count(*)::int as n from action_log where action_id = $1 and event = 'unknown'`, [a.id])).n, 1);
});
test('the customer is found in Reign even when many addresses contain theirs, and "not found" is only said when that is certain', async () => {
  const j = w.reign.addCustomer('n@example.com'); w.reign.addSub(j.id);
  for (let i = 0; i < 700; i++) w.reign.customers.unshift({ id: 'x' + i, email: `person${i}n@example.com` });
  const real = w.reign.handle.bind(w.reign);
  w.reign.handle = (url: string, init: any) => { const u = new URL(url); if (u.pathname !== '/v1/customers') return real(url, init); const size = Math.min(500, Number(u.searchParams.get('pageSize') ?? 50)), at = Number(u.searchParams.get('pageToken') ?? 0); const all = w.reign.customers.filter((c) => c.email.includes(u.searchParams.get('email')!)); return new Response(JSON.stringify({ data: all.slice(at, at + size), ...(at + size < all.length ? { nextPageToken: String(at + size) } : {}) })); };
  const { Reign } = await import('../supabase/functions/_shared/reign.ts');
  assert.equal((await new Reign('reign_test_x', w.deps.fetch).findCustomer('n@example.com'))?.id, j.id);
});
test('money is only offered back on memberships and charges that can take it', async () => {
  sub.status = 'never_enrolled';
  await assert.rejects(runCancel(w.deps, { ticketId: ticket, subscriptionId: sub.id, userId: null }), /not active/);
});

// ---------- linked orders, addresses ----------
test('an order linked by hand is re-read, so its shipping status is never out of date', async () => {
  w.shopify.add({ name: '#500', email: 'daughter@example.com', id: '500', fulfilled: false });
  assert.equal((await admin({ action: 'link_order', store_id: store, ticket_id: ticket, order_number: '500' })).status, 200);
  w.shopify.orders.find((o) => o.name === '#500').displayFulfillmentStatus = 'FULFILLED';
  w.mail.deliver(email({ messageId: '<m2@x>', inReplyTo: '<m1@x>', references: ['<m1@x>'], text: 'any news?' })); await tick(w.deps);
  assert.equal((await one('select facts from tickets')).facts.order.fulfillment, 'FULFILLED');
});
test('a linked order never reaches somebody else who answers in the same conversation', async () => {
  w.shopify.add({ name: '#500', email: 'daughter@example.com', id: '500' });
  await admin({ action: 'link_order', store_id: store, ticket_id: ticket, order_number: '500' });
  w.mail.deliver(email({ fromEmail: 'mallory@example.com', inReplyTo: '<m1@x>', references: ['<m1@x>'], text: 'and?', date: new Date('2026-12-21T18:00:00Z') })); await tick(w.deps);
  assert.doesNotMatch(String(w.ai.lastBody.messages[0].content), /#500|daughter/);
});
test('linking asks which one when two orders share the digits, and links the exact one when it is written out', async () => {
  w.shopify.add({ name: '#US700', email: 'a@example.com', id: '701' }); w.shopify.add({ name: '#EU700', email: 'b@example.com', id: '702' });
  const r = await admin({ action: 'link_order', store_id: store, ticket_id: ticket, order_number: '700' });
  assert.equal(r.status, 400); assert.match(r.body.error, /#US700.*#EU700|#EU700.*#US700/);
  assert.equal((await admin({ action: 'link_order', store_id: store, ticket_id: ticket, order_number: 'EU700' })).body.order.name, '#EU700');
});
test('changing an address keeps the name, phone and country, and is only "done" when Shopify shows it', async () => {
  const o = w.shopify.orders[0]; o.displayFulfillmentStatus = 'UNFULFILLED'; Object.assign(o.shippingAddress, { countryCodeV2: 'CA', firstName: 'Dana', lastName: 'Lee', phone: '+1 555' });
  const adr = { address1: '9 Pine Rd', city: 'Toronto', provinceCode: 'on', zip: 'M5V 2T6' };
  assert.equal((await changeAddress(w.deps, { ticketId: ticket, address: adr, userId: null })).status, 'done');
  const sent = w.shopify.addressUpdates[0].shippingAddress;
  assert.deepEqual([sent.countryCode, sent.firstName, sent.lastName, sent.phone], ['CA', 'Dana', 'Lee', '+1 555']);
  const real = w.shopify.handle.bind(w.shopify);
  w.shopify.handle = (u: string, i: any) => (String(i.body).includes('orderUpdate') ? new Response(JSON.stringify({ data: { orderUpdate: { order: null, userErrors: [] } } })) : real(u, i));
  assert.equal((await changeAddress(w.deps, { ticketId: ticket, address: adr, userId: null })).status, 'failed');
});
test('the owner is not told "saved" about a Shopify address when the keys did not work', async () => {
  const before = (await one('select shopify_domain from stores where id = $1', [store])).shopify_domain;
  w.shopify.down = 1;
  const r = await admin({ action: 'save_keys', store_id: store, service: 'shopify', secrets: { admin_token: 'shpat_bad', shopify_domain: 'other-shop.myshopify.com' } });
  assert.equal(r.status, 400);
  assert.equal((await one('select shopify_domain from stores where id = $1', [store])).shopify_domain, before);
  assert.equal((await admin({ action: 'save_keys', store_id: store, service: 'shopify', secrets: { admin_token: 'shpat_ok', shopify_domain: 'other-shop.myshopify.com' } })).status, 200);
  assert.equal((await one('select shopify_domain from stores where id = $1', [store])).shopify_domain, 'other-shop.myshopify.com');
  await db.q('update stores set shopify_domain = $2 where id = $1', [store, before]);
});
test('a pasted reply can be checked before it is copied', async () => {
  const r = await act({ type: 'check_reply', ticket_id: ticket, body: "I've refunded you." });
  assert.equal(r.status, 200); assert.equal(r.body.blocked, true); assert.match(r.body.flags[0].text, /nothing shows/);
  assert.equal((await act({ type: 'check_reply', ticket_id: ticket, body: 'Hi Dana, I am looking into it.' })).body.blocked, false);
});
