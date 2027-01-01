// Shopify Admin API for one store. Used for order FACTS and address changes only.
// Money is never given back here: the payments are taken by Reign, so a Shopify refund would not reach the customer (bug 1).
import type { Any, OrderFacts } from './types.ts';

type Cfg = { domain: string; clientId: string; clientSecret: string; adminToken: string };
const tokenCache = new Map<string, { token: string; exp: number }>();

const ORDER_FIELDS = `id legacyResourceId name email createdAt displayFulfillmentStatus paymentGatewayNames
  customer{ email } totalPriceSet{shopMoney{amount currencyCode}}
  lineItems(first:10){nodes{title quantity originalUnitPriceSet{shopMoney{amount}}}}
  shippingAddress{address1 address2 city provinceCode zip countryCodeV2}
  fulfillments(first:3){trackingInfo{number url company}}`;

export class Shopify {
  constructor(private c: Cfg, private f: typeof fetch, private version = '2026-07', private now: () => Date = () => new Date()) {}
  get ready() { return !!(this.c.domain && (this.c.adminToken || (this.c.clientId && this.c.clientSecret))); }

  private async token(): Promise<string> {
    if (!this.ready) throw new Error('Shopify is not connected for this store.');
    if (this.c.adminToken) return this.c.adminToken;
    const hit = tokenCache.get(this.c.domain + this.c.clientId);
    if (hit && hit.exp > this.now().getTime() + 60_000) return hit.token;
    const r = await this.f(`https://${this.c.domain}/admin/oauth/access_token`, {
      method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
      body: new URLSearchParams({ client_id: this.c.clientId, client_secret: this.c.clientSecret, grant_type: 'client_credentials' }),
    });
    const j = await r.json().catch(() => ({}));
    if (!r.ok || !j.access_token) throw new Error(`Shopify would not give a token (${r.status}). Check the Client ID and Secret, and that the app is installed on this store.`);
    tokenCache.set(this.c.domain + this.c.clientId, { token: j.access_token, exp: this.now().getTime() + (j.expires_in ?? 3600) * 1000 });
    return j.access_token;
  }

  private async gql(query: string, variables: Record<string, unknown> = {}): Promise<Any> {
    const r = await this.f(`https://${this.c.domain}/admin/api/${this.version}/graphql.json`, {
      method: 'POST', headers: { 'X-Shopify-Access-Token': await this.token(), 'Content-Type': 'application/json' }, body: JSON.stringify({ query, variables }),
    });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(`Shopify ${r.status}: ${JSON.stringify(j.errors ?? j).slice(0, 200)}`);
    if (j.errors && /not approved to access/i.test(JSON.stringify(j.errors))) throw new Error('Shopify is not letting this app read orders (not approved to access). In the Shopify app open Settings, then Protected customer data access, and turn it on.');
    if (j.errors) throw new Error('Shopify: ' + JSON.stringify(j.errors).slice(0, 200));
    return j.data;
  }

  async ping(): Promise<string> {
    const d = await this.gql('{ shop { name myshopifyDomain } }');
    return `Connected to "${d.shop.name}" (${d.shop.myshopifyDomain}).`;
  }

  /** Being connected is not enough: Shopify can still refuse to show orders. */
  async pingOrders(): Promise<string> {
    await this.gql(`{ orders(first:1){ nodes{ ${ORDER_FIELDS} } } }`);
    return 'It can read orders.';
  }

  private map(o: Any): OrderFacts {
    const tr = (o.fulfillments ?? []).flatMap((f: Any) => f.trackingInfo ?? [])[0];
    const a = o.shippingAddress;
    return {
      source: 'shopify', id: o.id, legacyId: String(o.legacyResourceId), name: o.name,
      email: String(o.email ?? o.customer?.email ?? '').toLowerCase(), createdAt: o.createdAt ?? null,
      total: o.totalPriceSet.shopMoney.amount, currency: o.totalPriceSet.shopMoney.currencyCode ?? 'USD',
      product: o.lineItems.nodes.map((l: Any) => l.title).join(', '),
      items: o.lineItems.nodes.map((l: Any) => ({ title: l.title, quantity: l.quantity, price: l.originalUnitPriceSet?.shopMoney?.amount ?? '0' })),
      fulfillment: o.displayFulfillmentStatus, trackingUrl: tr?.url ?? null, trackingNumber: tr?.number ?? null, carrier: tr?.company ?? null,
      address: a ? [a.address1, a.address2, `${a.city} ${a.provinceCode ?? ''} ${a.zip ?? ''}`.trim()].filter(Boolean).join(', ') : '',
      gateways: o.paymentGatewayNames ?? [],
    };
  }

  /** Orders with this exact order number (there can be zero or one; the caller still checks whose it is). */
  async ordersByNumber(num: string): Promise<OrderFacts[]> {
    if (!this.ready) return [];
    const n = num.replace(/[^0-9A-Za-z]/g, '');
    if (!n) return [];
    const d = await this.gql(`query($q:String!){ orders(first:5, query:$q, sortKey:CREATED_AT, reverse:true){ nodes{ ${ORDER_FIELDS} } } }`, { q: `name:#${n}` });
    return (d.orders.nodes as Any[]).map((o) => this.map(o)).filter((o) => o.name.replace(/\D/g, '') === n.replace(/\D/g, ''));
  }

  /** The newest orders placed with this email address. */
  async ordersByEmail(email: string, first = 5): Promise<OrderFacts[]> {
    if (!this.ready || !email) return [];
    const d = await this.gql(`query($q:String!,$n:Int!){ orders(first:$n, query:$q, sortKey:CREATED_AT, reverse:true){ nodes{ ${ORDER_FIELDS} } } }`, { q: `email:"${email.replace(/"/g, '')}"`, n: first });
    return (d.orders.nodes as Any[]).map((o) => this.map(o)).filter((o) => o.email === email.toLowerCase());
  }

  async updateAddress(orderGid: string, a: { address1: string; address2?: string; city: string; provinceCode: string; zip: string; countryCode?: string }) {
    // Read who and which country it ships to first, and send that along: only the street part is meant to change.
    const now = (await this.gql(`query($id:ID!){ order(id:$id){ shippingAddress{ firstName lastName company phone countryCodeV2 } } }`, { id: orderGid })).order?.shippingAddress ?? {};
    const keep = Object.fromEntries(['firstName', 'lastName', 'company', 'phone'].filter((k) => now[k]).map((k) => [k, now[k]]));
    const d = await this.gql(`mutation($input:OrderInput!){ orderUpdate(input:$input){ order{ shippingAddress{ address1 city zip } } userErrors{message} } }`, { input: { id: orderGid, shippingAddress: { ...keep, ...a, countryCode: a.countryCode ?? now.countryCodeV2 ?? 'US' } } });
    if (d.orderUpdate.userErrors.length) throw new Error(d.orderUpdate.userErrors[0].message);
    return d.orderUpdate.order?.shippingAddress ?? null;
  }
}
