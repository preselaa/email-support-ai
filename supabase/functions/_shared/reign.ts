// Reign (the checkout + CRM that actually takes the payments and runs the memberships).
// Built from Reign's public API description (https://docs.reign.com/v1.json), read on Dec 30, 2026. See docs/REIGN-API-NOTES.md.
//   live:    https://api.reign.com          keys start reign_live_
//   sandbox: https://api.reign-sandbox.com  keys start reign_test_
// Rules this file follows:
//   * Every change carries an Idempotency-Key. A retry reuses the SAME key, so nothing can run twice.
//   * OUTCOME_UNKNOWN (and timeouts) are never retried blindly. The caller checks the order or membership first.
//   * A cancel always names the exact membership id. Leaving the list out would cancel all of them.
import type { Any, Charge, Membership, Money, ReignFacts } from './types.ts';

export const REIGN_LIVE = 'https://api.reign.com';
export const REIGN_SANDBOX = 'https://api.reign-sandbox.com';
/** Reign's own advice: 999 "Manual" for a cancel the shopper asked for. (888 is for Reign's own cancellation form.) */
export const CANCEL_REASON_CUSTOMER_REQUEST = 999;

export class ReignError extends Error {
  constructor(public status: number, public code: string, message: string, public requestId: string | null = null, public retryAfterSec: number | null = null) { super(message); }
  /** true = we cannot know whether it happened. Check before doing anything else. */
  get unsure() { return ['OUTCOME_UNKNOWN', 'UPSTREAM_TIMEOUT', 'UPSTREAM_ERROR', 'INTERNAL', 'IDEMPOTENCY_IN_FLIGHT', 'NETWORK'].includes(this.code) || (this.status >= 500 && this.code !== 'UNAVAILABLE'); }
}

const PLAIN: Record<string, string> = {
  INVALID_API_KEY: 'Reign did not accept the API key. Make a new key in Reign (Developers → API Keys) and paste it on the Connect page.',
  UNAUTHENTICATED: 'Reign did not accept the API key. Paste it again on the Connect page.',
  INSUFFICIENT_SCOPE: 'This Reign key is missing a permission. It needs read, refunds and subscriptions ticked.',
  REFUND_PERMISSION_OFF: 'Refunds are switched off for this key in Reign. A Reign admin has to turn the refund permission on in the API Keys tab.',
  REFUND_CAP_EXCEEDED: "Reign's daily refund limit for this key was reached. Try again tomorrow, or refund this one inside Reign.",
  RATE_LIMITED: 'Reign is asking us to slow down. Try again in a minute.',
  NOT_FOUND: 'Reign could not find that order or customer.',
  FORBIDDEN: 'This Reign key cannot see that store.',
  CONFLICT: 'Reign says this does not fit the current state (it may already be done). Reload and check.',
  OUTCOME_UNKNOWN: 'Reign could not confirm whether it went through.',
  UPSTREAM_TIMEOUT: 'Reign timed out and could not confirm whether it went through.',
  UPSTREAM_ERROR: 'Reign had an error and could not confirm whether it went through.',
  IDEMPOTENCY_IN_FLIGHT: 'Reign is still working on this exact request.',
  NETWORK: 'Reign could not be reached, so it is not known whether it went through.',
};

/** Reign counts in New York calendar days, and one request may cover at most 365 days. */
export function totalsRange(range: string, now: Date): { from: string; to: string } {
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
  const back = (n: number) => new Date(Date.parse(today + 'T12:00:00Z') - n * 86_400_000).toISOString().slice(0, 10);
  if (range === 'yesterday') return { from: back(1), to: back(1) };
  return { from: back(range === 'week' ? 6 : range === 'month' ? 29 : range === 'all' ? 365 : 0), to: today };
}

const cents = (m: Any): number => (m && typeof m.amount === 'number' ? m.amount : 0);

export class Reign {
  readonly base: string;
  constructor(private key: string, private f: typeof fetch, base?: string) {
    this.base = base ?? (key.startsWith('reign_test_') ? REIGN_SANDBOX : REIGN_LIVE);
  }
  get ready() { return !!this.key; }
  get sandbox() { return this.key.startsWith('reign_test_'); }

