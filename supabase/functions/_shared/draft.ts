// Steps 3 to 6 for one saved email: match the thread, look up facts, let the AI sort it and write a draft, check the draft with plain code.
import type { Deps, Any, Facts, Flag } from './types.ts';
import { loadCreds, type Creds } from './creds.ts';
import { gatherFacts } from './facts.ts';
import { analyze, AIError, type AIResult } from './ai.ts';
import { checkDraft, escalateReason, ACTION_PROVES, blocked, type Claim } from './guard.ts';
import { event, alertOwner } from './util.ts';
import { sendReply } from './send.ts';

// Types that can never send on their own: refunds, cancels, charge questions and chargebacks. Plus anything that has an action.
const NEVER_AUTO = new Set(['refund', 'multi_refund', 'cancel_vip', 'unknown_charge', 'never_signed_up', 'chargeback']);
export const neverAuto = (pb: Any) => NEVER_AUTO.has(pb.id) || !!pb.action_type || pb.mode === 'human';
export const AUTO_MIN_REVIEWED = 50, AUTO_MIN_UNCHANGED = 0.9, AUTO_MIN_CONFIDENCE = 0.8;

export class Wait extends Error { constructor(public reason: 'paused' | 'no_ai_key' | 'ai_limit') { super(reason); } }

export async function autoReady(d: Pick<Deps, 'db'>, storeId: string, category: string): Promise<{ reviewed: number; unchanged: number; ready: boolean }> {
  const [r] = await d.db.q<Any>('select reviewed, unchanged from auto_readiness where store_id = $1 and category = $2', [storeId, category]);
  const reviewed = r?.reviewed ?? 0, unchanged = r?.unchanged ?? 0;
  return { reviewed, unchanged, ready: reviewed >= AUTO_MIN_REVIEWED && unchanged / reviewed >= AUTO_MIN_UNCHANGED };
}

