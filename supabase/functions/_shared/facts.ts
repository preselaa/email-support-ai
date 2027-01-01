// Steps 3 and 4: find the customer by EMAIL ADDRESS, then their order (Shopify) and membership (Reign).
// Bug 7: an order number alone proves nothing. The order's email must match the person asking, or nothing private is shared.
import type { Deps, Facts, OrderFacts, ReignFacts, Any } from './types.ts';
import type { Creds } from './creds.ts';
import { Shopify } from './shopify.ts';
import { Reign, ReignError } from './reign.ts';
import { findOrderNumbers } from './orders.ts';

export const shopifyFor = (d: Deps, c: Creds) => new Shopify(c.shopify, d.fetch, d.env('SHOPIFY_API_VERSION') ?? '2026-07', d.now);
export const reignFor = (d: Deps, c: Creds) => new Reign(c.reign.key, d.fetch, d.env('REIGN_API_URL') || undefined);

export async function findOrder(shopify: Shopify, customerEmail: string, text: string): Promise<{ order: OrderFacts | null; mismatch: boolean }> {
  if (!shopify.ready) return { order: null, mismatch: false };
  const email = customerEmail.toLowerCase();
  const guess = findOrderNumbers(text);
  let mismatch = false;
  for (const [list, strong] of [[guess.strong, true], [guess.weak, false]] as const) {
    for (const n of list.slice(0, 4)) {
      const found = await shopify.ordersByNumber(n);
      const mine = found.find((o) => o.email === email);
      if (mine) return { order: mine, mismatch: false };
      if (found.length && strong) mismatch = true;       // that order exists, but it belongs to a different email address
    }
  }
  // fall back to the email address: their newest order
  const byEmail = await shopify.ordersByEmail(email, 5);
  return { order: byEmail[0] ?? null, mismatch: mismatch && !byEmail.length };
}

export async function gatherFacts(d: Deps, creds: Creds, customerId: string, customerEmail: string, text: string, pinnedOrder: OrderFacts | null = null): Promise<Facts> {
  let order = pinnedOrder, mismatch = false, ordersBlocked = false;
  const shop = shopifyFor(d, creds);
  try {
    if (pinnedOrder) {        // an order the owner linked by hand is read again too, so its shipping status is never out of date
      if (shop.ready) order = (await shop.ordersByNumber(pinnedOrder.name)).find((o) => o.id === pinnedOrder.id) ?? pinnedOrder;
    } else ({ order, mismatch } = await findOrder(shop, customerEmail, text));
  } catch (e) {
    // Shopify refusing this app will not fix itself by retrying: write the reply without order details. Other errors are retried.
    if (!/not approved to access|ACCESS_DENIED|access denied/i.test(String((e as Error).message))) throw e;
    ordersBlocked = true;
  }
  let membership: ReignFacts | null = null;
  const reign = reignFor(d, creds);
  if (reign.ready) {
    try { membership = await reign.facts(customerEmail); }
    catch (e) { if (!(e instanceof ReignError) || !['NOT_FOUND', 'FORBIDDEN'].includes(e.code)) throw e; }
  }
  const past = await d.db.q<Any>(`select type, status, amount_cents, coalesce(confirmed_at, created_at) as at from actions where store_id = $1 and customer_id = $2 and status in ('done','done_manual') order by created_at desc limit 20`, [creds.store.id, customerId]);
  return {
    customerEmail, order, orderVerified: !!order, orderMismatch: mismatch, ordersBlocked, membership,
    pastActions: past.map((a) => ({ type: a.type, status: a.status, amountCents: a.amount_cents, at: new Date(a.at).toISOString() })),
  };
}
