// Step 8: Reign refunds and cancels, on the (fake) sandbox. Bugs 1, 3, 16, 19.
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { makeDb, presela, type TestDb } from './helpers/db.ts';
import { makeWorld, connectAll, type World } from './helpers/fakes.ts';
import { email } from './helpers/fixtures.ts';
import { tick } from '../supabase/functions/_shared/jobs.ts';
import { sendReply } from '../supabase/functions/_shared/send.ts';
import { actionPreview, runRefund, runCancel, checkAction, retryAction, addTodo, tickOff, changeAddress } from '../supabase/functions/_shared/actions.ts';

let db: TestDb, w: World, store: string, ticket: string, cus: any, sub: any, rebill: any, firstOrder: any;
const one = async <T = any>(sql: string, p: unknown[] = []) => (await db.q<T>(sql, p))[0];

before(async () => { db = await makeDb(); store = await presela(db); });
after(() => db.close());
beforeEach(async () => {
  await db.q('delete from tickets'); await db.q('delete from customers'); await db.q('delete from mail_connections'); await db.q('delete from events');
  w = makeWorld(db); await connectAll(w, store);
  w.shopify.add({ name: '#48213', email: 'dana@example.com', id: '48213' });
  cus = w.reign.addCustomer('dana@example.com'); sub = w.reign.addSub(cus.id, 3999);
  firstOrder = w.reign.addOrder(cus.id, { total: 2495, shopifyOrderNumber: '48213', createdAt: '2026-12-03T15:00:00Z' });
  rebill = w.reign.addOrder(cus.id, { total: 3999, subscriptionId: sub.id, createdAt: '2026-12-13T15:00:00Z', billingCycle: 1 });
  w.ai.reply = () => ({ category: 'multi_refund', reply: "Hi Dana,\n\nYour membership is now cancelled, so there will be no further charges. As a gesture of goodwill I'm refunding your most recent payment of $39.99.\n\nPresela Support" });
  w.mail.deliver(email({ fromEmail: 'dana@example.com', subject: 'Refund my charges', text: 'I want my membership charges back and cancel it.' }));
  await tick(w.deps);
  ticket = (await one(`select id from tickets`)).id;
});

test('bug 1 (the old way, shown on the fake store): Shopify lists these payments as "manual", so a Shopify refund moves no money', async () => {
  const f = (await one(`select facts from tickets`)).facts;
  assert.deepEqual(f.order.gateways, ['manual']);
  // the new code has no Shopify refund call at all:
  const { Shopify } = await import('../supabase/functions/_shared/shopify.ts');
  assert.equal('refundOrder' in Shopify.prototype, false);
});

test('bug 1: a refund goes through Reign, and "done" only shows after Reign was read back', async () => {
  const p = await actionPreview(w.deps, ticket);
  assert.equal(p.reign.sandbox, true);
  assert.equal(p.membership!.charges.find((c) => c.orderId === rebill.id)!.refundable, 3999, 'the amount is shown before the click');
  const r = await runRefund(w.deps, { ticketId: ticket, reignOrderId: rebill.id, amountCents: 3999, userId: null });
  assert.equal(r.status, 'done');
  assert.deepEqual(w.reign.refundsMade.map((x) => [x.orderId, x.amount]), [[rebill.id, 3999]]);
  assert.match(r.message!, /\$39\.99 refunded through Reign/);
  assert.match(r.message!, /Do NOT refund again/, 'Reign said Shopify was not updated: a reminder, not a second refund');
  const reqs = w.requests.filter((x) => x.includes('reign'));
  assert.ok(reqs.indexOf(`GET https://api.reign-sandbox.com/v1/orders/${rebill.id}`) > reqs.findIndex((x) => x.startsWith('POST')), 'the order was read back after the refund');
  assert.equal(w.requests.some((x) => x.includes('myshopify') && /refund/i.test(x)), false, 'Shopify was never asked to refund');
  const log = (await db.q(`select event from action_log order by created_at, id`)).map((x) => x.event);
  assert.deepEqual(log, ['requested', 'reign_answered', 'confirmed']);
});

test('step 8: refund clicked twice (even at the same moment) runs once', async () => {
  const [a, b] = await Promise.all([
    runRefund(w.deps, { ticketId: ticket, reignOrderId: rebill.id, amountCents: 3999, userId: null }),
    runRefund(w.deps, { ticketId: ticket, reignOrderId: rebill.id, amountCents: 3999, userId: null }),
  ]);
  assert.equal(w.reign.refundsMade.length, 1);
  assert.ok([a, b].some((x) => (x as any).already));
  const c = await runRefund(w.deps, { ticketId: ticket, reignOrderId: rebill.id, amountCents: 3999, userId: null });
  assert.equal((c as any).already, true);
  assert.equal(w.reign.refundsMade.length, 1);
});

