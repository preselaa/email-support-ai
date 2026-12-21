// Shopify Admin API for one store.
// New apps (made in the Dev Dashboard) have no fixed token: you exchange Client ID + Secret for one (client credentials grant).
// Older "legacy custom apps" have a fixed Admin API token. Both work here.
const VER = Deno.env.get('SHOPIFY_API_VERSION') ?? '2026-07';

// deno-lint-ignore no-explicit-any
type Any = any;
export type Order = { id: string; legacyId: string; name: string; total: string; product: string; fulfillment: string; trackingUrl: string | null; trackingNumber: string | null; address: string };
type Cfg = { domain: string; clientId: string; clientSecret: string; adminToken: string };
const tokenCache = new Map<string, { token: string; exp: number }>();

export class Shopify {
  constructor(private c: Cfg) {}
  get ready() { return !!(this.c.domain && (this.c.adminToken || (this.c.clientId && this.c.clientSecret))); }

  private async token(): Promise<string> {
    if (!this.ready) throw new Error('Shopify is not connected for this store.');
    if (this.c.adminToken) return this.c.adminToken;
    const hit = tokenCache.get(this.c.domain);
    if (hit && hit.exp > Date.now() + 60_000) return hit.token;
    const r = await fetch(`https://${this.c.domain}/admin/oauth/access_token`, {
      method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
      body: new URLSearchParams({ client_id: this.c.clientId, client_secret: this.c.clientSecret, grant_type: 'client_credentials' }),
    });
    const j = await r.json().catch(() => ({}));
    if (!r.ok || !j.access_token) throw new Error(`Shopify would not give a token (${r.status}). Check the Client ID/Secret and that the app is installed on this store. ${JSON.stringify(j).slice(0, 200)}`);
    tokenCache.set(this.c.domain, { token: j.access_token, exp: Date.now() + (j.expires_in ?? 3600) * 1000 });
    return j.access_token;
  }

  private async rest(path: string, init: RequestInit = {}): Promise<Any> {
    const r = await fetch(`https://${this.c.domain}/admin/api/${VER}/${path}`, { ...init, headers: { 'X-Shopify-Access-Token': await this.token(), 'Content-Type': 'application/json', ...(init.headers ?? {}) } });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(`Shopify ${r.status}: ${JSON.stringify(j.errors ?? j).slice(0, 300)}`);
    return j;
  }
  private async gql(query: string, variables: Record<string, unknown> = {}): Promise<Any> {
    const j = await this.rest('graphql.json', { method: 'POST', body: JSON.stringify({ query, variables }) });
    if (j.errors) throw new Error('Shopify: ' + JSON.stringify(j.errors).slice(0, 300));
    return j.data;
  }

  async ping(): Promise<string> {
    const d = await this.gql('{ shop { name myshopifyDomain } }');
    return `Connected to "${d.shop.name}" (${d.shop.myshopifyDomain}).`;
  }

  async findOrder(orderNumber: string | null, email: string): Promise<Order | null> {
    if (!this.ready) return null;
    const q = orderNumber ? `name:${orderNumber.replace('#', '')}` : `email:${email}`;
    const d = await this.gql(`query($q:String!){ orders(first:1, query:$q, sortKey:CREATED_AT, reverse:true){ nodes{
      id legacyResourceId name displayFulfillmentStatus totalPriceSet{shopMoney{amount}}
      lineItems(first:3){nodes{title}} shippingAddress{address1 city provinceCode zip}
      fulfillments(first:1){trackingInfo{number url}} } } }`, { q });
    const o = d.orders.nodes[0]; if (!o) return null;
    const tr = o.fulfillments?.[0]?.trackingInfo?.[0];
    return { id: o.id, legacyId: String(o.legacyResourceId), name: o.name, total: o.totalPriceSet.shopMoney.amount, product: o.lineItems.nodes.map((l: { title: string }) => l.title).join(', '),
      fulfillment: o.displayFulfillmentStatus, trackingUrl: tr?.url ?? null, trackingNumber: tr?.number ?? null,
      address: o.shippingAddress ? `${o.shippingAddress.address1}, ${o.shippingAddress.city} ${o.shippingAddress.provinceCode} ${o.shippingAddress.zip}` : '' };
  }

  // Full refund of an order. Test on a throwaway order first.
  async refundOrder(legacyOrderId: string, note = 'Refund via Support AI') {
    const ord = await this.rest(`orders/${legacyOrderId}.json?fields=line_items`);
    const items = ord.order.line_items.map((l: { id: number; quantity: number }) => ({ line_item_id: l.id, quantity: l.quantity, restock_type: 'no_restock' }));
    const calc = await this.rest(`orders/${legacyOrderId}/refunds/calculate.json`, { method: 'POST', body: JSON.stringify({ refund: { shipping: { full_refund: true }, refund_line_items: items } }) });
    const transactions = (calc.refund?.transactions ?? []).map((t: { parent_id: number; amount: string; gateway: string }) => ({ parent_id: t.parent_id, amount: t.amount, kind: 'refund', gateway: t.gateway }));
    return (await this.rest(`orders/${legacyOrderId}/refunds.json`, { method: 'POST', body: JSON.stringify({ refund: { notify: true, note, shipping: { full_refund: true }, refund_line_items: items, transactions } }) })).refund;
  }

  async updateAddress(orderGid: string, a: { address1: string; city: string; provinceCode: string; zip: string; countryCode?: string }) {
    const d = await this.gql(`mutation($input:OrderInput!){ orderUpdate(input:$input){ userErrors{message} } }`, { input: { id: orderGid, shippingAddress: { ...a, countryCode: a.countryCode ?? 'US' } } });
    if (d.orderUpdate.userErrors.length) throw new Error(d.orderUpdate.userErrors[0].message);
  }
}
