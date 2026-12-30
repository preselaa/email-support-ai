// Plain-code checks on every draft, before anyone can send it. No AI in here.
//   block = cannot be sent until fixed.   warn = shown to the owner, and stops auto-send.
import type { Facts, Flag } from './types.ts';

export type Claim = 'refund' | 'cancel' | 'replacement' | 'address';

// "I've refunded", "your refund has been processed", "is now cancelled", "we sent a replacement"...
const DONE = '(?:i\\s?(?:have|\'ve|’ve)|we\\s?(?:have|\'ve|’ve)|i|we|has been|have been|is now|are now|was|were|is|been|already|just|successfully)';
const CLAIMS: Record<Claim, RegExp[]> = {
  refund: [
    new RegExp(`\\b${DONE}\\s+(?:\\w+\\s+){0,3}?(?:refunded|reimbursed|credited back)\\b`, 'i'),
    new RegExp(`\\b${DONE}\\s+(?:\\w+\\s+){0,3}?(?:issued|processed|sent|submitted|initiated|completed|approved)\\s+(?:\\w+\\s+){0,4}?refund\\b`, 'i'),
    /\b(?:your|the|a|full|partial)\s+refund\s+(?:of\s+\S+\s+)?(?:has been|was|is|is now|has already been)\s+(?:\w+\s+)?(?:issued|processed|sent|completed|approved|on its way|initiated|submitted)\b/i,
    /\b(?:i'm|i am|we're|we are)\s+refunding\b/i,
    /\brefund\s+(?:is\s+)?(?:on its way|complete|done)\b/i,
  ],
  cancel: [
    new RegExp(`\\b${DONE}\\s+(?:\\w+\\s+){0,3}?cancel(?:l)?ed\\b`, 'i'),
    /\b(?:membership|subscription|account|order|vip)\s+(?:\w+\s+){0,2}?(?:has been|is now|is|was|has already been)\s+(?:\w+\s+)?cancel(?:l)?ed\b/i,
    /\byou (?:will not|won't|will no longer) be (?:charged|billed) (?:again|anymore|any more|going forward)\b/i,
    /\b(?:there will be|you will (?:have|see)) no (?:further|more|future|additional) (?:recurring )?charges\b/i,
  ],
  replacement: [
    new RegExp(`\\b${DONE}\\s+(?:\\w+\\s+){0,3}?(?:sent|shipped|ordered|created|placed|dispatched|arranged)\\s+(?:\\w+\\s+){0,4}?replacement\\b`, 'i'),
    /\b(?:a|your|the)\s+(?:free\s+)?replacement\s+(?:\w+\s+){0,2}?(?:has been|is|was)\s+(?:\w+\s+)?(?:sent|shipped|ordered|on its way|created|placed)\b/i,
    /\breplacement is on (?:its|the) way\b/i,
  ],
  address: [
    new RegExp(`\\b${DONE}\\s+(?:\\w+\\s+){0,3}?(?:updated|changed|corrected|fixed|edited)\\s+(?:\\w+\\s+){0,3}?(?:shipping |delivery |mailing )?address\\b`, 'i'),
    /\b(?:shipping |delivery |mailing )?address\s+(?:has been|is now|was)\s+(?:\w+\s+)?(?:updated|changed|corrected)\b/i,
  ],
};
// future or conditional wording is fine: "I can cancel it", "I'll refund you once...", "if you'd like, we can refund"
const NOT_DONE = /\b(?:can|could|will|'ll|’ll|would|may|might|happy to|able to|if you(?:'d| would)? like|let me know|want me to|once|as soon as|before|not yet|haven't|have not|hasn't|has not|cannot|can't|unable|whether|should i|shall i|would you like)\b[^.?!\n]{0,60}$/i;

export function findClaims(text: string): Claim[] {
  const out: Claim[] = [];
  for (const kind of Object.keys(CLAIMS) as Claim[]) {
    let hit = false;
    for (const base of CLAIMS[kind]) {
      const re = new RegExp(base.source, 'gi');
      for (const m of text.matchAll(re)) {
        const lead = text.slice(Math.max(0, m.index! - 80), m.index!);
        const sentenceLead = lead.slice(Math.max(lead.lastIndexOf('.'), lead.lastIndexOf('!'), lead.lastIndexOf('?'), lead.lastIndexOf('\n')) + 1);
        if (NOT_DONE.test(sentenceLead + m[0].slice(0, 12)) && !/^(?:i|we)\s?(?:have|'ve|’ve)\b/i.test(m[0])) continue;
        hit = true; break;
      }
      if (hit) break;
    }
    if (hit) out.push(kind);
  }
  return out;
}

/** Which claim each confirmed action type backs up. */
export const ACTION_PROVES: Record<string, Claim[]> = {
  refund: ['refund'], refund_last_charge: ['refund', 'cancel'], cancel_vip: ['cancel'], replacement: ['replacement'], update_address: ['address'],
};

const CLAIM_WORDS: Record<Claim, string> = { refund: 'a refund was made', cancel: 'the membership was cancelled', replacement: 'a replacement was sent', address: 'the address was changed' };
const CLAIM_FIX: Record<Claim, string> = { refund: 'Do the refund first', cancel: 'Do the cancel first', replacement: 'Send the replacement and tick it off first', address: 'Change the address and tick it off first' };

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
  [/\b(?:full|partial)\s+refund\b/i, 'a refund offer'],
  [/\bcompensat(?:e|ion)\b|\bstore credit\b/i, 'compensation'],
];

export type GuardInput = {
  draft: string;
  facts: Facts;
  thread: string;                 // everything the customer and the store already wrote
  rule: string;                   // this email type's rule + example
  proven: Claim[];                // claims backed by a confirmed action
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
    const ruleAllows = i.rule.toLowerCase().includes(phrase) || re.test(i.rule);
    if (!ruleAllows) flags.push({ code: 'promise', level: 'warn', text: `The reply makes ${what} ("${m[0]}") that this email type's rule does not mention.` });
  }

  // 5. links: only ones we found (tracking) or the store allows
  const okUrls = new Set(urlsIn(known));
  const okHosts = new Set(i.allowedHosts.map((h) => h.replace(/^www\./, '').toLowerCase()).filter(Boolean));
  for (const u of urlsIn(draft)) {
    if (!okUrls.has(u) && !okHosts.has(host(u))) flags.push({ code: 'link', level: 'warn', text: `The link ${u.slice(0, 80)} did not come from the order or the store settings.` });
  }

  // 6. private details only for a verified order
  if (!i.facts.orderVerified) {
    const nums = [...draft.matchAll(/#\s?(\d{3,10})\b/g)].map((m) => m[1]);
    for (const n of nums) if (!i.thread.includes(n)) flags.push({ code: 'order_unverified', level: 'block', text: `The reply mentions order #${n}, but no order matches this customer's email address.` });
  }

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
  [/\b(lawyer|attorney|legal action|lawsuit|sue|suing|small claims|court|better business bureau|\bbbb\b|attorney general|ftc\b|consumer protection|police|report you)\b/i, 'Mentions legal action'],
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
