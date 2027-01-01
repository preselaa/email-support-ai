// Looks up the order (Shopify) and membership (Reign) of a saved thread again. Read only: nothing is changed in either.
import type { Any, Deps } from './types.ts';
import { loadCreds } from './creds.ts';
import { gatherFacts } from './facts.ts';
import { errText } from './util.ts';

export async function refreshFacts(d: Deps, ticketId: string): Promise<Any | null> {
  const [t] = await d.db.q<Any>('select t.*, c.email as customer_email from tickets t join customers c on c.id = t.customer_id where t.id = $1', [ticketId]);
  if (!t) return null;
  const inbound = await d.db.q<Any>(`select body from messages where ticket_id = $1 and direction = 'in' order by created_at desc, id desc`, [ticketId]);
  const pinned = t.order_verified && t.facts?.pinned ? t.facts.order : null;
  const facts = { ...(await gatherFacts(d, await loadCreds(d, t.store_id), t.customer_id, t.reply_to_email || t.customer_email, [...inbound.map((m) => m.body), t.subject].join('\n'), pinned)), pinned: !!pinned };
  const o = facts.order;
  await d.db.q(`update tickets set facts = $2::text::jsonb, facts_at = now(), order_verified = $3, order_number = $4, shopify_order_id = $5, product = $6, amount = $7, tracking_url = $8 where id = $1`,
    [t.id, JSON.stringify(facts), facts.orderVerified, o?.name?.replace('#', '') ?? null, o?.legacyId ?? null, o?.product ?? null, o ? Number(o.total) : null, o?.trackingUrl ?? null]);
  return facts;
}

/** A few per round: threads that were never looked up (answered in the mail app), or that Shopify blocked half an hour ago or more. */
export async function refreshOld(d: Deps, storeId?: string) {
  const rows = await d.db.q<Any>(`select t.id from tickets t join stores s on s.id = t.store_id and s.active
    where t.status in ('resolved','pending','escalated') and t.created_at > now() - interval '30 days'
      and (t.facts_at is null or (t.facts_at < now() - interval '30 minutes' and (t.facts is null or (t.facts->>'ordersBlocked') = 'true')))
      and exists (select 1 from store_credentials k where k.store_id = t.store_id and k.service in ('shopify','reign')) ${storeId ? 'and t.store_id = $1' : ''}
    order by t.created_at desc limit 3`, storeId ? [storeId] : []);
  for (const r of rows) {
    try { await refreshFacts(d, r.id); }
    catch (e) { console.error('lookup:', errText(e)); await d.db.q('update tickets set facts_at = now() where id = $1', [r.id]); }
  }
}