  private async call(method: 'GET' | 'POST', path: string, o: { body?: unknown; idempotencyKey?: string } = {}): Promise<Any> {
    if (!this.key) throw new ReignError(0, 'NOT_CONNECTED', 'Reign is not connected for this store.');
    if (method === 'POST' && !o.idempotencyKey) throw new Error('Refusing to send a change to Reign without an Idempotency-Key.');
    let r: Response;
    try {
      r = await this.f(this.base + path, {
        method, headers: { Authorization: `Bearer ${this.key}`, Accept: 'application/json', ...(o.body ? { 'Content-Type': 'application/json' } : {}), ...(o.idempotencyKey ? { 'Idempotency-Key': o.idempotencyKey } : {}) },
        body: o.body ? JSON.stringify(o.body) : undefined,
      });
    } catch (e) {
      throw new ReignError(0, 'NETWORK', PLAIN.NETWORK + ` (${String((e as Error)?.message ?? e).slice(0, 80)})`);
    }
    const text = await r.text();
    let j: Any = null; try { j = text ? JSON.parse(text) : null; } catch { /* not JSON */ }
    if (r.ok) return j;
    const code = String(j?.code ?? (r.status >= 500 ? 'INTERNAL' : 'HTTP_' + r.status));
    const ra = Number(r.headers.get('Retry-After')); 
    throw new ReignError(r.status, code, PLAIN[code] ?? `Reign said: ${String(j?.detail ?? j?.title ?? r.status).slice(0, 200)}`, j?.requestId ?? null, Number.isFinite(ra) && ra > 0 ? ra : null);
  }

  private async list(path: string, maxPages = 3): Promise<Any[]> {
    const out: Any[] = []; let token: string | undefined;
    for (let i = 0; i < maxPages; i++) {
      const j = await this.call('GET', path + (token ? `${path.includes('?') ? '&' : '?'}pageToken=${encodeURIComponent(token)}` : ''));
      out.push(...(j?.data ?? []));
      token = j?.nextPageToken; if (!token) break;
    }
    return out;
  }

  /** Read-only test. Says which permissions the key has, and whether it is a sandbox key. */
  async me(): Promise<{ name: string; scopes: string[]; mode: string }> {
    const j = await this.call('GET', '/v1/me');
    return { name: j?.name ?? '', scopes: j?.scopes ?? [], mode: j?.mode ?? (this.sandbox ? 'test' : 'live') };
  }
  async ping(): Promise<string> {
    const m = await this.me();
    if (m.scopes.includes('write')) throw new Error('This key has the wide "write" permission. For safety, make a new key with only read ticked.');
    if (!m.scopes.includes('read')) throw new Error('Connected, but the key is missing: read. Make a new key with read ticked.');
    const can = [m.scopes.includes('refunds') ? 'refund' : '', m.scopes.includes('subscriptions') ? 'cancel memberships' : ''].filter(Boolean).join(' and ');
    return `Connected to Reign (${m.mode === 'test' ? 'SANDBOX, no real money' : 'live'}). ${can ? `This key can ${can}, only when you press the button.` : 'Read only: this key cannot refund or cancel anything.'}`;
  }

  /** Reign's own totals for those days: money refunded and subscriptions cancelled, everywhere (not only through emails). */
  async totals(from: string, to: string): Promise<{ refundCents: number; cancelled: number }> {
    const q = `?from=${from}&to=${to}`;
    const [r, s] = await Promise.all([this.call('GET', '/v1/dashboard/refunds' + q), this.call('GET', '/v1/dashboard/subscribers' + q)]);
    return { refundCents: cents(r?.totalRefundAmount), cancelled: Number(s?.cancelledSubscriptions ?? 0) };
  }

  /** The customer with exactly this email (Reign's search is "contains", so it is filtered again here). */
  async findCustomer(email: string): Promise<Any | null> {
    const e = email.trim().toLowerCase(); if (!e) return null;
    // short addresses match many others ("n@gmail.com"), so keep paging until the exact one turns up
    let token: string | undefined;
    for (let page = 0; page < 10; page++) {
      const j = await this.call('GET', `/v1/customers?pageSize=500&email=${encodeURIComponent(e)}${token ? `&pageToken=${encodeURIComponent(token)}` : ''}`);
      const hit = (j?.data ?? []).find((c: Any) => String(c.email ?? '').toLowerCase() === e);
      if (hit) return hit;
      token = j?.nextPageToken; if (!token) return null;
    }
    throw new ReignError(0, 'TOO_MANY', 'Too many customers in Reign match this address to be sure. Look this one up inside Reign.');
  }

