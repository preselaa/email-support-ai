import { test } from 'node:test';
import assert from 'node:assert/strict';
import { findOrderNumbers } from '../supabase/functions/_shared/orders.ts';
import { stripQuoted, htmlToText, cleanBody, cleanLine } from '../supabase/functions/_shared/text.ts';
import { skipReason, customerAddress } from '../supabase/functions/_shared/skip.ts';
import { findClaims, checkDraft, escalateReason, blocked } from '../supabase/functions/_shared/guard.ts';
import { oldOrderGuess, oldStripQuoted, oldFeedItem, oldAutoRate } from './helpers/legacy.ts';
import { email, facts } from './helpers/fixtures.ts';

// ---------- Bug 9: order numbers ----------
test('bug 9 (old code): a date became the order, and a zip beat the real number', () => {
  assert.equal(oldOrderGuess('Where is my order', 'I ordered on Dec 20 2026 and nothing came'), '2026');
  assert.equal(oldOrderGuess('Help', 'I live in Tampa FL 33602. My order is #48213'), '33602');
});
test('bug 9: dates, zips, money, phones and times are not order numbers', () => {
  assert.deepEqual(findOrderNumbers('I ordered on Dec 20 2026 and nothing came'), { strong: [], weak: [] });
  assert.deepEqual(findOrderNumbers('Charged $2999 on 12/20/2026 at 10:45 am, call me 813-555-0142'), { strong: [], weak: [] });
  assert.deepEqual(findOrderNumbers('Ship to 1234 Main St Apt #5678, Tampa FL 33602'), { strong: [], weak: [] });
  assert.deepEqual(findOrderNumbers('my card ending in 4417 was charged 39.99'), { strong: [], weak: [] });
});
test('bug 9: "#1234" and "order 1234" win over everything else', () => {
  assert.deepEqual(findOrderNumbers('I live in Tampa FL 33602. My order is #48213').strong, ['48213']);
  assert.deepEqual(findOrderNumbers('Order number: 10482 placed December 3, 2026').strong, ['10482']);
  assert.deepEqual(findOrderNumbers('order # 2026 please').strong, ['2026']);          // a real order can look like a year when written clearly
  assert.deepEqual(findOrderNumbers('Re: Order #PR10021 confirmed').strong, ['10021']);
});
test('bug 9: a bare number is only a weak guess, and never a year', () => {
  const g = findOrderNumbers('hi its 48213 where is it, ordered in 2026');
  assert.deepEqual(g, { strong: [], weak: ['48213'] });
});

// ---------- Bug 14: web-style emails and wrapped history ----------
test('bug 14 (old code): wrapped "On ... wrote:" history was kept', () => {
  const wrapped = 'Please cancel.\n\nOn Mon, Dec 20, 2026 at 3:14 PM Presela Support <support@presela.com>\nwrote:\n\n> Hi Dana,\n> Your order shipped.\n';
  assert.match(oldStripQuoted(wrapped), /On Mon, Dec 20/);
  assert.equal(stripQuoted(wrapped), 'Please cancel.');
});
test('bug 14: Outlook and forwarded history are removed', () => {
  assert.equal(stripQuoted('Still waiting.\n\nFrom: Presela Support <support@presela.com>\nSent: Monday, December 20, 2026 3:14 PM\nTo: Dana\nSubject: RE: order\n\nold text'), 'Still waiting.');
  assert.equal(stripQuoted('Yes do it\n\n-----Original Message-----\nFrom: x\nold'), 'Yes do it');
});
test('bug 14: web-style email becomes clean text and the original is kept', () => {
  const html = '<html><head><style>p{color:red}</style></head><body><div><p>Hi,&nbsp;my <b>mug</b> arrived broken &amp; chipped.</p><p>See <a href="https://example.com/p?a=1&amp;b=2">photo</a></p><script>alert(1)</script><blockquote>On Dec 1 you wrote: old</blockquote></div></body></html>';
  const out = cleanBody(null, html);
  assert.equal(out.text, 'Hi, my mug arrived broken & chipped.\n\nSee photo (https://example.com/p?a=1&b=2)');
  assert.equal(out.original, html);
  assert.doesNotMatch(out.text, /<|alert|color:red/);
});
test('bug 14: a "text" part that is really web code is cleaned too', () => {
  assert.equal(cleanBody('<div>Where is my order?<br>Thanks</div>', null).text, 'Where is my order?\nThanks');
});
test('htmlToText never returns tags', () => {
  assert.doesNotMatch(htmlToText('<img src=x onerror=alert(1)><p onclick="x()">hi</p><ScRiPt>bad()</sCrIpT>'), /[<>]|bad\(\)/);
});
test('cleanLine strips control characters from names and subjects', () => {
  assert.equal(cleanLine('Dana\u0000\n\r  Lee\u2028'), 'Dana Lee');
});

