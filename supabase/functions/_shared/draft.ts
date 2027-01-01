// Steps 3 to 6 for one saved email: match the thread, look up facts, let the AI sort it and write a draft, check the draft with plain code.
import type { Deps, Any, Facts, Flag } from './types.ts';
import { loadCreds, type Creds } from './creds.ts';
import { gatherFacts } from './facts.ts';
import { analyze, AIError, costOf, quickCategory, DEFAULT_MODEL, type AIResult } from './ai.ts';
import { checkDraft, escalateReason, ACTION_PROVES, blocked, datesIn, actionFirst, type Claim } from './guard.ts';
import { event, alertOwner, bad } from './util.ts';
import { sendReply } from './send.ts';

// Types that can never send on their own: refunds, cancels, charge questions and chargebacks. Plus anything that has an action.
const NEVER_AUTO = new Set(['refund', 'multi_refund', 'cancel_vip', 'unknown_charge', 'never_signed_up', 'chargeback']);
export const neverAuto = (pb: Any) => NEVER_AUTO.has(pb.id) || !!pb.action_type || pb.mode === 'human';
export const AUTO_MIN_REVIEWED = 50, AUTO_MIN_UNCHANGED = 0.92, AUTO_MIN_CONFIDENCE = 0.8;

export class Wait extends Error { constructor(public reason: 'paused' | 'no_ai_key' | 'ai_limit') { super(reason); } }

export async function autoReady(d: Pick<Deps, 'db'>, storeId: string, category: string): Promise<{ reviewed: number; unchanged: number; ready: boolean }> {
  const [r] = await d.db.q<Any>('select reviewed, unchanged from auto_readiness where store_id = $1 and category = $2', [storeId, category]);
  const reviewed = r?.reviewed ?? 0, unchanged = r?.unchanged ?? 0;
  return { reviewed, unchanged, ready: reviewed >= AUTO_MIN_REVIEWED && unchanged / reviewed >= AUTO_MIN_UNCHANGED };
}

/**
 * Which "it is done" statements does the action log back up, for THIS reply?
 *   * An action counts when it was confirmed in this thread or since this conversation began, and in the last 14 days.
 *     (A refund from months ago must not let a new "I've refunded you" through.)
 *   * An older action counts only when the reply names the day it happened: "your refund was issued on October 3".
 *   * Practice actions made with a Reign sandbox key stop counting as soon as a live key is in use.
 */
export async function provenClaims(d: Pick<Deps, 'db'>, t: { id: string; store_id: string; customer_id: string; created_at: Any }, text = ''): Promise<{ claims: Claim[]; types: string[]; refundCents: (number | null)[] }> {
  const all = await d.db.q<Any>(`select a.type, a.amount_cents, (a.ticket_id = $3 or a.confirmed_at >= $4) and a.confirmed_at > now() - interval '14 days' as fresh,
      extract(month from a.confirmed_at at time zone s.timezone)::int as m, extract(day from a.confirmed_at at time zone s.timezone)::int as day
    from actions a join stores s on s.id = a.store_id
    where a.store_id = $1 and a.customer_id = $2 and a.status in ('done','done_manual') and a.confirmed_at is not null
      and not (coalesce(a.detail->>'sandbox', 'false') = 'true' and exists (select 1 from store_credentials c where c.store_id = a.store_id and c.service = 'reign' and c.meta->>'mode' = 'live'))`,
    [t.store_id, t.customer_id, t.id, new Date(t.created_at).toISOString()]);
  const named = new Set(datesIn(text));
  const rows = all.filter((r) => r.fresh || named.has(`${r.m}-${r.day}`));
  return { types: [...new Set<string>(rows.map((r) => r.type))], claims: [...new Set(rows.flatMap((r) => ACTION_PROVES[r.type] ?? []))],
    refundCents: rows.filter((r) => (ACTION_PROVES[r.type] ?? []).includes('refund')).map((r) => r.amount_cents ?? null) };
}

export function allowedHosts(store: Any): string[] {
  const out: string[] = [];
  const dom = String(store.support_email ?? '').split('@')[1]; if (dom) out.push(dom, 'shop.' + dom, 'membership.' + dom, 'www.' + dom);
  return out;
}

export async function monthCost(d: Pick<Deps, 'db'>, storeId: string): Promise<number> {
  const [r] = await d.db.q<Any>(`select coalesce(sum(cost_usd), 0) as c from ai_usage where store_id = $1 and created_at >= date_trunc('month', now())`, [storeId]);
  return Number(r.c);
}

export type DraftOutcome = { status: 'pending' | 'escalated' | 'resolved' | 'superseded'; autoSent: boolean; flags: Flag[]; ai: AIResult | null; facts: Facts | null };

