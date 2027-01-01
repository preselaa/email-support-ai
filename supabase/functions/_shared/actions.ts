// Refunds, cancels, replacements and address changes. They ONLY happen when the owner clicks.
//   * Money goes back through Reign (it took the payment). Shopify is never used to refund (bug 1).
//   * "Done" is only shown after Reign's answer was read back. "Not sure" is its own state and is never retried blindly.
//   * Actions belong to the order or membership, not to an email, so a new reply cannot bring the button back (bug 16).
//   * A manual job stays "To do" until the owner ticks it off (bug 3).
//   * Everything is written to a log that cannot be edited.
import type { Deps, Any, Charge } from './types.ts';
import { loadCreds } from './creds.ts';
import { reignFor, shopifyFor } from './facts.ts';
import { Reign, ReignError } from './reign.ts';
import { event, bad, errText, HttpError, usd } from './util.ts';

const STALE_MIN = 5;             // an action "running" for longer than this: its server stopped half-way
const RETRY_WINDOW_H = 23;       // Reign remembers an Idempotency-Key for 24 hours. After that a "retry" would be a brand new request.

async function log(d: Deps, a: { id: string; store_id: string; ticket_id: string | null }, ev: string, detail: Any, actor: string | null) {
  await d.db.q('insert into action_log (store_id, action_id, ticket_id, event, detail, actor) values ($1, $2, $3, $4, $5::text::jsonb, $6)', [a.store_id, a.id, a.ticket_id, ev, JSON.stringify(detail ?? {}), actor]);
}
async function setStatus(d: Deps, id: string, status: string, o: { note?: string | null; ref?: string | null; detail?: Any } = {}) {
  const [a] = await d.db.q<Any>(`update actions set status = $2, note = coalesce($3, note), provider_ref = coalesce($4, provider_ref), detail = coalesce(detail, '{}'::jsonb) || $5::text::jsonb,
    confirmed_at = case when $2 in ('done','done_manual') then now() else confirmed_at end, updated_at = now() where id = $1 returning *`, [id, status, o.note ?? null, o.ref ?? null, JSON.stringify(o.detail ?? {})]);
  return a;
}
async function ctx(d: Deps, ticketId: string) {
  const [t] = await d.db.q<Any>('select t.*, c.email as customer_email, c.name as customer_name from tickets t join customers c on c.id = t.customer_id where t.id = $1', [ticketId]);
  if (!t) throw new HttpError(404, 'Thread not found');
  const creds = await loadCreds(d, t.store_id);
  return { t, creds, email: (t.reply_to_email || t.customer_email) as string, who: (t.customer_name || t.customer_email) as string };
}
/** An action whose server stopped half-way is "not sure", not "running" for ever. */
export async function settleStale(d: Deps) {
  const rows = await d.db.q<Any>(`update actions set status = 'unknown', updated_at = now(), note = 'The app stopped while this was running. It is NOT known whether it went through. Press Check.' where status = 'running' and updated_at < now() - ($1 || ' minutes')::interval returning *`, [String(STALE_MIN)]);
  for (const a of rows) { await log(d, a, 'unknown', { why: 'the app stopped half-way' }, null); await event(d, a.store_id, a.ticket_id, 'error', 'Not sure if an action went through', 'Open Needs You and press Check.'); }
}
const publicAction = (a: Any) => a && ({ id: a.id, type: a.type, status: a.status, target_key: a.target_key, amount_cents: a.amount_cents, currency: a.currency, note: a.note, provider_ref: a.provider_ref, created_at: a.created_at, confirmed_at: a.confirmed_at, ticket_id: a.ticket_id,
  can_retry: ['unknown', 'failed'].includes(a.status) && Date.now() - new Date(a.created_at).getTime() < RETRY_WINDOW_H * 3600_000 && !!a.detail?.reign_order_id || (['unknown', 'failed'].includes(a.status) && !!a.detail?.subscription_id && Date.now() - new Date(a.created_at).getTime() < RETRY_WINDOW_H * 3600_000) });

