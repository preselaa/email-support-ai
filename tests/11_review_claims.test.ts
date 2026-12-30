// Safety review, part 2: does the "no false done" check catch the ways people really write it, without crying wolf?
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { findClaims, checkDraft, ACTION_PROVES } from '../supabase/functions/_shared/guard.ts';
import { facts, order } from './helpers/fixtures.ts';
import { SAYS_DONE, SAYS_NOTHING_DONE } from './samples/claims.ts';

test('every common way of saying "it is done" is caught', () => {
  assert.deepEqual(SAYS_DONE.filter(([s, c]) => !(findClaims(s) as string[]).includes(c)).map(([s, c]) => `${c}: ${s} -> ${findClaims(s)}`), []);
});
test('offers, questions, policies and things the customer did are not called "done"', () => {
  assert.deepEqual(SAYS_NOTHING_DONE.filter((s) => findClaims(s).length).map((s) => `${findClaims(s)}: ${s}`), []);
});
test('cancelling a membership does not prove that an order was cancelled', () => {
  const f = (proven: any) => checkDraft({ draft: "I've cancelled your order.", facts: facts(), thread: '', rule: '', proven, allowedHosts: [] }).filter((x) => x.level === 'block');
  assert.equal(f(ACTION_PROVES.cancel_vip).length, 1);
  assert.equal(f((ACTION_PROVES as any).cancel_order).length, 0);
});
test('a refund of $10 does not prove "I\'ve refunded $39.99"', () => {
  const f = (draft: string, refundCents: number[]) => checkDraft({ draft, facts: facts(), thread: '$39.99 $10', rule: '', proven: ['refund'], refundCents, allowedHosts: [] } as any).filter((x) => x.level === 'block').map((x) => x.code);
  assert.deepEqual(f("I've refunded $39.99 to your card.", [1000]), ['claim_refund_amount']);
  assert.deepEqual(f("I've refunded $39.99 to your card.", [3999]), []);
  assert.deepEqual(f("I've refunded $49.99 to your card.", [3999, 1000]), [], 'two refunds together');
  assert.deepEqual(f("I've refunded $10.00 of your $39.99 charge.", [1000]), []);
  assert.deepEqual(f("I've refunded your last charge.", [1000]), []);
});
test('"it is on its way" is flagged when the order has not shipped', () => {
  const f = (fulfillment: string) => checkDraft({ draft: 'Great news, your order #48213 has shipped and is on its way!', facts: facts({ order: order({ fulfillment }) }), thread: '', rule: '', proven: [], allowedHosts: [] }).map((x) => x.code);
  assert.deepEqual(f('UNFULFILLED'), ['shipping']); assert.deepEqual(f('FULFILLED'), []);
});
test('offering money back is flagged when that email type\'s rule says nothing about refunds', () => {
  const f = (rule: string) => checkDraft({ draft: "I'll refund you right away.", facts: facts(), thread: '', rule, proven: [], allowedHosts: [] }).map((x) => x.code);
  assert.deepEqual(f('Give the tracking link.'), ['promise']); assert.deepEqual(f('30-day refund.'), []);
});