/** opts.dry = "test a rule on an old email": nothing is saved or sent. opts.playbookOverride swaps one rule for the test. */
export async function draftFor(d: Deps, ticketId: string, messageId: string, opts: { dry?: boolean; playbookOverride?: Any; allowAuto?: boolean; instruction?: string } = {}): Promise<DraftOutcome> {
  const [t] = await d.db.q<Any>('select t.*, c.email as customer_email, c.name as customer_name from tickets t join customers c on c.id = t.customer_id where t.id = $1', [ticketId]);
  if (!t) throw new Error('Thread not found');
  const creds: Creds = await loadCreds(d, t.store_id);
  const s = creds.store;
  const msgs = await d.db.q<Any>(`select id, direction, subject, body, created_at from messages where ticket_id = $1 order by created_at, id`, [ticketId]);
  const inbound = msgs.filter((m) => m.direction === 'in');
  const latest = inbound[inbound.length - 1];
  // A newer email from the customer arrived: that email's own job writes the draft, with the whole thread.
  const nothing: DraftOutcome = { status: 'superseded', autoSent: false, flags: [], ai: null, facts: null };
  if (!opts.dry && latest && latest.id !== messageId) return nothing;
  // Already answered or skipped (by the owner, while this job was waiting its turn): leave it alone.
  if (!opts.dry && ['resolved', 'skipped'].includes(t.status)) return nothing;

  if (!opts.dry) {
    if (s.paused) throw new Wait('paused');
    if (!creds.aiKey) throw new Wait('no_ai_key');
    if ((await monthCost(d, s.id)) >= Number(s.ai_monthly_limit_usd)) throw new Wait('ai_limit');
  } else {
    if (!creds.aiKey) throw bad('No AI key is set for this store.');
    if ((await monthCost(d, s.id)) >= Number(s.ai_monthly_limit_usd)) throw bad('The monthly AI limit was reached, so no test was made. Raise it in Settings.');
  }

  const name = t.customer_name || t.customer_email;
  const customerEmail = t.reply_to_email || t.customer_email;
  const customerText = [...inbound.map((m) => m.body).reverse(), t.subject].join('\n');      // newest first: the order they write about now wins
  const pinned = t.order_verified && t.facts?.pinned ? t.facts.order : null;
  const facts = await gatherFacts(d, creds, t.customer_id, customerEmail, customerText, pinned);
  if (!opts.dry && facts.order) await event(d, s.id, t.id, 'lookup', `Found order ${facts.order.name}`, `${facts.order.product} · $${facts.order.total} · ${facts.order.fulfillment}`);

  let playbook = await d.db.q<Any>('select * from playbook where store_id = $1 order by sort, id', [s.id]);
  if (opts.playbookOverride) playbook = playbook.map((p) => (p.id === opts.playbookOverride.id ? { ...p, ...opts.playbookOverride } : p));
  // replies to the same kind of email come first, then the newest ones
  const guess = quickCategory(`${latest?.subject ?? ''}\n${latest?.body ?? ''}`, playbook.map((p) => p.id));
  const examples = await d.db.q<Any>('select category, customer_text, reply_text from playbook_examples where store_id = $1 order by (category = $2) desc nulls last, created_at desc limit 16', [s.id, guess]);
  const lessons = await d.db.q<Any>('select category, text from lessons where store_id = $1 order by created_at', [s.id]);
  const before = await provenClaims(d, t);

  const ai = await analyze(d, {
    key: creds.aiKey, storeName: s.name, signature: s.signature, tone: s.tone, membershipName: s.membership_name ?? 'membership',
    thread: msgs.map((m) => ({ from: m.direction === 'in' ? 'customer' as const : 'store' as const, text: m.body, subject: m.subject ?? '', at: new Date(m.created_at).toISOString().slice(0, 10) })),
    customerName: name, facts, playbook, examples, doneActions: before.types, lessons, instruction: opts.instruction,
  }).catch(async (e) => {
    if (e instanceof AIError && (e.usage.input || e.usage.output)) await d.db.q('insert into ai_usage (store_id, ticket_id, model, input_tokens, output_tokens, cost_usd) values ($1, $2, $3, $4, $5, $6)', [s.id, opts.dry ? null : t.id, 'failed', e.usage.input, e.usage.output, costOf(d.env('AI_MODEL') || DEFAULT_MODEL, e.usage.input, e.usage.output, d.env)]);
    throw e;
  });
  await d.db.q('insert into ai_usage (store_id, ticket_id, model, input_tokens, output_tokens, cost_usd) values ($1, $2, $3, $4, $5, $6)', [s.id, opts.dry ? null : t.id, ai.usage.model, ai.usage.input, ai.usage.output, ai.usage.costUsd]);

  const pb = playbook.find((p) => p.id === ai.category) ?? playbook.find((p) => p.id === 'product_q') ?? playbook[0];
  const thread = msgs.map((m) => m.body).join('\n') + '\n' + t.subject;
  const proven = await provenClaims(d, t, ai.reply);
  const flags = checkDraft({ draft: ai.reply, facts, thread, rule: `${pb.rule}\n${pb.example}`, proven: proven.claims, refundCents: proven.refundCents, allowedHosts: allowedHosts(s) });
  const first = actionFirst(pb.action_type, proven.types); if (first) flags.push(first);
  const said = `${inbound.length > 1 ? '' : (latest?.subject ?? '') + '\n'}${latest?.body ?? ''}`;        // a first email's subject counts too ("CHARGEBACK NOTICE")
  const why = escalateReason(said, inbound.length, { sentiment: ai.sentiment });
  const escalate = pb.mode === 'human' || !!why;
  if (opts.dry) return { status: escalate ? 'escalated' : 'pending', autoSent: false, flags, ai, facts };

  // (the event for this is written after the draft is stored)
  const sorted = () => event(d, s.id, t.id, 'ai', `Sorted as: ${pb.name}`, `${Math.round(ai.confidence * 100)}% sure${ai.summary ? ' · ' + ai.summary : ''}`);
  const o = facts.order;
  // Stored only if this email still needs an answer: the owner may have replied or skipped it while the AI was writing.
  const stored = await d.db.q(`update tickets set category = $2, sentiment = $3, confidence = $4, ai_draft = $5, draft_original = $5, draft_flags = $6::text::jsonb, draft_for_message = $7::uuid,
      suggested_action = $8, facts = $9::text::jsonb, facts_at = now(), order_verified = $10, order_number = $11, shopify_order_id = $12, product = $13, amount = $14, tracking_url = $15,
      urgent = $16, escalate_reason = $17, status = $18, coached = $19 or (coached and draft_for_message = $7::uuid) where id = $1 and status not in ('resolved','skipped')
      and not exists (select 1 from outbox o where o.send_key = 'reply:' || tickets.id::text || ':' || $7::uuid::text and o.status in ('sending','sent','unknown')) returning id`,
    [t.id, pb.id, ai.sentiment, ai.confidence, ai.reply, JSON.stringify(flags), messageId, pb.action_type, JSON.stringify({ ...facts, pinned: !!pinned }), facts.orderVerified,
      o?.name?.replace('#', '') ?? null, o?.legacyId ?? null, o?.product ?? null, o ? Number(o.total) : null, o?.trackingUrl ?? null,
      !!why, why ?? (pb.mode === 'human' ? `${pb.name} always goes to you` : null), escalate ? 'escalated' : 'pending', !!opts.instruction]);

  if (!stored.length) return nothing;
  await sorted();

  // ----- auto-send? Only when every single safety rule says yes. -----
  // An email that talks about a refund, a cancel or a charge never auto-sends, whatever type the AI filed it under.
  const touchy = NEVER_AUTO.has(quickCategory(said, [...NEVER_AUTO, 'product_q']) ?? '');
  let auto = false;
  if (opts.allowAuto !== false && pb.mode === 'auto' && !neverAuto(pb) && !touchy && !escalate && flags.length === 0 && ai.confidence >= AUTO_MIN_CONFIDENCE && t.source === 'mail') {
    const ready = await autoReady(d, s.id, pb.id);
    const [caps] = await d.db.q<Any>(`select (select paused from stores where id = $1) as paused,          -- pressed while this draft was being written?
        (select count(*) from messages m where m.store_id = $1 and m.direction = 'out' and m.sent_by = 'ai' and m.created_at >= now() - interval '24 hours')::int as store_today,
        (select count(*) from messages m where m.ticket_id = $2 and m.direction = 'out' and m.sent_by = 'ai' and m.created_at >= now() - interval '24 hours')::int as thread_today`, [s.id, t.id]);
    if (ready.ready && !caps.paused && caps.store_today < s.auto_daily_cap && caps.thread_today < s.thread_daily_cap) {
      try { await sendReply(d, { ticketId: t.id, text: ai.reply, sentBy: 'ai', userId: null }); auto = true; }
      catch (e) { await event(d, s.id, t.id, 'error', 'Auto-send did not go out. The draft is waiting for you', String((e as Error).message).slice(0, 200)); }
    }
  }
  if (!auto) {
    await event(d, s.id, t.id, escalate ? 'escalated' : 'draft', escalate ? `Needs you: ${why ?? pb.name}` : (blocked(flags) ? 'Draft ready. An action is needed before it can be sent' : 'Draft ready for approval'), `${name} · ${pb.name}`);
    if (why) await alertOwner(d, s, `Urgent email needs you (${why.toLowerCase()}).`, t.id);
  }
  return { status: auto ? 'resolved' : escalate ? 'escalated' : 'pending', autoSent: auto, flags, ai, facts };
}