// ---------- Bug 12 and 13: auto-replies, bounces, no-reply, Reply-To ----------
test('bug 12: auto-replies, bounces, no-reply senders and newsletters are skipped', () => {
  const own = ['support@presela.com'];
  assert.equal(skipReason(email({ subject: 'Automatic reply: Your order', headers: { 'auto-submitted': 'auto-replied' } }), own)?.kind, 'auto_reply');
  assert.equal(skipReason(email({ subject: 'Out of office until Jan 3' }), own)?.kind, 'auto_reply');
  assert.equal(skipReason(email({ fromEmail: 'mailer-daemon@googlemail.com', subject: 'Delivery Status Notification (Failure)' }), own)?.kind, 'bounce');
  assert.equal(skipReason(email({ subject: 'Undeliverable: Re: your order', headers: { 'content-type': 'multipart/report; report-type=delivery-status' } }), own)?.kind, 'bounce');
  assert.equal(skipReason(email({ fromEmail: 'no-reply@shop.app' }), own)?.kind, 'no_reply');
  assert.equal(skipReason(email({ fromEmail: 'deals@brand.com', headers: { 'list-unsubscribe': '<mailto:u@brand.com>' } }), own)?.kind, 'bulk');
  assert.equal(skipReason(email({ fromEmail: 'support@presela.com' }), own)?.kind, 'own');
  assert.equal(skipReason(email({ fromEmail: 'dana@example.com', subject: 'Where is my order?' }), own), null);
});
test('bug 13: a contact form email is answered to the customer (Reply-To), not the form address', () => {
  const own = ['support@presela.com'];
  const form = email({ fromEmail: 'mailer@shopify.com', replyTo: 'dana@example.com', subject: 'New customer message' });
  assert.equal(skipReason(form, own), null);
  assert.equal(customerAddress(form, own), 'dana@example.com');
  const noReplyForm = email({ fromEmail: 'noreply@forms.example', replyTo: 'dana@example.com' });
  assert.equal(skipReason(noReplyForm, own), null);
  assert.equal(customerAddress(email({ fromEmail: 'dana@example.com', replyTo: 'support@presela.com' }), own), 'dana@example.com');
});

// ---------- Bug 2: no false "done" ----------
test('bug 2: finds "done" claims', () => {
  assert.deepEqual(findClaims("I've cancelled your membership as requested, and there will be no further recurring charges."), ['cancel']);
  assert.deepEqual(findClaims('No problem. I\u2019ve refunded $14.95 to your original payment method.'), ['refund']);
  assert.deepEqual(findClaims('Your refund has been processed and your VIP membership is now cancelled.'), ['refund', 'cancel']);
  assert.deepEqual(findClaims('We have sent a free replacement and I updated your shipping address.'), ['replacement', 'address']);
  assert.deepEqual(findClaims("as a gesture of goodwill I'm refunding your most recent payment"), ['refund']);
});
test('bug 2: offers and future wording are not claims', () => {
  assert.deepEqual(findClaims("If you'd rather not continue, just tell me and I'll cancel it right away so there are no further charges."), []);
  assert.deepEqual(findClaims('I can refund the order or send a replacement, whichever you prefer.'), []);
  assert.deepEqual(findClaims('Would you like me to cancel the membership? Once it is cancelled you will not be billed.'), []);
  assert.deepEqual(findClaims('Your order has been shipped and is on its way.'), []);
});
test('bug 2: a "done" claim blocks the draft until the action is confirmed', () => {
  const base = { facts: facts(), thread: 'please cancel my membership', rule: 'They asked to cancel.', allowedHosts: [] };
  const draft = "Hi Dana,\n\nI've cancelled your membership, and there will be no further recurring charges.";
  const before = checkDraft({ ...base, draft, proven: [] });
  assert.equal(blocked(before), true);
  assert.equal(before[0].code, 'claim_cancel');
  assert.equal(blocked(checkDraft({ ...base, draft, proven: ['cancel'] })), false);
});

