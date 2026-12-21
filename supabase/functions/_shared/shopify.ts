// Shopify Admin API: order lookup, refund, address change.
const STORE = Deno.env.get('SHOPIFY_STORE') ?? '';        // e.g. jz0znt-h1.myshopify.com
const TOKEN = Deno.env.get('SHOPIFY_ADMIN_TOKEN') ?? '';  // custom app Admin API token
const VER = '2025-01';

// deno-lint-ignore no-explicit-any
async function gql(query: string, variables: Record<string, unknown> = {}): Promise<any> {
  if (!STORE || !TOKEN) throw new Error('Set SHOPIFY_STORE and SHOPIFY_ADMIN_TOKEN secrets');
  const r = await fetch(`https://${STORE}/admin/api/${VER}/graphql.json`, { method: 'POST', headers: { 'X-Shopify-Access-Token': TOKEN, 'Content-Type': 'application/json' }, body: JSON.stringify({ query, variables }) });
  const j = await r.json(); if (j.errors) throw new Error('Shopify: ' + JSON.stringify(j.errors)); return j.data;
}

export type Order = { id: string; legacyId: string; name: string; total: string; product: string; fulfillment: string; trackingUrl: string | null; trackingNumber: string | null; address: string };

export async function findOrder(orderNumber: string | null, email: string): Promise<Order | null> {
  if (!STORE || !TOKEN) return null;
  const q = orderNumber ? `name:${orderNumber.replace('#', '')}` : `email:${email}`;
  const d = await gql(`query($q:String!){ orders(first:1, query:$q, sortKey:CREATED_AT, reverse:true){ nodes{
    id legacyResourceId name displayFulfillmentStatus totalPriceSet{shopMoney{amount}}
    lineItems(first:3){nodes{title}} shippingAddress{address1 city provinceCode zip}
    fulfillments(first:1){trackingInfo{number url}} } } }`, { q });
  const o = d.orders.nodes[0]; if (!o) return null;
  const tr = o.fulfillments?.[0]?.trackingInfo?.[0];
  return { id: o.id, legacyId: String(o.legacyResourceId), name: o.name, total: o.totalPriceSet.shopMoney.amount, product: o.lineItems.nodes.map((l: { title: string }) => l.title).join(', '),
    fulfillment: o.displayFulfillmentStatus, trackingUrl: tr?.url ?? null, trackingNumber: tr?.number ?? null,
    address: o.shippingAddress ? `${o.shippingAddress.address1}, ${o.shippingAddress.city} ${o.shippingAddress.provinceCode} ${o.shippingAddress.zip}` : '' };
}

// Full refund of an order (REST: calculate, then create)
export async function refundOrder(legacyOrderId: string, note = 'Refund via Presela Support AI') {
  const base = `https://${STORE}/admin/api/${VER}/orders/${legacyOrderId}/refunds`;
  const h = { 'X-Shopify-Access-Token': TOKEN, 'Content-Type': 'application/json' };
  const ord = await (await fetch(`https://${STORE}/admin/api/${VER}/orders/${legacyOrderId}.json?fields=line_items`, { headers: h })).json();
  const items = ord.order.line_items.map((l: { id: number; quantity: number }) => ({ line_item_id: l.id, quantity: l.quantity, restock_type: 'no_restock' }));
  const calc = await (await fetch(`${base}/calculate.json`, { method: 'POST', headers: h, body: JSON.stringify({ refund: { shipping: { full_refund: true }, refund_line_items: items } }) })).json();
  const transactions = (calc.refund?.transactions ?? []).map((t: { parent_id: number; amount: string; gateway: string }) => ({ parent_id: t.parent_id, amount: t.amount, kind: 'refund', gateway: t.gateway }));
  const r = await fetch(`${base}.json`, { method: 'POST', headers: h, body: JSON.stringify({ refund: { notify: true, note, shipping: { full_refund: true }, refund_line_items: items, transactions } }) });
  const j = await r.json(); if (!r.ok) throw new Error('Refund failed: ' + JSON.stringify(j.errors ?? j)); return j.refund;
}

export async function updateAddress(orderGid: string, a: { address1: string; city: string; provinceCode: string; zip: string; countryCode?: string }) {
  const d = await gql(`mutation($input:OrderInput!){ orderUpdate(input:$input){ userErrors{message} } }`, { input: { id: orderGid, shippingAddress: { ...a, countryCode: a.countryCode ?? 'US' } } });
  if (d.orderUpdate.userErrors.length) throw new Error(d.orderUpdate.userErrors[0].message);
}