/** Everything the Actions box shows: fresh charges and memberships from Reign, with the exact amount that can still be refunded. */
export async function actionPreview(d: Deps, ticketId: string) {
  await settleStale(d);
  const { t, creds, email } = await ctx(d, ticketId);
  const reign = reignFor(d, creds);
  let membership = null, reignError: string | null = null;
  if (reign.ready) { try { membership = await reign.facts(email); } catch (e) { reignError = errText(e); } }
  const actions = await d.db.q<Any>('select * from actions where store_id = $1 and customer_id = $2 order by created_at desc limit 50', [t.store_id, t.customer_id]);
  return {
    customer_email: email, suggested: t.suggested_action, order: t.order_verified ? t.facts?.order ?? null : null,
    reign: { connected: reign.ready, sandbox: reign.sandbox, error: reignError, canRefund: may(creds, 'refunds'), canCancel: may(creds, 'subscriptions') }, shopify: { connected: shopifyFor(d, creds).ready },
    membership, actions: actions.map(publicAction),
  };
}

// A key without the permission can never move money or cancel. Reign refuses it too; this stops before even asking.
const may = (creds: Any, scope: string) => !creds.reign.scopes || creds.reign.scopes.includes(scope);

async function start(d: Deps, t: Any, type: string, targetKey: string, fields: { amount?: number; currency?: string; detail?: Any; status?: string; note?: string }, userId: string | null, again: boolean | string = false): Promise<{ action: Any; fresh: boolean }> {
  const [live] = await d.db.q<Any>(`select * from actions where store_id = $1 and target_key = $2 and status in ('todo','running','unknown') limit 1`, [t.store_id, targetKey]);
  if (live) return { action: live, fresh: false };
  if (again !== true) {
    // again = the id of the finished action the owner was looking at when they asked for one more. If another one finished since, this is the same click twice.
    const [done] = await d.db.q<Any>(`select * from actions where store_id = $1 and target_key = $2 and status in ('done','done_manual') order by created_at desc, id desc limit 1`, [t.store_id, targetKey]);
    if (done && done.id !== again) return { action: done, fresh: false };
  }
  const [a] = await d.db.q<Any>(`insert into actions (store_id, ticket_id, customer_id, type, status, target_key, amount_cents, currency, detail, note, done_by)
    values ($1, $2, $3, $4, $5, $6, $7, $8, $9::text::jsonb, $10, $11) on conflict (store_id, target_key) where target_key is not null and status in ('todo','running','unknown') do nothing returning *`,
    [t.store_id, t.id, t.customer_id, type, fields.status ?? 'running', targetKey, fields.amount ?? null, fields.currency ?? null, JSON.stringify(fields.detail ?? {}), fields.note ?? null, userId]);
  if (!a) { const [other] = await d.db.q<Any>(`select * from actions where store_id = $1 and target_key = $2 and status in ('todo','running','unknown') limit 1`, [t.store_id, targetKey]); return { action: other, fresh: false }; }
  await log(d, a, 'requested', { type, target: targetKey, amount_cents: fields.amount ?? null }, userId);
  return { action: a, fresh: true };
}

function already(a: Any) {
  const said: Record<string, string> = { done: 'This was already done.', done_manual: 'This was already ticked off as done.', running: 'This is already running. Give it a moment.', unknown: 'An earlier try is still marked "not sure". Press Check on it first.', todo: 'This is already on the to-do list.' };
  return { ok: a.status === 'done' || a.status === 'done_manual', already: true, status: a.status, message: said[a.status] ?? 'Already requested.', action: publicAction(a) };
}