  mapCharge(o: Any): Charge {
    const total = o.total as Money | null;
    // Reign records a same-day refund as a "void". For the customer it is the same: the money went back.
    const back = cents(o.refundedAmount) + cents(o.voidedAmount), refunded: Money | null = back ? { amount: back, currency: o.refundedAmount?.currency ?? o.voidedAmount?.currency ?? total?.currency ?? 'USD' } : null;
    const sameCurrency = !total || [o.refundedAmount, o.voidedAmount, o.canceledAmount].every((m: Any) => !m || !m.amount || m.currency === total.currency);
    const left = total && sameCurrency ? Math.max(0, cents(total) - cents(o.refundedAmount) - cents(o.voidedAmount) - cents(o.canceledAmount)) : 0;
    // Reign lists planned and failed charges next to paid ones, with no "paid" field. Paid ones have a Shopify order number (checked on real orders, Jan 1, 2027).
    const proof = o.shopifyOrderNumber != null || back > 0 || !!o.chargedBack;
    const state = proof ? 'paid' as const : o.createdAt && Date.parse(o.createdAt) > Date.now() ? 'scheduled' as const : 'not_confirmed' as const;
    return { orderId: o.id, createdAt: o.createdAt ?? null, total, refunded, refundable: o.chargedBack || state !== 'paid' ? 0 : left, state,
      isMembership: !!o.subscriptionId, billingCycle: o.billingCycle ?? null, shopifyOrderNumber: o.shopifyOrderNumber != null ? String(o.shopifyOrderNumber) : null, chargedBack: !!o.chargedBack };
  }

  /** The states in which a membership still charges the customer. ("salvage" = active, the last charge failed and is being tried again.) */
  static live(status: string | null) { return !['canceled', 'never_enrolled', 'never_approved'].includes(status ?? ''); }

  async order(orderId: string): Promise<Charge> { return this.mapCharge(await this.call('GET', `/v1/orders/${encodeURIComponent(orderId)}`)); }

  async memberships(customerId: string): Promise<Membership[]> {
    const rows = await this.list(`/v1/customers/${encodeURIComponent(customerId)}/subscriptions?pageSize=100`, 1);
    return rows.map((s) => ({ id: s.id, status: s.status ?? null, price: s.price ?? null, nextBillingAt: s.nextBillingAt ?? null, startedAt: s.startedAt ?? null, canceledAt: s.canceledAt ?? null, billingFrequency: s.billingFrequency ?? null }));
  }

  /** Everything the reply and the action buttons need about one customer. Read-only. */
  async facts(email: string): Promise<ReignFacts | null> {
    const c = await this.findCustomer(email);
    if (!c) return null;
    const [subs, orders] = await Promise.all([this.memberships(c.id), this.list(`/v1/customers/${encodeURIComponent(c.id)}/orders?pageSize=100`, 2)]);
    const charges = orders.map((o) => this.mapCharge(o)).sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
    return { customerId: c.id, subscriptionStatus: c.subscriptionStatus ?? null, memberships: subs, charges,
      disputes: charges.filter((x) => x.chargedBack).map((x) => ({ id: x.orderId, status: 'charged back', amount: x.total, receivedDate: null })) };
  }

  /** Give money back on one order. amountCents must already be checked against what is left to refund. */
  async refund(orderId: string, amount: Money, reason: string, idempotencyKey: string): Promise<{ id: string | null; outcome: 'refunded' | 'voided' | 'pending' | null; amount: Money; warnings: string[] }> {
    const j = await this.call('POST', `/v1/orders/${encodeURIComponent(orderId)}/refund`, { idempotencyKey, body: { amount, reason: reason.slice(0, 500) } });
    return { id: j?.id ?? null, outcome: j?.outcome ?? null, amount: j?.amount ?? amount, warnings: j?.warnings ?? [] };
  }

  /** Cancel exactly one membership. */
  async cancel(customerId: string, subscriptionId: string, idempotencyKey: string): Promise<{ canceled: boolean; reason: string | null }> {
    if (!subscriptionId) throw new Error('Refusing to cancel without an exact membership id (leaving it out would cancel all of them).');
    const j = await this.call('POST', `/v1/customers/${encodeURIComponent(customerId)}/subscriptions/cancel`, { idempotencyKey, body: { reasonCode: CANCEL_REASON_CUSTOMER_REQUEST, subscriptionIds: [subscriptionId] } });
    const ok = (j?.canceled ?? []).some((x: Any) => x.subscriptionId === subscriptionId);
    const not = (j?.notUpdated ?? []).find((x: Any) => x.subscriptionId === subscriptionId || x.subscriptionId == null);
    return { canceled: ok, reason: ok ? null : (not?.reason ?? 'Reign did not cancel it.') };
  }
}
