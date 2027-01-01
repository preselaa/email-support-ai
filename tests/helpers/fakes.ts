// Fake versions of email, Reign, Shopify and the AI. The app's real client code talks to these over a fake fetch,
// so the real request-building and answer-reading code is what gets tested. No real service is ever contacted.
import type { Deps, MailPlug, InEmail, OutMail, FetchResult, Db, Caller, FileStore } from '../../supabase/functions/_shared/types.ts';
import { seal } from '../../supabase/functions/_shared/crypto.ts';

// deno-lint-ignore-file no-explicit-any
type Any = any;
const json = (body: unknown, status = 200, headers: Record<string, string> = {}) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', ...headers } });

// ---------------- Mail ----------------
export class FakeMail implements MailPlug {
  inbox: InEmail[] = [];
  sent: OutMail[] = [];
  failFetch = 0; failSend = 0; sendError = 'SMTP 550 mailbox unavailable';
  afterSend: (() => void) | null = null;     // lets a test "crash" right after the email left
  fetchCalls = 0;
  deliver(...e: InEmail[]) { this.inbox.push(...e); }
  test() { return Promise.resolve('Fake inbox works.'); }
  startCursor() { return Promise.resolve({ pos: 0 }); }
  fetchNew(cursor: Any, limit: number): Promise<FetchResult> {
    this.fetchCalls++;
    if (this.failFetch > 0) { this.failFetch--; return Promise.reject(new Error('IMAP connection dropped')); }
    const pos = cursor?.pos ?? 0;
    const emails = this.inbox.slice(pos, pos + limit);
    return Promise.resolve({ emails, cursor: { pos: pos + emails.length }, more: pos + emails.length < this.inbox.length });
  }
  fetchThread() { return Promise.resolve([]); }
  send(m: OutMail) {
    if (this.failSend > 0) { this.failSend--; return Promise.reject(new Error(this.sendError)); }
    this.sent.push(m);
    if (this.afterSend) this.afterSend();
    return Promise.resolve({ providerMessageId: m.messageId });
  }
  disconnect() { return Promise.resolve(); }
}

// ---------------- AI ----------------
export class FakeAI {
  calls = 0; busy = 0; cutOff = 0; garbage = 0; lastBody: Any = null;
  reply: (ctx: { text: string; facts: Any; system: string }) => { category: string; confidence?: number; sentiment?: string; reply: string; summary?: string } =
    () => ({ category: 'product_q', confidence: 0.95, reply: 'Hi there,\n\nThanks for reaching out! Happy to help.\n\nPresela Support' });
  handle(_url: string, init: RequestInit): Response {
    this.calls++;
    if (_url.includes('/v1/models')) return json({ data: [] });
    if (this.busy > 0) { this.busy--; return json({ type: 'error', error: { type: 'overloaded_error' } }, 529); }
    const body = JSON.parse(String(init.body)); this.lastBody = body;
    const usage = { input_tokens: 1200, output_tokens: 150 };
    if (this.cutOff > 0) { this.cutOff--; return json({ stop_reason: 'max_tokens', content: [{ type: 'text', text: '{"category": "trac' }], usage }); }
    if (this.garbage > 0) { this.garbage--; return json({ stop_reason: 'end_turn', content: [{ type: 'text', text: 'Sure! Here is the reply...' }], usage }); }
    const user = String(body.messages[0].content);
    const facts = JSON.parse(user.match(/<facts>\n([\s\S]*?)\n<\/facts>/)?.[1] ?? '{}');
    const out = this.reply({ text: user.match(/<thread>([\s\S]*)<\/thread>/)?.[1] ?? '', facts, system: body.system });
    return json({ stop_reason: 'end_turn', content: [{ type: 'thinking', thinking: '' }, { type: 'text', text: JSON.stringify({ confidence: 0.95, sentiment: 'neutral', summary: 'Customer email', ...out }) }], usage });
  }
}

