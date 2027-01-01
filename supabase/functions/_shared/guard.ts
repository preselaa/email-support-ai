// Plain-code checks on every draft, before anyone can send it. No AI in here.
//   block = cannot be sent until fixed.   warn = shown to the owner, and stops auto-send.
import type { Facts, Flag } from './types.ts';

export type Claim = 'refund' | 'cancel' | 'replacement' | 'address' | 'order_cancel';

// How this works: each sentence is checked against wordings that say something IS done ("I've refunded", "your refund has been
// processed", "is now cancelled", "you won't be billed again"). Then the start of that sentence is read: an offer ("I can..."),
// a condition ("if you...", "once we...") or a "not" means it is not a claim. Both lists of examples are in tests/samples/claims.ts.
const ME = "(?:i|we)(?:\\s?(?:have|had|'ve)|\\s+just|\\s+already|\\s+now)?";                       // I've, we have, I just
const BE = "(?:has|have|had|is|are|was|were|'s|'re|'ve|been|being|now|already|just|successfully|officially)";
const W = (n: number) => `(?:[\\w'-]+\\s+){0,${n}}?`;                                             // up to n words in between
const PLAN = "(?:membership|subscription|vip(?: club| program)?|billing|auto-?\\s?(?:renew(?:al)?|pay|ship)|renewal|enrollment|recurring (?:charges?|payments?)|future (?:charges?|payments?))";
const STOP = "(?:cancel(?:l)?ed|ended|stopped|terminated|closed|deactivated|discontinued|turned off|switched off|shut off)";
const PAID = "(?:issued|processed|sent|submitted|initiated|completed|approved|made|given|gave|applied|authorized|released|started|put through|gone through)";
const NOT_GOODS = "(?:order|address|email|link|tracking|message|label|code|password|invoice|copy|card|charge)\\b";
const r = (src: string) => new RegExp(src, 'gi');