// ---------- Draft checks: prices, dates, promises, links ----------
test('draft check: an amount that is not in the order is flagged', () => {
  const f = facts();     // order total 24.95, item 14.95
  const base = { facts: f, thread: 'what is this charge', rule: '', proven: [], allowedHosts: [] };
  assert.deepEqual(checkDraft({ ...base, draft: 'Your order total was $24.95.' }), []);
  assert.equal(checkDraft({ ...base, draft: 'I see a charge of $39.99 on your account.' })[0].code, 'amount');
});
test('draft check: a date that is not in the order is flagged', () => {
  const f = facts();     // ordered 2026-12-03
  const base = { facts: f, thread: '', rule: '', proven: [], allowedHosts: [] };
  assert.deepEqual(checkDraft({ ...base, draft: 'You ordered on December 3.' }), []);
  assert.equal(checkDraft({ ...base, draft: 'It will be there by December 24.' }).some((x) => x.code === 'date'), true);
});
test('draft check: promises and unknown links are flagged, known ones pass', () => {
  const f = facts();
  const base = { facts: f, thread: '', proven: [], allowedHosts: ['membership.presela.com'] };
  assert.equal(checkDraft({ ...base, rule: '', draft: 'I guarantee it arrives within 2 days.' }).some((x) => x.code === 'promise'), true);
  assert.deepEqual(checkDraft({ ...base, rule: 'Offer a free replacement or full refund.', draft: 'We can send a free replacement or a full refund, your choice.' }), []);
  assert.equal(checkDraft({ ...base, rule: '', draft: 'Track it at https://evil.example/track' })[0].code, 'link');
  assert.deepEqual(checkDraft({ ...base, rule: '', draft: `Track it here: ${f.order!.trackingUrl} or manage at https://membership.presela.com/cancel` }), []);
});
test('draft check: no order number unless the order is verified; no leftover blanks', () => {
  const f = facts({ order: null, orderVerified: false });
  const base = { facts: f, thread: 'where is my stuff', rule: '', proven: [], allowedHosts: [] };
  assert.equal(checkDraft({ ...base, draft: 'Your order #48213 ships to 12 Oak St.' })[0].code, 'order_unverified');
  assert.equal(checkDraft({ ...base, draft: 'Hi {first_name}, thanks!' })[0].code, 'placeholder');
});

// ---------- Straight to the owner ----------
test('bank, chargeback, fraud, lawyer, injury, threats, anger and a third email all go to the owner', () => {
  assert.match(escalateReason('I am calling my bank about this', 1)!, /bank/);
  assert.match(escalateReason('I will file a chargeback', 1)!, /chargeback/);
  assert.match(escalateReason('this is a scam', 1)!, /fraud/);
  assert.match(escalateReason('my lawyer will hear about this', 1)!, /legal/);
  assert.match(escalateReason('the lunch box burned my hand', 1)!, /injury/);
  assert.match(escalateReason("you'll regret this", 1)!, /threat/);
  assert.match(escalateReason('THIS IS THE WORST COMPANY I HAVE EVER DEALT WITH GIVE ME MY MONEY BACK RIGHT NOW', 1)!, /angry/);
  assert.match(escalateReason('any update?', 3)!, /Third email/);
  assert.equal(escalateReason('Hi, where is my order? Thanks!', 1), null);
  assert.equal(escalateReason('Can I change the delivery address on my order?', 2), null);
});

// ---------- Old dashboard bugs, shown on the old code itself (the fixed screens are tested in tests/ui) ----------
test('bug 6 (old code): the live feed put the sender name on the page as real HTML', () => {
  const html = oldFeedItem({ title: 'Email received from <img src=x onerror=steal()>', sub: 'hi' });
  assert.match(html, /<img src=x onerror=steal\(\)>/);
});
test('small bug (old code): with no emails the automation rate showed "NaN%"', () => {
  assert.equal(oldAutoRate([{ automated: 0, manual: 0 }]), 'NaN%');
});