// ---------------- Shopify ----------------
export class FakeShopify {
  orders: Any[] = []; calls = 0; down = 0; addressUpdates: Any[] = [];
  add(o: { name: string; email: string; total?: string; product?: string; fulfilled?: boolean; createdAt?: string; tracking?: string | null; id?: string }) {
    const id = o.id ?? String(9000 + this.orders.length);
    this.orders.push({ id: `gid://shopify/Order/${id}`, legacyResourceId: id, name: o.name, email: o.email, createdAt: o.createdAt ?? '2026-12-03T15:00:00Z', displayFulfillmentStatus: o.fulfilled === false ? 'UNFULFILLED' : 'FULFILLED',
      paymentGatewayNames: ['manual'], customer: { email: o.email }, totalPriceSet: { shopMoney: { amount: o.total ?? '24.95', currencyCode: 'USD' } },
      lineItems: { nodes: [{ title: o.product ?? 'Magnetic Pickup Tool', quantity: 1, originalUnitPriceSet: { shopMoney: { amount: '14.95' } } }] },
      shippingAddress: { address1: '12 Oak St', address2: null, city: 'Tampa', provinceCode: 'FL', zip: '33602', countryCodeV2: 'US' },
      fulfillments: o.tracking === null || o.fulfilled === false ? [] : [{ trackingInfo: [{ number: 'YT123', url: o.tracking ?? 'https://track.example/YT123', company: 'Yanwen' }] }] });
  }
  handle(_url: string, init: RequestInit): Response {
    this.calls++;
    if (this.down > 0) { this.down--; return json({ errors: 'Service unavailable' }, 503); }
    const body = JSON.parse(String(init.body ?? '{}'));
    const q: string = body.query ?? '';
    if (q.includes('shop {')) return json({ data: { shop: { name: 'Fake Store', myshopifyDomain: 'fake.myshopify.com' } } });
    if (q.includes('order(id:$id)')) { const o = this.orders.find((x) => x.id === body.variables.id); return json({ data: { order: o ? { shippingAddress: o.shippingAddress } : null } }); }
    if (q.includes('orderUpdate')) { this.addressUpdates.push(body.variables.input); return json({ data: { orderUpdate: { order: { shippingAddress: body.variables.input.shippingAddress }, userErrors: [] } } }); }
    const search: string = body.variables?.q ?? '';
    let nodes: Any[] = [];
    const byName = search.match(/^name:#?(.+)$/), byEmail = search.match(/^email:"?([^"]+)"?$/);
    if (byName) nodes = this.orders.filter((o) => o.name.replace(/\D/g, '') === byName[1].replace(/\D/g, ''));
    if (byEmail) nodes = this.orders.filter((o) => o.email === byEmail[1].toLowerCase()).reverse();
    return json({ data: { orders: { nodes } } });
  }
}

// ---------------- Reign ----------------
export class FakeReign {
  customers: Any[] = []; orders: Any[] = []; subs: Any[] = [];
  seenKeys = new Map<string, { body: string; answer: Any; status: number }>();
  refundsMade: { orderId: string; amount: number; key: string }[] = []; cancelsMade: { subscriptionId: string; key: string }[] = [];
  posts = 0;
  // knobs for unhappy paths
  unknownButDone = 0;     // answer OUTCOME_UNKNOWN, but the change DID happen
  unknownNotDone = 0;     // answer OUTCOME_UNKNOWN, and nothing happened
  capExceeded = false; scopes = ['read', 'refunds', 'subscriptions']; mode = 'test';
  private n = 0;
  private id(p: string) { return `${p}_${String(++this.n).padStart(26, 'a')}`; }
  addCustomer(email: string) { const c = { id: this.id('cus'), object: 'customer', email, firstName: 'Dana', lastName: 'Lee', subscriptionStatus: 'never_enrolled' }; this.customers.push(c); return c; }
  addOrder(customerId: string, o: { total: number; createdAt?: string; subscriptionId?: string | null; shopifyOrderNumber?: string | null; refunded?: number; billingCycle?: number; chargedBack?: boolean }) {
    const ord = { id: this.id('ord'), object: 'order', customerId, total: { amount: o.total, currency: 'USD' }, refundedAmount: { amount: o.refunded ?? 0, currency: 'USD' }, voidedAmount: null, canceledAmount: null,
      createdAt: o.createdAt ?? '2026-12-13T15:00:00Z', subscriptionId: o.subscriptionId ?? null, shopifyOrderNumber: o.shopifyOrderNumber === undefined ? '#5001' : o.shopifyOrderNumber, billingCycle: o.billingCycle ?? null, chargedBack: !!o.chargedBack };
    this.orders.push(ord); return ord;
  }
  addSub(customerId: string, price = 3999) { const s = { id: this.id('sub'), object: 'subscription', customerId, status: 'active', price: { amount: price, currency: 'USD' }, nextBillingAt: '2027-01-10T15:00:00Z', startedAt: '2026-12-13T15:00:00Z', canceledAt: null, billingFrequency: '28 days' }; this.subs.push(s);
    const c = this.customers.find((x) => x.id === customerId); if (c) c.subscriptionStatus = 'active'; return s; }