// ---------------- Refund (through Reign) ----------------
async function finishRefund(d: Deps, a: Any, creds: Any, userId: string | null, who: string) {
  const reign = reignFor(d, creds);
  const money = { amount: a.amount_cents, currency: a.currency };
  let res;
  try { res = await reign.refund(a.detail.reign_order_id, money, `Customer support refund (thread ${a.ticket_id})`, a.idempotency_key); }
  catch (e) { return failOrUnsure(d, a, e, userId, 'refund'); }
  await log(d, a, 'reign_answered', { refund_id: res.id, outcome: res.outcome, warnings: res.warnings }, userId);
  // read it back before showing "done"
  let after: Charge | null = null;
  try { after = await reign.order(a.detail.reign_order_id); } catch { /* handled below */ }
  if (!after) {
    const u = await setStatus(d, a.id, 'unknown', { ref: res.id, note: 'Reign accepted the refund, but the check right after did not go through. Press Check.' });
    await log(d, u, 'unknown', { why: 'read-back failed' }, userId);
    return { ok: false, status: 'unknown', message: u.note, action: publicAction(u) };
  }
  const moved = (after.refunded?.amount ?? 0) - (a.detail.refunded_before ?? 0) >= a.amount_cents;
  // "pending" = Reign took the refund, but the money has not settled and can still fail. No clear answer = not sure. Neither is "done".
  if (!moved && !['refunded', 'voided'].includes(res.outcome ?? '')) {
    const u = await setStatus(d, a.id, 'unknown', { ref: res.id, detail: { outcome: res.outcome }, note: res.outcome === 'pending' ? `Reign accepted this ${usd(a.amount_cents)} refund, but the money has not settled yet (this can take up to 14 days). Do not refund again. Press Check later to see if it landed.` : 'Reign answered, but did not say what happened. Press Check.' });
    await log(d, u, 'unknown', { why: res.outcome === 'pending' ? 'pending' : 'no outcome in the answer', refund_id: res.id }, userId);
    return { ok: false, status: 'unknown', message: u.note, action: publicAction(u) };
  }
  const shopifyNote = res.warnings.includes('shopify_not_updated') ? ' Reign did not update Shopify: mark the order refunded in Shopify yourself if you want them to match. Do NOT refund again.' : '';
  const note = `${usd(a.amount_cents)} refunded through Reign (${res.outcome}${res.id ? ', ' + res.id : ''}).${moved ? '' : " Reign's order total has not moved yet, which is normal when the bank settles late."}${shopifyNote}`;
  const done = await setStatus(d, a.id, 'done', { ref: res.id, note, detail: { outcome: res.outcome, refunded_after: after.refunded?.amount ?? 0, warnings: res.warnings } });
  await log(d, done, 'confirmed', { refund_id: res.id, outcome: res.outcome, refunded_after: after.refunded?.amount ?? 0, read_back_moved: moved }, userId);
  await event(d, a.store_id, a.ticket_id, 'action', `Refunded ${usd(a.amount_cents)} through Reign`, who);
  return { ok: true, status: 'done', message: note, action: publicAction(done) };
}

async function failOrUnsure(d: Deps, a: Any, e: unknown, userId: string | null, what: string) {
  const unsure = e instanceof ReignError ? e.unsure : true;       // anything unexpected counts as "not sure": the safe side
  const msg = errText(e);
  const u = await setStatus(d, a.id, unsure ? 'unknown' : 'failed', { note: unsure ? `${msg} It is NOT known whether the ${what} went through. Wait five minutes, then press Check. Do not do it again by hand before checking.` : msg, detail: { last_error_code: e instanceof ReignError ? e.code : 'ERROR' } });
  await log(d, u, unsure ? 'unknown' : 'failed', { code: e instanceof ReignError ? e.code : 'ERROR', status: e instanceof ReignError ? e.status : 0, request_id: e instanceof ReignError ? e.requestId : null, message: msg }, userId);
  await event(d, a.store_id, a.ticket_id, unsure ? 'error' : 'action', unsure ? `Not sure if the ${what} went through` : `The ${what} did not go through`, msg);
  return { ok: false, status: u.status, message: u.note, action: publicAction(u) };
}