export async function provenClaims(d: Pick<Deps, 'db'>, storeId: string, customerId: string): Promise<{ claims: Claim[]; types: string[] }> {
  const rows = await d.db.q<{ type: string }>(`select distinct type from actions where store_id = $1 and customer_id = $2 and status in ('done','done_manual')`, [storeId, customerId]);
  return { types: rows.map((r) => r.type), claims: [...new Set(rows.flatMap((r) => ACTION_PROVES[r.type] ?? []))] };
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
export async function draftFor(d: Deps, ticketId: string, messageId: string, opts: { dry?: boolean; playbookOverride?: Any; allowAuto?: boolean } = {}): Promise<DraftOutcome> {
  const [t] = await d.db.q<Any>('select t.*, c.email as customer_email, c.name as customer_name from tickets t join customers c on c.id = t.customer_id where t.id = $1', [ticketId]);
  if (!t) throw new Error('Thread not found');
  const creds: Creds = await loadCreds(d, t.store_id);
  const s = creds.store;
  const msgs = await d.db.q<Any>(`select id, direction, body, created_at from messages where ticket_id = $1 order by created_at, id`, [ticketId]);
  const inbound = msgs.filter((m) => m.direction === 'in');
  const latest = inbound[inbound.length - 1];
  // A newer email from the customer arrived: that email's own job writes the draft, with the whole thread.
  if (!opts.dry && latest && latest.id !== messageId) return { status: 'superseded', autoSent: false, flags: [], ai: null, facts: null };

  if (!opts.dry) {
    if (s.paused) throw new Wait('paused');
    if (!creds.aiKey) throw new Wait('no_ai_key');
    if ((await monthCost(d, s.id)) >= Number(s.ai_monthly_limit_usd)) throw new Wait('ai_limit');
  } else if (!creds.aiKey) throw new Error('No AI key is set for this store.');

  const name = t.customer_name || t.customer_email;
  const customerEmail = t.reply_to_email || t.customer_email;
  const customerText = [t.subject, ...inbound.map((m) => m.body)].join('\n');
  const pinned = t.order_verified && t.facts?.pinned ? t.facts.order : null;
  const facts = await gatherFacts(d, creds, t.customer_id, customerEmail, customerText, pinned);
  if (!opts.dry && facts.order) await event(d, s.id, t.id, 'lookup', `Found order ${facts.order.name}`, `${facts.order.product} · $${facts.order.total} · ${facts.order.fulfillment}`);

  let playbook = await d.db.q<Any>('select * from playbook where store_id = $1 order by sort, id', [s.id]);
  if (opts.playbookOverride) playbook = playbook.map((p) => (p.id === opts.playbookOverride.id ? { ...p, ...opts.playbookOverride } : p));
  const examples = await d.db.q<Any>('select category, customer_text, reply_text from playbook_examples where store_id = $1 order by created_at desc limit 12', [s.id]);
  const proven = await provenClaims(d, s.id, t.customer_id);

  const ai = await analyze(d, {
    key: creds.aiKey, storeName: s.name, signature: s.signature, tone: s.tone, membershipName: s.membership_name ?? 'membership',
    thread: msgs.map((m) => ({ from: m.direction === 'in' ? 'customer' as const : 'store' as const, text: m.body, at: new Date(m.created_at).toISOString().slice(0, 10) })),
    customerName: name, facts, playbook, examples, doneActions: proven.types,
  }).catch(async (e) => {
    if (e instanceof AIError && (e.usage.input || e.usage.output) && !opts.dry) await d.db.q('insert into ai_usage (store_id, ticket_id, model, input_tokens, output_tokens, cost_usd) values ($1, $2, $3, $4, $5, 0)', [s.id, t.id, 'failed', e.usage.input, e.usage.output]);
    throw e;
  });
  await d.db.q('insert into ai_usage (store_id, ticket_id, model, input_tokens, output_tokens, cost_usd) values ($1, $2, $3, $4, $5, $6)', [s.id, opts.dry ? null : t.id, ai.usage.model, ai.usage.input, ai.usage.output, ai.usage.costUsd]);

  const pb = playbook.find((p) => p.id === ai.category) ?? playbook.find((p) => p.id === 'product_q') ?? playbook[0];
  const thread = msgs.map((m) => m.body).join('\n') + '\n' + t.subject;
  const flags = checkDraft({ draft: ai.reply, facts, thread, rule: `${pb.rule}\n${pb.example}`, proven: proven.claims, allowedHosts: allowedHosts(s) });
  const why = escalateReason(latest?.body ?? '', inbound.length, { sentiment: ai.sentiment });
  const escalate = pb.mode === 'human' || !!why;
  if (opts.dry) return { status: escalate ? 'escalated' : 'pending', autoSent: false, flags, ai, facts };

  await event(d, s.id, t.id, 'ai', `Sorted as: ${pb.name}`, `${Math.round(ai.confidence * 100)}% sure${ai.summary ? ' · ' + ai.summary : ''}`);
  const o = facts.order;
  await d.db.q(`update tickets set category = $2, sentiment = $3, confidence = $4, ai_draft = $5, draft_original = $5, draft_flags = $6::text::jsonb, draft_for_message = $7,
      suggested_action = $8, facts = $9::text::jsonb, order_verified = $10, order_number = $11, shopify_order_id = $12, product = $13, amount = $14, tracking_url = $15,
      urgent = $16, escalate_reason = $17, status = $18 where id = $1`,
    [t.id, pb.id, ai.sentiment, ai.confidence, ai.reply, JSON.stringify(flags), messageId, pb.action_type, JSON.stringify({ ...facts, pinned: !!pinned }), facts.orderVerified,
      o?.name?.replace('#', '') ?? null, o?.legacyId ?? null, o?.product ?? null, o ? Number(o.total) : null, o?.trackingUrl ?? null,
      !!why, why ?? (pb.mode === 'human' ? `${pb.name} always goes to you` : null), escalate ? 'escalated' : 'pending']);

  // ----- auto-send? Only when every single safety rule says yes. -----
  let auto = false;
  if (opts.allowAuto !== false && pb.mode === 'auto' && !neverAuto(pb) && !escalate && flags.length === 0 && ai.confidence >= AUTO_MIN_CONFIDENCE && t.source === 'mail') {
    const ready = await autoReady(d, s.id, pb.id);
    const [caps] = await d.db.q<Any>(`select
        (select count(*) from messages m where m.store_id = $1 and m.direction = 'out' and m.sent_by = 'ai' and m.created_at >= now() - interval '24 hours')::int as store_today,
        (select count(*) from messages m where m.ticket_id = $2 and m.direction = 'out' and m.sent_by = 'ai' and m.created_at >= now() - interval '24 hours')::int as thread_today`, [s.id, t.id]);
    if (ready.ready && caps.store_today < s.auto_daily_cap && caps.thread_today < s.thread_daily_cap) {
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