test('bug 16: a new reply from the customer does NOT bring the refund button back', async () => {
  await runRefund(w.deps, { ticketId: ticket, reignOrderId: rebill.id, amountCents: 3999, userId: null });
  const firstMsg = await one(`select message_id_header from messages where direction = 'in'`);
  w.mail.deliver(email({ fromEmail: 'dana@example.com', subject: 'Re: Refund my charges', text: 'Did you do it?', inReplyTo: firstMsg.message_id_header, references: [firstMsg.message_id_header] }));
  await tick(w.deps);
  assert.equal((await db.q(`select 1 from tickets`)).length, 1, 'same thread');
  const again = await runRefund(w.deps, { ticketId: ticket, reignOrderId: rebill.id, amountCents: 3999, userId: null });
  assert.equal((again as any).already, true);
  assert.equal(w.reign.refundsMade.length, 1);
  const p = await actionPreview(w.deps, ticket);
  assert.equal(p.actions.find((a: any) => a.type === 'refund').status, 'done');
});

test('refund limits: never more than what was paid, minus past refunds; never someone else\'s charge', async () => {
  await assert.rejects(runRefund(w.deps, { ticketId: ticket, reignOrderId: rebill.id, amountCents: 4000, userId: null }), /most that can still be refunded on this charge is \$39\.99/);
  rebill.refundedAmount.amount = 1000;
  await assert.rejects(runRefund(w.deps, { ticketId: ticket, reignOrderId: rebill.id, amountCents: 3999, userId: null }), /\$29\.99 \(paid \$39\.99, already refunded \$10\.00\)/);
  await assert.rejects(runRefund(w.deps, { ticketId: ticket, reignOrderId: rebill.id, amountCents: 0, userId: null }), /above \$0/);
  const other = w.reign.addCustomer('omar@example.com'); const theirs = w.reign.addOrder(other.id, { total: 5000 });
  await assert.rejects(runRefund(w.deps, { ticketId: ticket, reignOrderId: theirs.id, amountCents: 100, userId: null }), /does not belong to this customer/);
  assert.equal(w.reign.refundsMade.length, 0);
});

test('OUTCOME_UNKNOWN: never just tried again. Marked "not sure", then Check reads the order', async () => {
  w.reign.unknownButDone = 1;                                 // Reign did refund, but answered "not sure"
  const r = await runRefund(w.deps, { ticketId: ticket, reignOrderId: rebill.id, amountCents: 3999, userId: null });
  assert.equal(r.status, 'unknown');
  assert.match(r.message!, /NOT known/);
  assert.equal(w.reign.posts, 1, 'no automatic second try');
  const blockedSend = sendReply(w.deps, { ticketId: ticket, sentBy: 'human', userId: null });
  await assert.rejects(blockedSend, /nothing shows it was done/, '"not sure" does not count as done for the reply');
  const c = await checkAction(w.deps, r.action.id, null);
  assert.equal(c.status, 'done');
  assert.equal(w.reign.posts, 1);
  assert.equal(w.reign.refundsMade.length, 1);
});

test('OUTCOME_UNKNOWN where nothing happened: Check says so, and "Try again" reuses the same key', async () => {
  w.reign.unknownNotDone = 1;
  const r = await runRefund(w.deps, { ticketId: ticket, reignOrderId: rebill.id, amountCents: 3999, userId: null });
  assert.equal(r.status, 'unknown');
  const c = await checkAction(w.deps, r.action.id, null);
  assert.equal(c.status, 'unknown'); assert.match(c.message!, /does not show this refund yet/);
  const again = await retryAction(w.deps, r.action.id, null);
  assert.equal(again.status, 'done');
  assert.equal(w.reign.refundsMade.length, 1);
  const keys = [...w.reign.seenKeys.keys()];
  assert.equal(keys.length, 1, 'one key for both tries');
  assert.equal(w.reign.refundsMade[0].key, (await one(`select idempotency_key from actions where type = 'refund'`)).idempotency_key);
});

test('"Try again" is refused after 23 hours, when Reign has forgotten the key', async () => {
  w.reign.unknownNotDone = 1;
  const r = await runRefund(w.deps, { ticketId: ticket, reignOrderId: rebill.id, amountCents: 3999, userId: null });
  w.clock.now = new Date(Date.now() + 24 * 3600_000);
  await assert.rejects(retryAction(w.deps, r.action.id, null), /more than 23 hours old/);
  assert.equal(w.reign.refundsMade.length, 0);
});