export async function runRefund(d: Deps, i: { ticketId: string; reignOrderId: string; amountCents: number; userId: string | null; againAfter?: string | null }) {
  const { t, creds, email, who } = await ctx(d, i.ticketId);
  const reign = reignFor(d, creds);
  if (!reign.ready) throw bad('Reign is not connected, so the app cannot give money back. Refund inside Reign, then add it as a to-do and tick it off.');
  if (!may(creds, 'refunds')) throw bad('Your Reign key is read only, so the app cannot give money back. Refund inside Reign.');
  const facts = await reign.facts(email);
  const charge = facts?.charges.find((c) => c.orderId === i.reignOrderId);
  if (!charge) throw bad('That charge does not belong to this customer in Reign. Nothing was refunded.');
  if (charge.state !== 'paid') throw bad('Reign does not show that this charge was really paid, so there is nothing to refund. Check it inside Reign.');
  // a second click finds the first refund instead of complaining about the amount
  const [prior] = await d.db.q<Any>(`select * from actions where store_id = $1 and target_key = $2 and status in ('todo','running','unknown','done','done_manual') order by (status in ('todo','running','unknown')) desc, created_at desc, id desc limit 1`, [t.store_id, `refund:${charge.orderId}`]);
  if (prior && !(i.againAfter && prior.id === i.againAfter && ['done', 'done_manual'].includes(prior.status))) return { ...already(prior), refundable: charge.refundable };
  const amount = Math.round(Number(i.amountCents));
  if (!Number.isInteger(amount) || amount < 1) throw bad('Enter an amount above $0.');
  // never more than what was paid, minus past refunds
  if (amount > charge.refundable) throw bad(`The most that can still be refunded on this charge is ${usd(charge.refundable)} (paid ${usd(charge.total?.amount ?? 0)}, already refunded ${usd(charge.refunded?.amount ?? 0)}).`);
  if (charge.chargedBack) throw bad('This charge was already disputed with the bank. Do not refund it as well.');
  const { action, fresh } = await start(d, t, 'refund', `refund:${charge.orderId}`, { amount, currency: charge.total?.currency ?? 'USD', detail: { reign_order_id: charge.orderId, refunded_before: charge.refunded?.amount ?? 0, sandbox: reign.sandbox } }, i.userId, i.againAfter ?? false);
  if (!fresh) return already(action);
  return finishRefund(d, action, creds, i.userId, who);
}

// ---------------- Cancel one membership (through Reign) ----------------
async function finishCancel(d: Deps, a: Any, creds: Any, userId: string | null, who: string) {
  const reign = reignFor(d, creds);
  try { const r = await reign.cancel(a.detail.reign_customer_id, a.detail.subscription_id, a.idempotency_key); await log(d, a, 'reign_answered', r, userId); }
  catch (e) {
    // "CONFLICT" can simply mean it is already cancelled. The read-back below decides.
    if (!(e instanceof ReignError && e.code === 'CONFLICT')) return failOrUnsure(d, a, e, userId, 'cancel');
  }
  let status: string | null = null;
  try { status = (await reign.memberships(a.detail.reign_customer_id)).find((m) => m.id === a.detail.subscription_id)?.status ?? null; } catch { /* below */ }
  if (status !== 'canceled') {
    const u = await setStatus(d, a.id, 'unknown', { note: status ? `Reign still shows this membership as "${status}". Press Check in a few minutes.` : 'The check after cancelling did not go through. Press Check.' });
    await log(d, u, 'unknown', { read_back_status: status }, userId);
    return { ok: false, status: 'unknown', message: u.note, action: publicAction(u) };
  }
  const done = await setStatus(d, a.id, 'done', { ref: a.detail.subscription_id, note: 'Membership cancelled in Reign. Reign now shows it as cancelled, so there are no further charges.' });
  await log(d, done, 'confirmed', { read_back_status: 'canceled' }, userId);
  await event(d, a.store_id, a.ticket_id, 'action', 'Membership cancelled in Reign', who);
  return { ok: true, status: 'done', message: done.note, action: publicAction(done) };
}