  private problem(status: number, code: string, headers: Record<string, string> = {}) { return json({ type: 'about:blank', title: code, status, detail: code, instance: '/x', code, requestId: 'req_test' }, status, headers); }

  handle(url: string, init: RequestInit): Response {
    const u = new URL(url), method = init.method ?? 'GET';
    const auth = (init.headers as Record<string, string>)?.Authorization ?? '';
    if (!/^Bearer reign_(test|live)_/.test(auth)) return this.problem(401, 'INVALID_API_KEY');
    if (method === 'GET') {
      if (u.pathname === '/v1/me') return json({ object: 'api_key', id: 'key_1', name: 'Support AI', scopes: this.scopes, rateTier: 'standard', mode: this.mode });
      if (u.pathname === '/v1/customers') { const e = (u.searchParams.get('email') ?? '').toLowerCase(); return json({ object: 'list', data: this.customers.filter((c) => c.email.toLowerCase().includes(e)) }); }
      let m = u.pathname.match(/^\/v1\/customers\/([^/]+)\/subscriptions$/); if (m) return json({ object: 'list', data: this.subs.filter((s) => s.customerId === m![1]) });
      m = u.pathname.match(/^\/v1\/customers\/([^/]+)\/orders$/); if (m) return json({ object: 'list', data: this.orders.filter((o) => o.customerId === m![1]) });
      m = u.pathname.match(/^\/v1\/orders\/([^/]+)$/); if (m) { const o = this.orders.find((x) => x.id === m![1]); return o ? json(o) : this.problem(404, 'NOT_FOUND'); }
      return this.problem(404, 'NOT_FOUND');
    }
    // ---- changes ----
    this.posts++;
    const key = (init.headers as Record<string, string>)?.['Idempotency-Key'];
    if (!key) return this.problem(400, 'IDEMPOTENCY_KEY_REQUIRED');
    const bodyText = String(init.body ?? '');
    const seen = this.seenKeys.get(key);
    if (seen) return seen.body === bodyText ? json(seen.answer, seen.status, { 'Idempotent-Replayed': 'true' }) : this.problem(422, 'IDEMPOTENCY_KEY_REUSED');
    const body = JSON.parse(bodyText || '{}');
    const finish = (answer: Any, status = 200) => { this.seenKeys.set(key, { body: bodyText, answer, status }); return json(answer, status); };

    let m = u.pathname.match(/^\/v1\/orders\/([^/]+)\/refund$/);
    if (m) {
      if (!this.scopes.includes('refunds')) return this.problem(403, 'INSUFFICIENT_SCOPE');
      if (this.capExceeded) return this.problem(429, 'REFUND_CAP_EXCEEDED');
      const o = this.orders.find((x) => x.id === m![1]); if (!o) return this.problem(404, 'NOT_FOUND');
      if (!body.reason) return this.problem(400, 'INVALID_ARGUMENT');
      const left = o.total.amount - o.refundedAmount.amount;
      if (!body.amount || body.amount.amount < 1 || body.amount.amount > left) return this.problem(400, 'INVALID_ARGUMENT');
      if (this.unknownNotDone > 0) { this.unknownNotDone--; return this.problem(504, 'OUTCOME_UNKNOWN'); }
      o.refundedAmount.amount += body.amount.amount;
      this.refundsMade.push({ orderId: o.id, amount: body.amount.amount, key });
      const answer = { object: 'refund', id: this.id('rfd'), orderId: o.id, amount: body.amount, outcome: 'refunded', warnings: ['shopify_not_updated'], createdAt: '2026-12-30T12:00:00Z' };
      this.seenKeys.set(key, { body: bodyText, answer, status: 200 });
      if (this.unknownButDone > 0) { this.unknownButDone--; return this.problem(502, 'OUTCOME_UNKNOWN'); }
      return json(answer);
    }
    m = u.pathname.match(/^\/v1\/customers\/([^/]+)\/subscriptions\/cancel$/);
    if (m) {
      if (!this.scopes.includes('subscriptions')) return this.problem(403, 'INSUFFICIENT_SCOPE');
      if (body.reasonCode == null || body.reasonCode < 2) return this.problem(400, 'INVALID_ARGUMENT');
      // exactly like the real thing: with no list, EVERY membership of the customer is cancelled
      const targets = this.subs.filter((s) => s.customerId === m![1] && (!body.subscriptionIds || body.subscriptionIds.includes(s.id)));
      if (this.unknownNotDone > 0) { this.unknownNotDone--; return this.problem(504, 'OUTCOME_UNKNOWN'); }
      const canceled: Any[] = [], notUpdated: Any[] = [];
      for (const s of targets) { if (s.status === 'canceled') notUpdated.push({ subscriptionId: s.id, reason: 'No active subscription order' }); else { s.status = 'canceled'; s.canceledAt = '2026-12-30T12:00:00Z'; canceled.push({ subscriptionId: s.id, effectiveDate: '2026-12-30' }); this.cancelsMade.push({ subscriptionId: s.id, key }); } }
      if (!canceled.length) return this.problem(409, 'CONFLICT');
      const answer = { object: 'subscription_action', action: 'cancel', customerId: m[1], canceled, notUpdated };
      this.seenKeys.set(key, { body: bodyText, answer, status: 200 });
      if (this.unknownButDone > 0) { this.unknownButDone--; return this.problem(502, 'OUTCOME_UNKNOWN'); }
      return json(answer);
    }
    return finish({ error: 'unknown path' }, 404);
  }
}

// ---------------- everything wired together ----------------
export type World = { deps: Deps; mail: FakeMail; ai: FakeAI; shopify: FakeShopify; reign: FakeReign; files: Map<string, Uint8Array>; alerts: string[]; users: Map<string, Caller>; env: Record<string, string>; clock: { now: Date }; requests: string[]; routes: ((url: string, init: RequestInit) => Response | Promise<Response> | null)[] };

export function makeWorld(db: Db, over: Partial<Record<string, string>> = {}): World {
  const mail = new FakeMail(), ai = new FakeAI(), shopify = new FakeShopify(), reign = new FakeReign();
  const files = new Map<string, Uint8Array>(), alerts: string[] = [], users = new Map<string, Caller>(), requests: string[] = [], routes: World['routes'] = [];
  const env: Record<string, string> = { KEYS_ENCRYPTION_KEY: 'test-master-key-0123456789abcdef0123456789', WORKER_SECRET: 'worker-secret-for-tests-0123456789', APP_URL: 'https://app.example/', SUPABASE_URL: 'https://proj.supabase.co', GOOGLE_CLIENT_ID: 'g-id', GOOGLE_CLIENT_SECRET: 'g-secret', MICROSOFT_CLIENT_ID: 'm-id', MICROSOFT_CLIENT_SECRET: 'm-secret', ...over } as Record<string, string>;
  const clock = { now: new Date('2026-12-30T17:00:00Z') };
  const fakeFetch = ((input: Any, init: RequestInit = {}) => {
    const url = String(typeof input === 'string' ? input : input.url);
    requests.push(`${init.method ?? 'GET'} ${url}`);
    try {
      for (const r of routes) { const hit = r(url, init); if (hit) return Promise.resolve(hit); }
      if (url.startsWith('https://api.anthropic.com/')) return Promise.resolve(ai.handle(url, init));
      if (url.includes('.myshopify.com/')) return Promise.resolve(shopify.handle(url, init));
      if (url.startsWith('https://api.reign-sandbox.com/') || url.startsWith('https://api.reign.com/')) return Promise.resolve(reign.handle(url, init));
      if (url.startsWith('https://ntfy.sh/')) { alerts.push(String(init.body)); return Promise.resolve(new Response('ok')); }
    } catch (e) { return Promise.reject(e); }
    return Promise.reject(new Error(`Test tried to reach a real address: ${url}`));
  }) as typeof fetch;
  const fileStore: FileStore = {
    put: (p, b) => { files.set(p, b); return Promise.resolve(); },
    signedUrl: (p) => Promise.resolve(`https://files.example/${p}?sig=1`),
    remove: (ps) => { ps.forEach((p) => files.delete(p)); return Promise.resolve(); },
  };
  const deps: Deps = { db, fetch: fakeFetch, now: () => clock.now, env: (k) => env[k], files: fileStore, sleep: () => Promise.resolve(), mail: () => mail, verifyUser: (b) => Promise.resolve(users.get(b) ?? null), inviteUser: () => Promise.resolve() };
  return { deps, mail, ai, shopify, reign, files, alerts, users, env, clock, requests, routes };
}

/** Gives a store a connected fake inbox, Shopify, Reign (sandbox key) and AI key. */
export async function connectAll(w: World, storeId: string, o: { inbox?: string | null; ai?: boolean; reign?: boolean; shopify?: boolean } = {}) {
  const m = w.env.KEYS_ENCRYPTION_KEY, db = w.deps.db;
  if (o.shopify !== false) { await db.q(`update stores set shopify_domain = coalesce(shopify_domain, 'fake.myshopify.com') where id = $1`, [storeId]); await db.q(`insert into store_credentials (store_id, service, secret_enc) values ($1, 'shopify', $2) on conflict (store_id, service) do update set secret_enc = excluded.secret_enc`, [storeId, await seal(m, { adminToken: 'shpat_test' })]); }
  if (o.reign !== false) await db.q(`insert into store_credentials (store_id, service, secret_enc) values ($1, 'reign', $2) on conflict (store_id, service) do update set secret_enc = excluded.secret_enc`, [storeId, await seal(m, { key: 'reign_test_abc123' })]);
  if (o.ai !== false) await db.q(`insert into store_credentials (store_id, service, secret_enc) values ($1, 'ai', $2) on conflict (store_id, service) do update set secret_enc = excluded.secret_enc`, [storeId, await seal(m, { key: 'sk-ant-test' })]);
  if (o.inbox === null) return null;
  const [c] = await db.q<{ id: string }>(`insert into mail_connections (store_id, provider, email, config, secret_enc) values ($1, 'imap', $2, '{}'::jsonb, $3) returning id`, [storeId, o.inbox ?? 'test-inbox@example.com', await seal(m, { password: 'app-pass' })]);
  return c.id;
}