test('bug 19: cancel names the exact membership and uses reason 999; the customer\'s other membership is untouched', async () => {
  const second = w.reign.addSub(cus.id, 1999);
  const r = await runCancel(w.deps, { ticketId: ticket, subscriptionId: sub.id, userId: null });
  assert.equal(r.status, 'done');
  assert.deepEqual(w.reign.cancelsMade.map((x) => x.subscriptionId), [sub.id]);
  assert.equal(second.status, 'active');
  const sent = [...w.reign.seenKeys.values()][0];
  assert.deepEqual(JSON.parse(sent.body), { reasonCode: 999, subscriptionIds: [sub.id] });
  const twice = await runCancel(w.deps, { ticketId: ticket, subscriptionId: sub.id, userId: null });
  assert.equal((twice as any).already, true);
  assert.equal(w.reign.cancelsMade.length, 1);
  await assert.rejects(runCancel(w.deps, { ticketId: ticket, subscriptionId: '', userId: null }), /Pick which membership/);
});

test('the reply saying "cancelled and refunded" can only go out after BOTH really happened', async () => {
  await assert.rejects(sendReply(w.deps, { ticketId: ticket, sentBy: 'human', userId: null }), /nothing shows it was done/);
  await runCancel(w.deps, { ticketId: ticket, subscriptionId: sub.id, userId: null });
  await assert.rejects(sendReply(w.deps, { ticketId: ticket, sentBy: 'human', userId: null }), /says a refund was made/);
  await runRefund(w.deps, { ticketId: ticket, reignOrderId: rebill.id, amountCents: 3999, userId: null });
  await sendReply(w.deps, { ticketId: ticket, sentBy: 'human', userId: null });
  assert.equal(w.mail.sent.length, 1);
});

test('bug 3: a manual job stays "To do" until it is ticked off', async () => {
  const todo = await addTodo(w.deps, { ticketId: ticket, type: 'replacement', userId: null });
  assert.equal(todo.status, 'todo');
  assert.equal((await one(`select status, confirmed_at from actions where type = 'replacement'`)).status, 'todo');
  w.ai.reply = () => ({ category: 'damaged', reply: 'Hi Dana,\n\nWe have sent a free replacement.\n\nPresela Support' });
  await db.q(`update tickets set category = 'damaged', ai_draft = 'Hi Dana, we have sent a replacement.'`);
  await assert.rejects(sendReply(w.deps, { ticketId: ticket, sentBy: 'human', userId: null }), /replacement was sent, but nothing shows/);
  const again = await addTodo(w.deps, { ticketId: ticket, type: 'replacement', userId: null });
  assert.equal(again.already, true, 'no duplicate to-do');
  const done = await tickOff(w.deps, todo.action.id, null);
  assert.equal(done.status, 'done_manual');
  await sendReply(w.deps, { ticketId: ticket, sentBy: 'human', userId: null });
  assert.equal(w.mail.sent.length, 1);
});

test('Reign problems are explained in plain words and nothing is marked done', async () => {
  w.reign.capExceeded = true;
  const r = await runRefund(w.deps, { ticketId: ticket, reignOrderId: rebill.id, amountCents: 3999, userId: null });
  assert.equal(r.status, 'failed'); assert.match(r.message!, /daily refund limit/);
  w.reign.capExceeded = false; w.reign.scopes = ['read'];
  await db.q(`delete from actions`);
  const s = await runRefund(w.deps, { ticketId: ticket, reignOrderId: rebill.id, amountCents: 3999, userId: null });
  assert.equal(s.status, 'failed'); assert.match(s.message!, /missing a permission/);
  assert.equal(w.reign.refundsMade.length, 0);
});

test('address change: only before the order ships', async () => {
  const adr = { address1: '9 Pine Rd', city: 'Tampa', provinceCode: 'fl', zip: '33603' };
  await assert.rejects(changeAddress(w.deps, { ticketId: ticket, address: adr, userId: null }), /already shipped/);
  w.shopify.orders[0].displayFulfillmentStatus = 'UNFULFILLED';
  const r = await changeAddress(w.deps, { ticketId: ticket, address: adr, userId: null });
  assert.equal(r.status, 'done');
  assert.equal(w.shopify.addressUpdates[0].shippingAddress.provinceCode, 'FL');
});