export async function runCancel(d: Deps, i: { ticketId: string; subscriptionId: string; userId: string | null }) {
  const { t, creds, email, who } = await ctx(d, i.ticketId);
  const reign = reignFor(d, creds);
  if (!reign.ready) throw bad('Reign is not connected, so the app cannot cancel. Cancel inside Reign, then add it as a to-do and tick it off.');
  if (!may(creds, 'subscriptions')) throw bad('Your Reign key is read only, so the app cannot cancel. Cancel inside Reign.');
  if (!i.subscriptionId) throw bad('Pick which membership to cancel.');
  const facts = await reign.facts(email);
  const m = facts?.memberships.find((x) => x.id === i.subscriptionId);
  if (!facts || !m) throw bad('That membership does not belong to this customer in Reign. Nothing was cancelled.');
  if (m.status !== 'canceled' && !Reign.live(m.status)) throw bad(`Reign shows this membership as "${String(m.status).replace(/_/g, ' ')}": it is not active, so there is nothing to cancel.`);
  const { action, fresh } = await start(d, t, 'cancel_vip', `cancel:${m.id}`, { detail: { reign_customer_id: facts.customerId, subscription_id: m.id, status_before: m.status, sandbox: reign.sandbox } }, i.userId);
  if (!fresh) return already(action);
  if (m.status === 'canceled') {      // already cancelled in Reign: record the proof, send nothing
    const done = await setStatus(d, action.id, 'done', { ref: m.id, note: 'Reign already shows this membership as cancelled. Nothing needed to be sent.' });
    await log(d, done, 'confirmed', { read_back_status: 'canceled', already: true }, i.userId);
    return { ok: true, status: 'done', message: done.note, action: publicAction(done) };
  }
  return finishCancel(d, action, creds, i.userId, who);
}

// ---------------- "Not sure": check first, never just try again ----------------
export async function checkAction(d: Deps, actionId: string, userId: string | null) {
  const [a] = await d.db.q<Any>('select * from actions where id = $1', [actionId]);
  if (!a) throw new HttpError(404, 'Action not found');
  if (a.status !== 'unknown') return { ok: a.status === 'done', status: a.status, message: a.note, action: publicAction(a) };
  const creds = await loadCreds(d, a.store_id);
  const reign = reignFor(d, creds);
  await log(d, a, 'checked', {}, userId);
  if (a.type === 'refund') {
    const now = await reign.order(a.detail.reign_order_id);
    if ((now.refunded?.amount ?? 0) - (a.detail.refunded_before ?? 0) >= a.amount_cents) {
      const done = await setStatus(d, a.id, 'done', { note: `${usd(a.amount_cents)} refunded through Reign. Confirmed by reading the order back.`, detail: { refunded_after: now.refunded?.amount ?? 0 } });
      await log(d, done, 'confirmed', { refunded_after: now.refunded?.amount ?? 0, via: 'check' }, userId);
      return { ok: true, status: 'done', message: done.note, action: publicAction(done) };
    }
    return { ok: false, status: 'unknown', message: 'Reign does not show this refund yet. Banks can settle late, so this does not prove it failed. Check again later, or press "Try again (safe)": it reuses the same one-time key, so Reign cannot refund twice.', action: publicAction(a) };
  }
  if (a.type === 'cancel_vip') {
    const st = (await reign.memberships(a.detail.reign_customer_id)).find((m) => m.id === a.detail.subscription_id)?.status ?? null;
    if (st === 'canceled') {
      const done = await setStatus(d, a.id, 'done', { ref: a.detail.subscription_id, note: 'Membership cancelled in Reign. Confirmed by reading it back.' });
      await log(d, done, 'confirmed', { read_back_status: st, via: 'check' }, userId);
      return { ok: true, status: 'done', message: done.note, action: publicAction(done) };
    }
    return { ok: false, status: 'unknown', message: `Reign still shows this membership as "${st ?? 'unknown'}". You can press "Try again (safe)".`, action: publicAction(a) };
  }
  return { ok: false, status: a.status, message: 'The app cannot check this one. Look at the order in Shopify, then tick it off or dismiss it.', action: publicAction(a) };
}

