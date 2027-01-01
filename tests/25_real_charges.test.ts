// Reign lists planned and failed charges next to paid ones. Only paid ones may be called a charge or be refunded.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Reign } from '../supabase/functions/_shared/reign.ts';
import { checkDraft } from '../supabase/functions/_shared/guard.ts';

const r = new Reign('reign_test_x', fetch);
const order = (o: object) => r.mapCharge({ id: 'ord_1', total: { amount: 3999, currency: 'USD' }, refundedAmount: null, voidedAmount: null, canceledAmount: null, subscriptionId: 'sub_1', shopifyOrderNumber: null, chargedBack: false, ...o });
const soon = new Date(Date.now() + 7 * 864e5).toISOString(), past = new Date(Date.now() - 7 * 864e5).toISOString();

test('paid, planned and unproven charges are told apart, and only paid ones can be refunded', () => {
  assert.deepEqual([order({ createdAt: past, shopifyOrderNumber: '#1324' })].map((c) => [c.state, c.refundable])[0], ['paid', 3999]);
  assert.deepEqual([order({ createdAt: soon })].map((c) => [c.state, c.refundable])[0], ['scheduled', 0]);
  assert.deepEqual([order({ createdAt: past })].map((c) => [c.state, c.refundable])[0], ['not_confirmed', 0]);
  assert.equal(order({ createdAt: past, refundedAmount: { amount: 3999, currency: 'USD' } }).state, 'paid');
});

test('a draft about a charge that never went through gets a warning', () => {
  const facts = (c: any) => ({ customerEmail: 'a@b.c', order: null, orderVerified: false, orderMismatch: false, pastActions: [], membership: { customerId: 'c', subscriptionStatus: null, memberships: [], disputes: [], charges: [c] } });
  const run = (c: any) => checkDraft({ draft: 'Hi, the $39.99 was for the VIP membership.', facts: facts(c), thread: '$39.99', rule: '', proven: [], refundCents: 0, allowedHosts: [] } as any).some((f) => f.code === 'not_paid');
  assert.equal(run(order({ createdAt: past })), true);
  assert.equal(run(order({ createdAt: past, shopifyOrderNumber: '#1324' })), false);
});