const CLAIMS: Record<Claim, RegExp[]> = {
  refund: [
    r(`\\b(?:${ME}|${BE})\\s+${W(4)}(?:refunded|reimbursed)\\b`),
    r(`\\b${ME}\\s+${W(3)}${PAID}\\s+${W(5)}(?:refund|credit|reversal|reimbursement)\\b`),
    r(`\\b${ME}\\s+${W(3)}(?:returned|sent|given|credited|put|paid)\\s+${W(3)}(?:money|payment|funds|\\$\\s?[\\d.,]+)\\s*(?:back\\b|to your)`),
    r(`\\b${ME}\\s+${W(3)}(?:reversed|voided|credited)\\b`),
    r(`\\b(?:charges?|payments?)\\s+${W(3)}(?:${BE}\\s+)+${W(2)}(?:reversed|voided|refunded|returned|credited)\\b`),
    r(`\\b(?:refund|reimbursement|credit)\\b(?:\\s+(?:of|for)\\s+\\S+)?\\s+(?:${BE}\\s+)+${W(2)}(?:${PAID}|processing|in progress|underway|on (?:its|the) way|complete|done|scheduled|pending)\\b`),
    r(`\\b(?:refund|money|funds|payment)\\s+(?:is\\s+)?(?:now\\s+|already\\s+)?(?:on (?:its|the) way|headed)\\b(?:[^.!?\\n]{0,12}\\bback\\b)?`),
    r(`\\b(?:refund|money|funds|credit)\\b[^.!?\\n]{0,30}\\b(?:should|will|may)\\s+${W(2)}(?:appear|show|arrive|post|land|reach|hit|be back|be in)\\b`),
    r(`\\b(?:allow|give it|takes?)\\b[^.!?\\n]{0,40}\\bfor\\s+(?:it|the (?:refund|money|credit|funds)|your (?:refund|money))\\s+to\\s+(?:appear|show|arrive|post|land|reach|hit)\\b`),
    r(`\\byou(?:'ll| will| should)\\s+${W(1)}(?:see|receive|get|have)\\s+${W(3)}(?:refund|money back|credit|funds)\\b`),
    r(`\\b(?:i'm|i am|we're|we are)\\s+${W(2)}(?:refunding|reimbursing|issuing|processing)\\b`),
    r(`\\brefund\\s+(?:sent|issued|processed|complete|completed|done)\\b`),
    r(`\\$\\s?\\d[\\d.,]*\\s+(?:${BE}\\s+)+${W(2)}(?:returned|refunded|reversed|credited|sent back|given back)\\b`),
    r(`\\brefund\\s+(?:just |already |now )?went through\\b`),
    r(`\\b(?:expect|look for|watch for)\\s+${W(2)}(?:refund|money back|credit)\\b`),
    r(`\\bit\\s+(?:should|will|may|can)\\s+${W(3)}(?:show|appear|post|reflect)\\b[^.!?\\n]{0,40}\\b(?:business )?days\\b`),
    r(`\\b(?:taken care of|handled|completed|finished)\\s+${W(2)}refund\\b`),
  ],
  cancel: [
    r(`\\b(?:${ME}|${BE})\\s+${W(4)}cancel(?:l)?ed\\b`),
    r(`\\b${ME}\\s+${W(3)}${STOP}\\s+${W(3)}${PLAN}`),
    r(`\\b${PLAN}\\s+${W(2)}(?:${BE}\\s+)+${W(2)}(?:${STOP}|inactive|over|off)\\b`),
    r(`\\b${PLAN}\\s+cancel(?:l)?ed\\b`),
    r(`\\b${ME}\\s+${W(2)}(?:unsubscribed|removed|unenrolled|taken)\\s+you\\b`),
    r(`\\byou(?:'ve| have|'re| are| were)\\s+${W(2)}(?:been\\s+)?(?:unsubscribed|unenrolled|removed)\\b`),
    r(`\\byou(?:'re| are)\\s+no longer\\s+(?:a member|subscribed|enrolled)\\b`),
    r(`\\byou\\s+(?:will not|won't|will no longer|will never)\\s+(?:be (?:charged|billed)|see (?:any|another)|have (?:any|another)|get (?:any|another))\\b[^.!?\\n]{0,40}`),
    r(`\\bno (?:more|further|future|additional|other)\\s+(?:recurring |membership |monthly )?(?:charges?|payments?|billing)\\b`),
    r(`\\b(?:i'm|i am|we're|we are)\\s+${W(1)}cancel(?:l)?ing\\b`),
    r(`\\b(?:we|i)\\s+(?:will not|won't|will no longer|will never)\\s+(?:charge|bill)\\s+(?:you|your)\\b`),
    r(`\\bcancel(?:l)?ation\\s+(?:${BE}\\s+)+${W(2)}(?:${PAID}|complete|done|confirmed|final|effective|in effect)\\b`),
    r(`\\b${ME}\\s+${W(3)}(?:${PAID}|confirmed|handled|finished|taken care of|took care of)\\s+${W(2)}cancel(?:l)?ation\\b`),
    r(`\\btook care of\\s+${W(2)}cancel(?:l)?ation\\b`),
    r(`\\b(?:card|account|bank)\\s+(?:will not|won't|will no longer|will never)\\s+be\\s+(?:charged|billed)\\b`),
    r(`\\b${PLAN}\\s+(?:will not|won't|will no longer|will never)\\s+(?:renew|charge|bill|continue)\\b`),
  ],
  replacement: [
    r(`\\b${ME}\\s+${W(3)}(?:sent|shipped|mailed|ordered|created|placed|dispatched|arranged|reshipped)\\s+${W(5)}(?:replacement|new one|another one|new (?!${NOT_GOODS})\\w+)\\b`),
    r(`\\b${ME}\\s+${W(2)}(?:put in|placed)\\s+${W(3)}for\\s+${W(1)}(?:replacement|new one)\\b`),
    r(`\\breplacement\\s+(?:ships|shipped|goes out|leaves|went out)\\b`), r(`\\b${ME}\\s+${W(1)}reshipped\\b`),
    r(`\\b(?:replacement|new one)\\s+${W(2)}(?:(?:${BE})\\s+)+${W(2)}(?:sent|shipped|mailed|ordered|dispatched|created|placed|arranged|on (?:its|the) way)\\b`),
    r(`\\b(?:a|your|the) new\\s+(?!${NOT_GOODS})\\w+\\s+(?:(?:${BE})\\s+)*${W(1)}(?:sent|shipped|mailed|dispatched|on (?:its|the) way)\\b`),
    r(`\\b(?:i'm|i am|we're|we are)\\s+${W(2)}(?:sending|shipping|mailing)\\s+${W(4)}(?:replacement|new one|another one)\\b`),
  ],
  address: [
    r(`\\b${ME}\\s+(?:(?!your\\b|the\\b|an?\\b|us\\b|our\\b|see\\b|got\\b)[\\w'-]+\\s+){0,2}?(?:updated|changed|corrected|fixed|edited|switched|replaced)\\s+${W(3)}(?:address|shipping details|delivery details)\\b`),
    r(`\\b(?:address|shipping details|delivery details)\\b[^.!?\\n,]{0,25}?\\s(?:(?:${BE})\\s+)+${W(1)}(?:updated|changed|corrected|fixed)\\b`),
    r(`\\bnew address\\s+(?:is|has been)\\s+${W(2)}(?:on|added|saved|set|in)\\b`),
    r(`\\b(?:order|package|it)\\s+(?:will|is going to)\\s+now\\s+(?:ship|go|be sent|be delivered)\\s+to\\b`),
  ],
  order_cancel: [],        // filled in below: "cancelled" about an ORDER. Cancelling a membership does not prove this one.
};
const ORDER_CANCEL = /\border\b(?:\s+#?\w*\d+)?(?:\s+[\w'-]+){0,4}?\s+cancel(?:l)?ed\b|\bcancel(?:l)?ed\b(?:\s+[\w'-]+){0,3}?\s+order\b/i;

// ---- what makes it NOT a claim ----
// a condition anywhere earlier in the sentence. ("Once again" and "After reviewing your account" are not conditions.)
const CONDITION = /\b(?:if|unless|until|whether|in case|as soon as|whenever)\b|\bonce\b(?!\s+(?:again|more))|\b(?:when|after|before)\s+(?:you|we|it|they|the|this|that|your|a)\b/i;
// an offer or a plan, right before the claim (same part of the sentence)
const OFFER = /(?:\b(?:can|could|would|may|might|shall|able to|happy to|glad to|want me to|like me to|like us to|let me|going to|try to|need to|have to|cannot|unable|waiting|checking|working)\b|\b(?:i|we)(?:'ll| will|'d)\b)[^,;:]{0,70}$/i;
const SURELY = /\b(?:confirm(?:ing)?|let you know|tell you|inform you|see|say|share|report|advise)\b[^,;:]{0,30}$/i;      // "I can confirm that..." IS a claim
const NOT = /\b(?:not|never|cannot|nothing|no one)\b|n't\b/i;
const YOU_DID = /\b(?:see|understand|know|noticed?|saw|think|believe|heard|sorry|said|mentioned|hear|told us|asked if|wrote that)\b[\w\s']{0,20}\byou(?:'ve| have| had)?\b/i;
const QUESTION = /^\W*(?:(?:hi|hello|and|but|so)\b[^,]*,?\s*)?(?:is|was|were|has|have|had|did|do|does|are|can|could|would|will|should|which|what|when|why|who|how)\b/i;
const LATER = /^[^.!?]{0,50}?\b(?:once|as soon as|when|if|after|until)\s+(?:we|you|i|it|they|the|this|that|your)\b/i;     // "is processed once we receive it"

export const sentences = (text: string): string[] => text.replace(/[\u2018\u2019\u02bc]/g, "'").split(/(?<=[.!?])\s+|\n+/).map((x) => x.trim()).filter(Boolean);

function claimsIn(sentence: string): Claim[] {
  const out = new Set<Claim>();
  const asks = /\?\s*$/.test(sentence) && QUESTION.test(sentence);
  for (const kind of Object.keys(CLAIMS) as Claim[]) for (const re of CLAIMS[kind]) for (const m of sentence.matchAll(re)) {
    if (asks) continue;
    const lead = sentence.slice(0, m.index!), said = m[0], after = sentence.slice(m.index! + said.length);
    const mineAndDone = /^(?:i|we)\s?(?:have|'ve)\b/i.test(said);                 // "I've refunded": only a condition right before it takes that back
    if (mineAndDone ? /\b(?:if|once|when|as soon as|after|until|unless|before|say|like)\s*$/i.test(lead) : CONDITION.test(lead)) continue;
    if (!mineAndDone && /\b(?:is|are|'m|'re|am)\b|ing\b/i.test(said) && !/\b(?:been|was|were|now|already)\b/i.test(said) && LATER.test(after)) continue;
    const near = lead.split(/[,;:]/).pop() ?? '';
    if (!mineAndDone && OFFER.test(near) && !SURELY.test(near)) continue;
    const denies = /\bno (?:more|further|future|additional|other)|won't|will not|will no longer|will never|no longer/i.test(said);
    if (!denies && (NOT.test(said) || /(?:\b(?:not|never)|n't)\s*(?:yet\s*|been\s*|actually\s*)?$/i.test(lead))) continue;
    if (YOU_DID.test(lead + said) && !/\b(?:i|we)(?:\s?(?:have|'ve))\b/i.test(said) ) continue;
    if (kind === 'cancel' && ORDER_CANCEL.test(sentence) && !new RegExp(PLAN, 'i').test(sentence) && /cancel/i.test(said)) out.add('order_cancel');
    else { out.add(kind); if (kind === 'cancel' && ORDER_CANCEL.test(sentence) && /cancel(?:l)?ed\b[^.]{0,40}\border\b/i.test(sentence)) out.add('order_cancel'); }
  }
  return [...out];
}
export function findClaims(text: string): Claim[] {
  return [...new Set(sentences(text).flatMap(claimsIn))];
}

/** Which claim each confirmed action type backs up. */
export const ACTION_PROVES: Record<string, Claim[]> = {
  refund: ['refund'], refund_last_charge: ['refund', 'cancel'], cancel_vip: ['cancel'], replacement: ['replacement'], update_address: ['address'], cancel_order: ['order_cancel'],
};

/**
 * Money first, email second. An email that asks for a refund or a cancel cannot be answered until the owner did one of them,
 * however the reply is worded. (The word check above is the second lock.) The owner can say "no action needed" for one reply.
 */
const MONEY: Record<string, string[]> = { refund: ['refund', 'refund_last_charge', 'cancel_vip'], refund_last_charge: ['refund', 'refund_last_charge', 'cancel_vip'], cancel_vip: ['cancel_vip', 'refund_last_charge'] };
export function actionFirst(actionType: string | null | undefined, doneTypes: string[]): Flag | null {
  const any = MONEY[actionType ?? '']; if (!any || doneTypes.some((t) => any.includes(t))) return null;
  return { code: 'action_first', level: 'block', text: actionType === 'cancel_vip' ? 'Cancel the membership first. Then this reply can be sent.' : 'Do the refund or cancel first. Then this reply can be sent.' };
}

const CLAIM_WORDS: Record<Claim, string> = { refund: 'a refund was made', cancel: 'the membership was cancelled', replacement: 'a replacement was sent', address: 'the address was changed', order_cancel: 'the order was cancelled' };
const CLAIM_FIX: Record<Claim, string> = { refund: 'Do the refund first', cancel: 'Do the cancel first', replacement: 'Send the replacement and tick it off first', address: 'Change the address and tick it off first', order_cancel: 'Cancel the order in Shopify and tick it off first' };

const money = (s: string) => [...s.matchAll(/(?:\$|usd\s?)\s?(\d{1,3}(?:,\d{3})*(?:\.\d{1,2})?|\d+(?:\.\d{1,2})?)/gi)].map((m) => Number(m[1].replace(/,/g, ''))).filter((n) => Number.isFinite(n));
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
/** every date written in a text, as "month-day" keys */
export function datesIn(s: string): string[] {
  const out = new Set<string>();
  for (const m of s.matchAll(/\b(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?\s+(\d{1,2})(?:st|nd|rd|th)?\b/gi)) out.add(`${MONTHS.indexOf(m[1].toLowerCase()) + 1}-${+m[2]}`);
  for (const m of s.matchAll(/\b(\d{1,2})(?:st|nd|rd|th)?\s+(?:of\s+)?(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\b/gi)) out.add(`${MONTHS.indexOf(m[2].toLowerCase()) + 1}-${+m[1]}`);
  for (const m of s.matchAll(/\b(\d{1,2})\/(\d{1,2})(?:\/\d{2,4})?\b/g)) if (+m[1] <= 12 && +m[2] <= 31) out.add(`${+m[1]}-${+m[2]}`);
  for (const m of s.matchAll(/\b(?:19|20)\d{2}-(\d{2})-(\d{2})/g)) out.add(`${+m[1]}-${+m[2]}`);
  return [...out];
}
const urlsIn = (s: string) => [...s.matchAll(/https?:\/\/[^\s<>()"']+/gi)].map((m) => m[0].replace(/[.,;:!?]+$/, ''));
const host = (u: string) => { try { return new URL(u).host.replace(/^www\./, '').toLowerCase(); } catch { return ''; } };

const PROMISES: [RegExp, string][] = [
  [/\b(?:guarantee[ds]?|promise[ds]?)\b/i, 'a guarantee or promise'],
  [/\b(?:will|should|going to|gonna)\s+(?:arrive|be delivered|be there|reach you|ship|be shipped)\s+(?:by|on|before|within|in|tomorrow|today)\b/i, 'a delivery promise'],
  [/\bwithin\s+\d+\s*(?:-|to|–)?\s*\d*\s*(?:hours?|business days?|days?|weeks?)\b/i, 'a time promise'],
  [/\b(?:free|complimentary)\s+(?:replacement|gift|shipping|upgrade|item|product)\b/i, 'something free'],
  [/\b\d{1,3}\s?%\s+(?:off|discount)\b|\b(?:discount|coupon|promo)\s+code\b/i, 'a discount'],
  [/\b(?:full|partial)\s+refund\b|\b(?:i|we)(?:'ll| will| can)\s+(?:\w+\s+){0,3}refund\b/i, 'a refund offer'],
  [/\bcompensat(?:e|ion)\b|\bstore credit\b/i, 'compensation'],
];

export type GuardInput = {
  draft: string;
  facts: Facts;
  thread: string;                 // everything the customer and the store already wrote
  rule: string;                   // this email type's rule + example
  proven: Claim[];                // claims backed by a confirmed action
  refundCents?: (number | null)[]; // the amounts of those confirmed refunds (null = done by hand, amount not known)
  allowedHosts: string[];         // link hosts the store allows (its own site, cancel page...)
};

function factsText(f: Facts): string {
  return JSON.stringify(f);
}
function factAmounts(f: Facts): number[] {
  const out: number[] = [];
  const o = f.order;
  if (o) { out.push(Number(o.total)); for (const i of o.items) { out.push(Number(i.price)); out.push(Number(i.price) * i.quantity); } }
  const m = f.membership;
  if (m) {
    for (const s of m.memberships) if (s.price) out.push(s.price.amount / 100);
    for (const c of m.charges) { if (c.total) out.push(c.total.amount / 100); if (c.refunded) out.push(c.refunded.amount / 100); out.push(c.refundable / 100); }
    for (const d of m.disputes) if (d.amount) out.push(d.amount.amount / 100);
  }
  for (const a of f.pastActions) if (a.amountCents != null) out.push(a.amountCents / 100);
  return out.filter((n) => Number.isFinite(n));
}

export function checkDraft(i: GuardInput): Flag[] {
  const flags: Flag[] = [];
  const draft = i.draft ?? '';
  if (!draft.trim()) return [{ code: 'empty', level: 'block', text: 'The reply is empty.' }];

  // 1. no false "done"
  for (const c of findClaims(draft)) {
    if (!i.proven.includes(c)) flags.push({ code: 'claim_' + c, level: 'block', text: `This reply says ${CLAIM_WORDS[c]}, but nothing shows it was done. ${CLAIM_FIX[c]}, or change the wording.` });
  }

  // ...and the amount has to be right: a $10 refund does not prove "I've refunded $39.99"
  const cents = i.refundCents ?? [];
  if (i.proven.includes('refund') && cents.length && cents.every((c) => c != null)) {
    const ok = [...(cents as number[]), (cents as number[]).reduce((x, y) => x + y, 0)];
    for (const part of sentences(draft)) {
      const said = money(part).map((n) => Math.round(n * 100));
      if (said.length && claimsIn(part).includes('refund') && !said.some((n) => ok.includes(n))) { flags.push({ code: 'claim_refund_amount', level: 'block', text: `This reply says $${(said[0] / 100).toFixed(2)} was refunded, but the refund that really went through was $${((cents as number[])[0] / 100).toFixed(2)}. Fix the amount.` }); break; }
    }
  }

  const known = `${factsText(i.facts)}\n${i.thread}\n${i.rule}`;

  // 2. prices must come from the order, the membership, the thread or the rule
  const okAmounts = [...factAmounts(i.facts), ...money(i.thread), ...money(i.rule)];
  for (const n of new Set(money(draft))) {
    if (!okAmounts.some((k) => Math.abs(k - n) < 0.005)) flags.push({ code: 'amount', level: 'warn', text: `The amount $${n.toFixed(2)} is not in the order, the membership or this email. Check it.` });
  }

  // 3. dates must come from somewhere real
  const okDates = new Set(datesIn(known));
  for (const d of datesIn(draft)) {
    if (!okDates.has(d)) { const [m, day] = d.split('-'); flags.push({ code: 'date', level: 'warn', text: `The date ${MONTHS[+m - 1][0].toUpperCase() + MONTHS[+m - 1].slice(1)} ${day} is not in the order, the membership or this email. Check it.` }); }
  }

  // 4. promises only if this email type's rule allows them
  for (const [re, what] of PROMISES) {
    const m = draft.match(re);
    if (!m) continue;
    const phrase = m[0].toLowerCase();
    const ruleAllows = i.rule.toLowerCase().includes(phrase) || re.test(i.rule) || (what === 'a refund offer' && /\b(?:refund|money[- ]back)/i.test(i.rule));
    if (!ruleAllows) flags.push({ code: 'promise', level: 'warn', text: `The reply makes ${what} ("${m[0]}") that this email type's rule does not mention.` });
  }

  // 5. links: only ones we found (tracking) or the store allows
  const okUrls = new Set(urlsIn(known));
  const okHosts = new Set(i.allowedHosts.map((h) => h.replace(/^www\./, '').toLowerCase()).filter(Boolean));
  for (const u of urlsIn(draft)) {
    if (!okUrls.has(u) && !okHosts.has(host(u))) flags.push({ code: 'link', level: 'warn', text: `The link ${u.slice(0, 80)} did not come from the order or the store settings.` });
  }

  // "it's on its way" while Shopify says it has not left yet
  if (i.facts.order && /UNFULFILLED|ON_HOLD|SCHEDULED|IN_PROGRESS/i.test(i.facts.order.fulfillment) && !/\b(?:has|have)(?:n't| not)\b[^.]{0,20}\bship/i.test(draft) && /\b(?:has|have|was|were|already|been)\s+(?:\w+\s+)?(?:shipped|dispatched|delivered)\b|\border\b[^.!?\n]{0,40}\bon its way\b|\bout for delivery\b/i.test(draft))
    flags.push({ code: 'shipping', level: 'warn', text: 'The reply says the order has shipped, but Shopify says it has not shipped yet. Check it.' });

  // 6. private details only for a verified order
  if (!i.facts.orderVerified) {
    const nums = [...draft.matchAll(/#\s?(\d{3,10})\b/g)].map((m) => m[1]);
    for (const n of nums) if (!i.thread.includes(n)) flags.push({ code: 'order_unverified', level: 'block', text: `The reply mentions order #${n}, but no order matches this customer's email address.` });
  }

  // a charge that never went through must not be called paid, or refunded
  const ch = i.facts.membership?.charges ?? [], paidAmounts = new Set(ch.filter((c) => c.state === 'paid').map((c) => c.total?.amount));
  const ghost = ch.find((c) => c.state && c.state !== 'paid' && c.total && !paidAmounts.has(c.total.amount) && draft.includes((c.total.amount / 100).toFixed(2)));
  if (ghost) flags.push({ code: 'not_paid', level: 'warn', text: `The reply mentions $${(ghost.total!.amount / 100).toFixed(2)}, but Reign does not show that this charge went through. Check it before sending.` });

  // 7. leftover template blanks
  if (/\{[a-z_]{2,30}\}/i.test(draft)) flags.push({ code: 'placeholder', level: 'block', text: 'The reply still has a blank like {amount} in it.' });

  return flags;
}

export const blocked = (flags: Flag[]) => flags.some((f) => f.level === 'block');

// ---------- Straight to the owner ----------
const ESCALATE: [RegExp, string][] = [
  [/\b(charge\s?back|dispute(?:d|s)?\b[^.\n]{0,30}\b(?:charge|payment|transaction|bank|card)|(?:charge|payment|transaction)\b[^.\n]{0,20}\bdispute|disput(?:e|ing) (?:this|it|the)|file a (?:claim|dispute))\b/i, 'Mentions a chargeback or dispute'],
  [/\b(?:my|the|with (?:my|the)|call(?:ing|ed)?|contact(?:ing|ed)?|report(?:ing|ed)? (?:this |it |you )?to)\s+(?:my\s+)?(?:bank|credit card company|card (?:company|issuer|provider)|credit union|paypal)\b/i, 'Mentions their bank'],
  [/\b(fraud(?:ulent)?|scam(?:mer|med|s)?|stolen|stole|theft|thie(?:f|ves)|unauthori[sz]ed|identity theft|rip(?:ped)?[- ]?off)\b/i, 'Says fraud or scam'],
  [/\b(lawyer|attorney|legal action|lawsuit|(?:will|to|gonna|could|can|'ll|i|and) sue|sue (?:you|your|this|them)|suing|small claims|(?:in|to|go to) court|court (?:case|action|date)|better business bureau|\bbbb\b|attorney general|ftc\b|consumer protection|police|report you)\b/i, 'Mentions legal action'],
  [/\b(injur(?:y|ed|ies)|hurt (?:me|my|him|her|them)|burn(?:ed|t)?\s+(?:me|my|him|her)|caught (?:on )?fire|electric shock|shocked me|allergic reaction|rash|hospital|emergency room|\ber\b visit|chok(?:ed|ing)|bleeding|unsafe|hazard|poison)\b/i, 'Mentions an injury or safety problem'],
  [/\b(i will (?:find|hurt|kill|destroy|ruin) you|you(?:'ll| will) (?:regret|pay for)|watch your back|i know where)\b/i, 'Contains a threat'],
];
const ANGRY = /\b(furious|outrag(?:ed|eous)|disgust(?:ed|ing)|livid|unacceptable|ridiculous|pathetic|worst (?:company|service|experience)|never (?:again|order|buy)|f+u+c+k|sh[i1]t|bullsh|a+s+s+hole|bastard|thieves|crooks|liars?)\b/i;

export function escalateReason(latest: string, customerEmailsInThread: number, opts: { sentiment?: string } = {}): string | null {
  for (const [re, why] of ESCALATE) if (re.test(latest)) return why;
  const letters = latest.replace(/[^a-zA-Z]/g, '');
  const shouting = letters.length >= 40 && letters.replace(/[^A-Z]/g, '').length / letters.length > 0.7;
  if (opts.sentiment === 'angry' || shouting || (ANGRY.test(latest) && /!{2,}|\b(now|immediately|asap)\b/i.test(latest))) return 'Very angry customer';
  if (customerEmailsInThread >= 3) return 'Third email with no fix';
  return null;
}