/** Try again with the SAME one-time key. Only inside the window where Reign still remembers the key. */
export async function retryAction(d: Deps, actionId: string, userId: string | null) {
  const [a] = await d.db.q<Any>('select * from actions where id = $1', [actionId]);
  if (!a) throw new HttpError(404, 'Action not found');
  if (!['unknown', 'failed'].includes(a.status)) return already(a);
  if (d.now().getTime() - new Date(a.created_at).getTime() > RETRY_WINDOW_H * 3600_000) throw bad('This is more than 23 hours old, so trying again is no longer protected against running twice. Check it inside Reign, then tick it off or dismiss it.');
  // another try for the same charge is open, or went through since: this one must not run on top of it
  const [other] = await d.db.q<Any>(`select * from actions where store_id = $1 and target_key = $2 and id <> $3 and (status in ('todo','running','unknown') or (status in ('done','done_manual') and created_at >= $4)) order by created_at desc limit 1`, [a.store_id, a.target_key, a.id, new Date(a.created_at).toISOString()]);
  if (other) return already(other);
  if (!may(await loadCreds(d, a.store_id), a.type === 'refund' ? 'refunds' : 'subscriptions')) throw bad('Your Reign key is read only, so the app cannot send this again. Do it inside Reign.');
  const checked = a.status === 'unknown' ? await checkAction(d, actionId, userId) : null;
  if (checked?.ok) return checked;
  const [t] = await d.db.q<Any>('select t.*, c.email as customer_email, c.name as customer_name from tickets t join customers c on c.id = t.customer_id where t.id = $1', [a.ticket_id]);
  const creds = await loadCreds(d, a.store_id);
  const [claimed] = await d.db.q<Any>(`update actions set status = 'running', updated_at = now() where id = $1 and status in ('unknown','failed') returning *`, [a.id]);
  if (!claimed) return already(a);
  await log(d, claimed, 'retried_same_key', {}, userId);
  const who = t?.customer_name || t?.customer_email || '';
  return a.type === 'refund' ? finishRefund(d, claimed, creds, userId, who) : finishCancel(d, claimed, creds, userId, who);
}

// ---------------- To-dos: manual jobs stay open until ticked off ----------------
const TODO_TEXT: Record<string, string> = {
  replacement: 'Create the free replacement order in Shopify', update_address: 'Change the shipping address on the order in Shopify',
  refund: 'Refund this customer inside Reign', cancel_vip: 'Cancel this membership inside Reign', cancel_order: 'Cancel this order in Shopify, before it ships', other: 'Manual step',
};
export async function addTodo(d: Deps, i: { ticketId: string; type: string; note?: string; userId: string | null }) {
  const { t, who } = await ctx(d, i.ticketId);
  if (!(i.type in TODO_TEXT)) throw bad('Unknown to-do type.');
  const key = `todo:${i.type}:${t.shopify_order_id ?? t.customer_id}`;
  const { action, fresh } = await start(d, t, i.type, key, { status: 'todo', note: (i.note || TODO_TEXT[i.type]).slice(0, 500), detail: { manual: true } }, i.userId, true);
  if (fresh) await event(d, t.store_id, t.id, 'action', `To do: ${TODO_TEXT[i.type]}`, who);
  return { ok: true, status: action.status, already: !fresh, action: publicAction(action) };
}
export async function tickOff(d: Deps, actionId: string, userId: string | null, note?: string) {
  const [a] = await d.db.q<Any>('select * from actions where id = $1', [actionId]);
  if (!a) throw new HttpError(404, 'Action not found');
  if (!['todo', 'unknown', 'failed'].includes(a.status)) return already(a);
  const done = await setStatus(d, a.id, 'done_manual', { note: note?.slice(0, 500) || `${a.note ?? ''} (ticked off by hand)`.trim() });
  await log(d, done, 'ticked_off', { from: a.status, note: note ?? null }, userId);
  await event(d, a.store_id, a.ticket_id, 'action', 'Ticked off as done', TODO_TEXT[a.type] ?? a.type);
  return { ok: true, status: 'done_manual', action: publicAction(done) };
}
export async function dismissAction(d: Deps, actionId: string, userId: string | null) {
  const [a] = await d.db.q<Any>('select * from actions where id = $1', [actionId]);
  if (!a) throw new HttpError(404, 'Action not found');
  if (!['todo', 'failed', 'unknown'].includes(a.status)) throw bad('Only open to-dos and failed or unsure actions can be dismissed.');
  if (a.status === 'unknown' && ['refund', 'cancel_vip'].includes(a.type) && !a.detail?.manual) {
    // it may still land. Look first, and never call it "did not happen" while Reign may still be working on it
    if (reignFor(d, await loadCreds(d, a.store_id)).ready) { const c = await checkAction(d, actionId, userId); if (c.ok) return c; }
    if (d.now().getTime() - new Date(a.created_at).getTime() < 24 * 3600_000) throw bad('It is too early to dismiss this: it may still go through. Press Check, or "Try again (safe)". After 24 hours you can dismiss it, once you have looked inside Reign.');
  }
  const x = await setStatus(d, a.id, 'failed', { note: `Dismissed. ${a.note ?? ''}`.trim() });
  await log(d, x, 'dismissed', { from: a.status }, userId);
  return { ok: true, status: 'failed', action: publicAction(x) };
}

// ---------------- Address change (Shopify), only before the order ships ----------------
export async function changeAddress(d: Deps, i: { ticketId: string; address: { address1: string; address2?: string; city: string; provinceCode: string; zip: string; countryCode?: string }; userId: string | null }) {
  const { t, creds, who } = await ctx(d, i.ticketId);
  const order = t.order_verified ? t.facts?.order : null;
  if (!order) throw bad('No order is matched to this customer, so there is no address to change.');
  const shopify = shopifyFor(d, creds);
  if (!shopify.ready) throw bad('Shopify is not connected.');
  const adr = i.address ?? ({} as Any);
  for (const k of ['address1', 'city', 'provinceCode', 'zip'] as const) if (!String(adr[k] ?? '').trim()) throw bad('Fill in street, city, state and zip.');
  const fresh = (await shopify.ordersByNumber(order.name)).find((o) => o.id === order.id);
  if (!fresh) throw bad('That order could not be found in Shopify any more.');
  if (!/UNFULFILLED|ON_HOLD|SCHEDULED/i.test(fresh.fulfillment)) throw bad(`Order ${order.name} has already shipped (${fresh.fulfillment.toLowerCase().replace(/_/g, ' ')}), so the address can no longer be changed. Give the customer the tracking link instead.`);
  const { action, fresh: isNew } = await start(d, t, 'update_address', `address:${order.id}`, { detail: { order: order.name, to: adr } }, i.userId, true);
  if (!isNew) return already(action);
  try {
    const saved = await shopify.updateAddress(order.id, { address1: adr.address1.trim(), address2: adr.address2?.trim() || undefined, city: adr.city.trim(), provinceCode: adr.provinceCode.trim().toUpperCase(), zip: adr.zip.trim(), countryCode: adr.countryCode });
    const tight = (x: unknown) => String(x ?? '').replace(/\W/g, '').toLowerCase();
    if (!saved || !tight(saved.zip).startsWith(tight(adr.zip).slice(0, 5))) throw new Error('it did not show the new address when it was read back. Look at the order in Shopify');
    const done = await setStatus(d, action.id, 'done', { note: `Shipping address on ${order.name} changed in Shopify.`, detail: { read_back: saved } });
    await log(d, done, 'confirmed', { order: order.name }, i.userId);
    await event(d, t.store_id, t.id, 'action', `Address changed on ${order.name}`, who);
    return { ok: true, status: 'done', message: done.note, action: publicAction(done) };
  } catch (e) {
    const f = await setStatus(d, action.id, 'failed', { note: `Shopify did not change the address: ${errText(e)}` });
    await log(d, f, 'failed', { message: errText(e) }, i.userId);
    return { ok: false, status: 'failed', message: f.note, action: publicAction(f) };
  }
}
