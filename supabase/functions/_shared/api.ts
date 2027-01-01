// Every button in the dashboard ends up here. Each action first checks WHO is asking (auth.ts), then does one thing.
// Keys are write-only: nothing here ever sends a key, password or token back to the browser.
import type { Deps, Any } from './types.ts';
import { identify, requireMember, storeOfTicket, whoami, type Who, type Headers } from './auth.ts';
import { HttpError, bad, errText, event, alertOwner } from './util.ts';
import { loadCreds, saveCredential, clearCredential, connectionStatus } from './creds.ts';
import { open, seal, signState } from './crypto.ts';
import { Shopify } from './shopify.ts';
import { Reign, totalsRange } from './reign.ts';
import { pingAI } from './ai.ts';
import { imapConfigFor, safeCustom, PRESETS } from './mail/imap.ts';
import { googleAuthUrl } from './mail/google.ts';
import { microsoftAuthUrl } from './mail/microsoft.ts';
import { oauthApp } from './mail/index.ts';
import { tick, draftNow, retryStuck } from './jobs.ts';
import { sendReply, skipTicket, approveAll, checkReply, recheckDrafts } from './send.ts';
import { addLesson, answerSpotCheck, saveRating } from './quality.ts';
import { draftFor, neverAuto, autoReady, AUTO_MIN_REVIEWED, AUTO_MIN_UNCHANGED } from './draft.ts';
import { refreshFacts } from './refresh.ts';
import { actionPreview, runRefund, runCancel, checkAction, retryAction, addTodo, tickOff, dismissAction, changeAddress } from './actions.ts';
import { pasteEmail } from './paste.ts';
import { shopifyFor, reignFor } from './facts.ts';
import { normEmail, cleanLine } from './text.ts';
import { blocked } from './guard.ts';

export type Req = { headers: Headers; body: Any };
export type Res = { status: number; body: Any };
const ok = (body: Any = {}): Res => ({ status: 200, body: { ok: true, ...body } });
const slugify = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'store';
const master = (d: Deps) => d.env('KEYS_ENCRYPTION_KEY') ?? '';
const zone = (z: unknown) => { try { return new Intl.DateTimeFormat('en-US', { timeZone: String(z) }).resolvedOptions().timeZone; } catch { throw bad('That time zone does not exist.'); } };
const shopDomain = (v: unknown) => {
  const dom = String(v ?? '').trim().toLowerCase().replace(/^https?:\/\//, '').replace(/\/.*$/, '');
  if (!/^[a-z0-9][a-z0-9-]*\.myshopify\.com$/.test(dom)) throw bad("Use the store's .myshopify.com address (Shopify admin → Settings → Domains shows it), not the public website address.");
  return dom;
};
/** One inbox in two stores would mean two answers to every email, and one store reading the other's mail. */
async function onlyHere(d: Deps, storeId: string, email: string) {
  if ((await d.db.q(`select 1 from mail_connections where email = $1 and store_id <> $2 and status <> 'disconnected' limit 1`, [email, storeId])).length) throw bad('This inbox is already connected to another store in this app. Disconnect it there first.');
}

async function guarded(fn: () => Promise<Res>): Promise<Res> {
  try { return await fn(); }
  catch (e) {
    if (e instanceof HttpError) return { status: e.status, body: { error: e.message, ...e.extra } };
    return { status: 500, body: { error: errText(e) } };
  }
}

// =====================================================================================
// process-inbox: the every-minute worker, and the "Check now" button
// =====================================================================================
export function handleWorker(d: Deps, req: Req): Promise<Res> {
  return guarded(async () => {
    const w = await identify(d, req.headers);
    const storeId: string | undefined = req.body?.store_id || undefined;
    if (!w.worker) { if (!storeId) throw new HttpError(401, 'Please log in.'); await requireMember(d, w, storeId); }
    return ok(await tick(d, storeId, Number(d.env('TICK_BUDGET_MS')) || 50_000));
  });
}

// =====================================================================================
// take-action: send, skip, approve all, refunds, cancels, to-dos
// =====================================================================================
export function handleAction(d: Deps, req: Req): Promise<Res> {
  return guarded(async () => {
    const w = await identify(d, req.headers);
    if (w.worker) throw new HttpError(403, 'The worker cannot send replies or run actions. Those need a person.');
    const p = req.body ?? {};
    const type: string = p.type;
    const forTicket = async (owner = false) => { if (!p.ticket_id) throw bad('No thread was given.'); return requireMember(d, w, await storeOfTicket(d, p.ticket_id), owner); };
    const forAction = async () => { const [a] = await d.db.q<Any>('select store_id from actions where id = $1', [p.action_id]); if (!a) throw new HttpError(404, 'Action not found'); return requireMember(d, w, a.store_id, true); };

    // an action opens the lock on this customer's waiting replies
    const acted = async (r: Any) => {
      const [x] = p.action_id ? await d.db.q<Any>('select store_id, customer_id from actions where id = $1', [p.action_id]) : await d.db.q<Any>('select store_id, customer_id from tickets where id = $1', [p.ticket_id]);
      if (x?.customer_id) await recheckDrafts(d, x.store_id, x.customer_id).catch(() => {});
      return ok(r);
    };
    switch (type) {
      case 'send_reply': { const m = await forTicket(); return ok(await sendReply(d, { ticketId: p.ticket_id, text: p.body, sentBy: 'human', userId: m.userId, teach: !!p.teach, noAction: !!p.no_action, forMessage: p.for_message, after: p.after || null })); }
      case 'mark_sent': { const m = await forTicket(); return ok(await sendReply(d, { ticketId: p.ticket_id, text: p.body, sentBy: 'human', userId: m.userId, teach: !!p.teach, markOnly: true, noAction: !!p.no_action, forMessage: p.for_message })); }
      case 'skip': { await forTicket(); await skipTicket(d, p.ticket_id, p.for_message); return ok(); }
      case 'check_reply': { await forTicket(); const [t] = await d.db.q<Any>('select t.*, c.email as customer_email from tickets t join customers c on c.id = t.customer_id where t.id = $1', [p.ticket_id]); const { flags, stop } = await checkReply(d, t, String(p.body ?? '')); return ok({ flags, blocked: stop.length > 0 || blocked(flags) }); }
      case 'approve_all': { const m = await requireMember(d, w, p.store_id); return ok(await approveAll(d, p.store_id, m.userId)); }
      case 'redraft': {
        const m = await forTicket();
        const instruction = String(p.instruction ?? '').replace(/\s+/g, ' ').trim().slice(0, 1000);
        const [msg] = await d.db.q<Any>(`select id, store_id from messages where ticket_id = $1 and direction = 'in' order by created_at desc, id desc limit 1`, [p.ticket_id]);
        if (!msg) throw bad('There is no customer email in this thread.');
        let lesson = null;
        if (instruction && ['type', 'all'].includes(p.remember)) {
          if (m.role !== 'owner') throw new HttpError(403, 'Only the store owner can teach the AI for next time. Pick "Just this email".');
          const [t] = await d.db.q<Any>('select category from tickets where id = $1', [p.ticket_id]);
          lesson = await addLesson(d, msg.store_id, instruction, p.remember === 'type' ? t?.category ?? null : null, m.userId);
        }
        // a skipped email may be drafted after all, when the owner asks for it
        await d.db.q(`update tickets set status = 'open', skip_reason = null where id = $1 and status in ('pending','escalated','skipped')`, [p.ticket_id]);
        const r = await draftNow(d, { storeId: msg.store_id, ticketId: p.ticket_id, messageId: msg.id }, { allowAuto: false, instruction: instruction || undefined });
        return ok({ ...r, lesson });
      }
      case 'outbox_resolve': {
        const [o] = await d.db.q<Any>('select * from outbox where id = $1', [p.outbox_id]);
        if (!o) throw new HttpError(404, 'Not found');
        const m = await requireMember(d, w, o.store_id);
        if (o.status !== 'unknown') throw bad('This one is not waiting for an answer any more.');
        const answered = String(o.send_key).split(':')[2] || null;          // the customer email this reply was for
        if (p.choice === 'resend') {
          await d.db.q(`update outbox set status = 'failed', error = 'You chose to send it again.' where id = $1 and status = 'unknown'`, [o.id]);
          const extra = String(o.send_key).startsWith('follow:');
          return ok(await sendReply(d, { ticketId: o.ticket_id, text: o.body, sentBy: 'human', userId: m.userId, forMessage: extra ? null : answered, after: extra ? answered : null }));
        }
        // "It was sent": record it so the thread and the numbers are right
        await d.db.tx(async (db) => {
          await db.q('select id from tickets where id = $1 for update', [o.ticket_id]);
          if (!(await db.q(`update outbox set status = 'sent', sent_at = now(), error = 'Confirmed by hand.' where id = $1 and status = 'unknown' returning id`, [o.id])).length) return;
          await db.q(`insert into messages (store_id, ticket_id, direction, sent_by, from_email, subject, body, provider_message_id, message_id_header) values ($1, $2, 'out', $3, null, $4, $5, $6, $7)`, [o.store_id, o.ticket_id, o.sent_by, o.subject, o.body, `out:${o.id}`, o.message_id_header]);
          // a newer email from the customer keeps the thread open
          await db.q(`update tickets set status = 'resolved', resolution = coalesce(resolution, 'you_edited'), resolved_at = now(), urgent = false where id = $1
            and $2::text = (select id::text from messages where ticket_id = $1 and direction = 'in' order by created_at desc, id desc limit 1)`, [o.ticket_id, answered]);
        });
        return ok();
      }
      case 'refresh_facts': { await forTicket(); return ok({ facts: await refreshFacts(d, p.ticket_id) }); }
      case 'action_preview': { await forTicket(); return ok(await actionPreview(d, p.ticket_id)); }
      case 'refund': { const m = await forTicket(true); return acted(await runRefund(d, { ticketId: p.ticket_id, reignOrderId: String(p.reign_order_id ?? ''), amountCents: Number(p.amount_cents), userId: m.userId, againAfter: p.again_after ?? null })); }
      case 'cancel_membership': { const m = await forTicket(true); return acted(await runCancel(d, { ticketId: p.ticket_id, subscriptionId: String(p.subscription_id ?? ''), userId: m.userId })); }
      case 'change_address': { const m = await forTicket(true); return acted(await changeAddress(d, { ticketId: p.ticket_id, address: p.address, userId: m.userId })); }
      case 'todo': { const m = await forTicket(true); return ok(await addTodo(d, { ticketId: p.ticket_id, type: String(p.todo_type ?? ''), note: p.note, userId: m.userId })); }
      case 'tick': { const m = await forAction(); return acted(await tickOff(d, p.action_id, m.userId, p.note)); }
      case 'check': { const m = await forAction(); return acted(await checkAction(d, p.action_id, m.userId)); }
      case 'retry': { const m = await forAction(); return acted(await retryAction(d, p.action_id, m.userId)); }
      case 'dismiss': { const m = await forAction(); return acted(await dismissAction(d, p.action_id, m.userId)); }
      default: throw bad('Unknown action.');
    }
  });
}

// =====================================================================================
// store-admin: stores, keys, inboxes, people, playbook, settings, paste mode
// =====================================================================================
const STORE_FIELDS = ['name', 'support_email', 'shopify_domain', 'color', 'timezone', 'signature', 'tone', 'active', 'membership_name'];
const SETTING_FIELDS: Record<string, 'num' | 'int' | 'text' | 'intnull' | 'bool'> = { rep_hourly_rate: 'num', minutes_per_email: 'num', ai_monthly_limit_usd: 'num', auto_daily_cap: 'int', thread_daily_cap: 'int', retention_days: 'intnull', signature: 'text', tone: 'text', membership_name: 'text', alert_topic: 'text', timezone: 'text', csat_on: 'bool' };

async function testService(d: Deps, storeId: string, service: string): Promise<{ service: string; ok: boolean; detail: string }> {
  const one = async (fn: () => Promise<string>) => { try { return { service, ok: true, detail: await fn() }; } catch (e) { return { service, ok: false, detail: errText(e) }; } };
  const c = await loadCreds(d, storeId);
  if (service === 'shopify') return one(async () => { const s = shopifyFor(d, c); if (!s.ready) throw new Error('Shopify is not connected yet.'); return `${await s.ping()} ${await s.pingOrders()}`; });
  if (service === 'reign') return one(async () => { const r = reignFor(d, c); if (!r.ready) throw new Error('Reign is not connected yet.'); return r.ping(); });
  if (service === 'ai') return one(() => pingAI(d.fetch, c.aiKey));
  return { service, ok: false, detail: 'Unknown service.' };
}
async function testConnection(d: Deps, connId: string) {
  const [conn] = await d.db.q<Any>('select * from mail_connections where id = $1', [connId]);
  if (!conn) throw new HttpError(404, 'Inbox not found');
  try {
    const plug = await d.mail(conn, await open(master(d), conn.secret_enc));
    const detail = await plug.test();
    const fresh = plug.newSecret?.(); if (fresh) await d.db.q('update mail_connections set secret_enc = $2 where id = $1', [connId, await seal(master(d), fresh)]);
    await d.db.q(`update mail_connections set status = 'active', last_error = null, last_ok_at = now() where id = $1 and status <> 'disconnected'`, [connId]);
    return { service: 'mail', ok: true, detail };
  } catch (e) {
    await d.db.q(`update mail_connections set status = 'error', last_error = $2 where id = $1 and status <> 'disconnected'`, [connId, errText(e)]);
    return { service: 'mail', ok: false, detail: errText(e) };
  }
}

export function handleAdmin(d: Deps, req: Req): Promise<Res> {
  return guarded(async () => {
    // the only thing anyone may do without a login: rate one reply, with the signed link from that reply
    if (req.body?.action === 'rate') { await saveRating(d, req.body.token, req.body.verdict); return ok(); }
    const w = await identify(d, req.headers);
    if (w.worker) throw new HttpError(403, 'The worker cannot change settings.');
    const p = req.body ?? {};
    const member = (owner = false) => requireMember(d, w, p.store_id, owner);

    switch (p.action as string) {
      case 'whoami': return { status: 200, body: await whoami(d, w) };

      case 'status': {
        const m = await member();
        const [health] = await d.db.q<Any>('select * from health where store_id = $1', [p.store_id]);
        const conns = await d.db.q<Any>(`select id, provider, email, status, config, start_at, last_checked_at, last_ok_at, last_error, created_at from mail_connections where store_id = $1 and status <> 'disconnected' order by created_at`, [p.store_id]);
        const people = m.role === 'owner' ? await d.db.q<Any>(`select m.user_id, m.role, u.email from store_members m join auth.users u on u.id = m.user_id where m.store_id = $1 order by m.created_at`, [p.store_id]) : [];
        const invites = m.role === 'owner' ? await d.db.q<Any>('select id, email, role, created_at from invites where store_id = $1 and accepted_at is null order by created_at', [p.store_id]) : [];
        const sign = { google: !!d.env('GOOGLE_CLIENT_ID') && !!d.env('GOOGLE_CLIENT_SECRET'), microsoft: !!d.env('MICROSOFT_CLIENT_ID') && !!d.env('MICROSOFT_CLIENT_SECRET') };
        return ok({ role: m.role, has: await connectionStatus(d, p.store_id), connections: conns.map((c) => ({ ...c, config: { imapHost: c.config?.imapHost, smtpHost: c.config?.smtpHost } })), health, people, invites, sign_in_ready: sign,
          presets: Object.fromEntries(Object.entries(PRESETS).map(([k, v]) => [k, { label: v.label, help: v.help, note: v.note ?? null }])), encryption_ready: master(d).length >= 32 });
      }

      case 'save_store': {
        const st = p.store ?? {};
        const fields: Record<string, Any> = {};
        for (const k of STORE_FIELDS) if (st[k] !== undefined) fields[k] = typeof st[k] === 'string' ? cleanLine(st[k], 200) : st[k];
        if (fields.shopify_domain) fields.shopify_domain = shopDomain(fields.shopify_domain);
        if (fields.timezone !== undefined) fields.timezone = zone(fields.timezone);
        if (fields.support_email !== undefined) { fields.support_email = normEmail(fields.support_email); if (!fields.support_email) throw bad('Support email must be a full email address.'); }
        if (fields.color !== undefined && !/^#[0-9a-f]{6}$/i.test(fields.color)) delete fields.color;
        let storeId: string = st.id;
        if (storeId) {
          await requireMember(d, w, storeId, true);
          const keys = Object.keys(fields);
          if (keys.length) await d.db.q(`update stores set ${keys.map((k, i) => `${k} = $${i + 2}`).join(', ')} where id = $1`, [storeId, ...keys.map((k) => fields[k])]);
        } else {
          const me = await whoami(d, w);
          if (!me.mfa_ok) throw new HttpError(403, 'Enter the code from your authenticator app first.', { need_mfa: true });
          if (!me.can_create_store) throw new HttpError(403, 'Only an owner can add a store.');
          if (!fields.name || !fields.support_email) throw bad('A store needs a name and a support email.');
          let slug = slugify(fields.name);
          const taken = await d.db.q<Any>('select slug from stores where slug like $1', [slug + '%']);
          if (taken.some((t) => t.slug === slug)) slug += '-' + (taken.length + 1);
          const cols = ['slug', 'signature', ...Object.keys(fields)], vals = [slug, `${fields.name} Support`, ...Object.values(fields)];
          if (fields.signature !== undefined) { cols.splice(1, 1); vals.splice(1, 1); }
          const [row] = await d.db.q<Any>(`insert into stores (${cols.join(', ')}) values (${cols.map((_, i) => `$${i + 1}`).join(', ')}) returning id`, vals);
          storeId = row.id;
          await d.db.q(`insert into store_members (store_id, user_id, role) values ($1, $2, 'owner')`, [storeId, me.user_id]);   // the new store is visible to its creator only
        }
        const [store] = await d.db.q<Any>('select * from stores where id = $1', [storeId]);
        return ok({ store, has: await connectionStatus(d, storeId) });
      }

      case 'save_keys': {
        await member(true);
        const s = p.secrets ?? {}; const svc: string = p.service;
        if (master(d).length < 32) throw bad('The key that locks saved keys (KEYS_ENCRYPTION_KEY) is missing. Run 003_settings_in_database.sql in Supabase first (SETUP.md, step 1). Keys are only ever stored encrypted.');
        if (svc === 'shopify') {
          const cur = (await loadCreds(d, p.store_id)).shopify;
          if (s.shopify_domain) cur.domain = shopDomain(s.shopify_domain);          // saved together with the key, and only if both work
          const next = { clientId: String(s.client_id ?? '').trim() || cur.clientId, clientSecret: String(s.client_secret ?? '').trim() || cur.clientSecret, adminToken: String(s.admin_token ?? '').trim() || cur.adminToken };
          if (!cur.domain) throw bad('Save the store\'s .myshopify.com address first.');
          const msg = await new Shopify({ domain: cur.domain, ...next }, d.fetch, d.env('SHOPIFY_API_VERSION') ?? '2026-07', d.now).ping().catch((e) => { throw bad(`Not saved. ${errText(e)}`); });
          await saveCredential(d, p.store_id, 'shopify', next);
          const [store] = await d.db.q<Any>('update stores set shopify_domain = $2 where id = $1 returning *', [p.store_id, cur.domain]);
          return ok({ detail: msg, store });
        }
        if (svc === 'reign') {
          const key = String(s.key ?? '').trim();
          if (!/^reign_(live|test)_/.test(key)) throw bad('That does not look like a Reign key. It starts with reign_live_ (real) or reign_test_ (sandbox).');
          const r = new Reign(key, d.fetch, d.env('REIGN_API_URL') || undefined);
          const msg = await r.ping().catch((e) => { throw bad(`Not saved. ${errText(e)}`); });
          const me = await r.me();
          await saveCredential(d, p.store_id, 'reign', { key }, { mode: me.mode, scopes: me.scopes });
          return ok({ detail: msg });
        }
        if (svc === 'ai') {
          const key = String(s.key ?? '').trim();
          const msg = await pingAI(d.fetch, key).catch((e) => { throw bad(`Not saved. ${errText(e)}`); });
          await saveCredential(d, p.store_id, 'ai', { key });
          return ok({ detail: msg, retried: await retryStuck(d, p.store_id) });       // emails that got stuck on the old key
        }
        throw bad('Unknown service.');
      }
      case 'retry_stuck': { await member(); const n = await retryStuck(d, p.store_id); return ok({ retried: n, jobs: (await tick(d, p.store_id, 25_000)).jobs }); }
      case 'reign_totals': {
        await member();
        const r = reignFor(d, await loadCreds(d, p.store_id));
        if (!r.ready) return ok({ connected: false });
        const days = totalsRange(String(p.range), d.now());
        try { return ok({ connected: true, ...days, ...(await r.totals(days.from, days.to)) }); }
        catch (e) { console.error('reign totals:', errText(e)); return ok({ connected: true, error: errText(e) }); }
      }
      case 'clear_keys': { await member(true); if (!['shopify', 'reign', 'ai'].includes(p.service)) throw bad('Unknown service.'); await clearCredential(d, p.store_id, p.service); return ok(); }

      case 'test': {
        await member();
        if (p.connection_id) { const [c] = await d.db.q<Any>('select store_id from mail_connections where id = $1', [p.connection_id]); if (!c || c.store_id !== p.store_id) throw new HttpError(404, 'Inbox not found'); return ok({ results: [await testConnection(d, p.connection_id)] }); }
        const list = p.service && p.service !== 'all' ? [p.service] : ['shopify', 'reign', 'ai'];
        const results = []; for (const s of list) results.push(await testService(d, p.store_id, s));
        return ok({ results });
      }

      // ----- inboxes -----
      case 'connect_imap': {
        await member(true);
        if (master(d).length < 32) throw bad('The key that locks saved keys (KEYS_ENCRYPTION_KEY) is missing. Run 003_settings_in_database.sql in Supabase first (SETUP.md, step 1).');
        const email = normEmail(p.email), password = String(p.password ?? '').replace(/\s+/g, '');     // app passwords are shown with spaces
        if (!email) throw bad('Enter the full email address of the inbox.');
        if (!password) throw bad('Paste the app password.');
        if (/@atomicmail\.io$/i.test(email) || p.provider === 'atomic') throw bad('Atomic Mail does not offer IMAP or SMTP yet, so it cannot be connected. Use Paste mode for that inbox. Nothing about the inbox was changed.');
        await onlyHere(d, p.store_id, email);
        let cfg;
        // MAIL_TEST_LOCAL is only ever set by the tests, which run a mail server on their own machine
        try { cfg = imapConfigFor(String(p.provider ?? 'other'), email, d.env('MAIL_TEST_LOCAL') === '1' ? p.custom ?? {} : safeCustom(p.custom)); } catch (e) { throw bad(errText(e)); }
        const plug = await d.mail({ provider: 'imap', config: cfg, email }, { password });
        const detail = await plug.test().catch((e) => { throw bad(`Not connected. ${errText(e)}`); });
        const startAt = p.start_at ? new Date(p.start_at) : new Date(d.now());
        if (Number.isNaN(startAt.getTime())) throw bad('That start date is not a date.');
        // Connected again after its sign-in stopped working: carry on where it stopped, so nothing that arrived meanwhile is missed.
        const [was] = await d.db.q<Any>(`select cursor, start_at from mail_connections where store_id = $1 and email = $2 and provider = 'imap' and status <> 'disconnected' and cursor is not null`, [p.store_id, email]);
        const cursor = was && !p.start_at ? was.cursor : await plug.startCursor(p.start_at ? startAt : null);
        if (was && !p.start_at) startAt.setTime(new Date(was.start_at).getTime());
        const [c] = await d.db.q<Any>(`insert into mail_connections (store_id, provider, email, config, secret_enc, cursor, start_at, status, last_ok_at) values ($1, 'imap', $2, $3::text::jsonb, $4, $5::text::jsonb, $6, 'active', now())
          on conflict (store_id, email) do update set provider = 'imap', config = excluded.config, secret_enc = excluded.secret_enc, cursor = excluded.cursor, start_at = excluded.start_at, status = 'active', last_error = null, last_ok_at = now() returning id`,
          [p.store_id, email, JSON.stringify(cfg), await seal(master(d), { password }), JSON.stringify(cursor), startAt.toISOString()]);
        await event(d, p.store_id, null, 'lookup', `Inbox connected: ${email}`, 'Only mail that arrives from now on is read. Nothing in the inbox is changed.');
        return ok({ connection_id: c.id, detail });
      }
      case 'oauth_start': {
        const m = await member(true);
        const provider = p.provider === 'microsoft' ? 'microsoft' : 'google';
        const app = oauthApp(d, provider);
        const redirect = `${d.env('SUPABASE_URL')}/functions/v1/mail-oauth`;
        const state = await signState(master(d), { s: p.store_id, u: m.userId, p: provider, r: String(p.return_to ?? d.env('APP_URL') ?? '').slice(0, 300) }, 600, d.now());
        const hint = normEmail(p.email) || undefined;
        return ok({ url: provider === 'google' ? googleAuthUrl(app, redirect, state, hint) : microsoftAuthUrl(app, redirect, state, hint), redirect_uri: redirect });
      }
      case 'disconnect_mail': {
        await member(true);
        const [conn] = await d.db.q<Any>('select * from mail_connections where id = $1 and store_id = $2', [p.connection_id, p.store_id]);
        if (!conn) throw new HttpError(404, 'Inbox not found');
        try { const plug = await d.mail(conn, await open(master(d), conn.secret_enc)); await plug.disconnect(); } catch { /* the saved sign-in is removed either way */ }
        await d.db.q(`update mail_connections set status = 'disconnected', secret_enc = null, cursor = null, last_error = null where id = $1`, [conn.id]);
        await event(d, p.store_id, null, 'lookup', `Inbox disconnected: ${conn.email}`, 'The saved sign-in was deleted. Nothing in the inbox was changed.');
        return ok();
      }
      case 'set_mail_start': {
        await member(true);
        const when = new Date(p.start_at);
        if (Number.isNaN(when.getTime()) || when.getTime() > d.now().getTime()) throw bad('Pick a date in the past.');
        if (d.now().getTime() - when.getTime() > 60 * 86400_000) throw bad('Pick a date within the last 60 days.');
        const r = await d.db.q<Any>(`update mail_connections set start_at = $3, cursor = null where id = $1 and store_id = $2 and status <> 'disconnected' returning id`, [p.connection_id, p.store_id, when.toISOString()]);
        if (!r.length) throw new HttpError(404, 'Inbox not found');
        return ok();
      }

      // ----- people -----
      case 'invite': {
        const m = await member(true);
        const email = normEmail(p.email); if (!email) throw bad('Enter a full email address.');
        const role = p.role === 'owner' ? 'owner' : 'agent';
        await d.db.q(`insert into invites (store_id, email, role, invited_by) values ($1, $2, $3, $4) on conflict (store_id, email) do update set role = excluded.role, accepted_at = null`, [p.store_id, email, role, m.userId]);
        let sent = false, note: string;
        try {
          sent = (await d.inviteUser?.(email)) !== 'exists';
          note = sent ? 'Invitation email sent.' : 'This person already has a login, so no email was sent. Tell them to log in: this store is there from their next login.';
        } catch (e) { note = `The invitation is saved, but the email could not be sent (${errText(e)}). Make their login by hand in Supabase: Authentication → Users → Add user, with exactly this address.`; }
        return ok({ email, role, email_sent: sent, note });
      }
      case 'cancel_invite': { await member(true); await d.db.q('delete from invites where id = $1 and store_id = $2 and accepted_at is null', [p.invite_id, p.store_id]); return ok(); }
      case 'remove_member': {
        const m = await member(true);
        if (p.user_id === m.userId) throw bad('You cannot remove yourself.');
        await d.db.q('delete from store_members where store_id = $1 and user_id = $2', [p.store_id, p.user_id]);
        return ok();
      }

      // ----- playbook -----
      case 'save_playbook': {
        const m = await member(true);
        const it = p.item ?? {};
        const id = String(it.id ?? '').trim() || slugify(String(it.name ?? '')).replace(/-/g, '_').slice(0, 40);
        if (!id || !/^[a-z0-9_]{2,40}$/.test(id)) throw bad('Give the email type a name.');
        const [cur] = await d.db.q<Any>('select * from playbook where store_id = $1 and id = $2', [p.store_id, id]);
        const next = {
          name: cleanLine(it.name ?? cur?.name ?? id, 80), icon: /^[a-z0-9-]{1,40}$/.test(it.icon ?? '') ? it.icon : cur?.icon ?? 'tag', color: /^#[0-9a-f]{6}$/i.test(it.color ?? '') ? it.color : cur?.color ?? '#3b82f6',
          mode: ['auto', 'draft', 'human'].includes(it.mode) ? it.mode : cur?.mode ?? 'draft', rule: String(it.rule ?? cur?.rule ?? '').slice(0, 4000), example: String(it.example ?? cur?.example ?? '').slice(0, 6000),
        };
        if (next.mode === 'auto' && cur?.mode !== 'auto') {
          const row = { id, action_type: cur?.action_type ?? null, mode: next.mode };
          if (!cur) throw bad('A new email type starts on Draft. It can go to Auto after 50 approved drafts.');
          if (neverAuto({ ...row, mode: 'auto' })) throw bad(`"${next.name}" can never send on its own. Refunds, cancels, charge questions, chargebacks and anything with an action always need you.`);
          const r = await autoReady(d, p.store_id, id);
          if (!r.ready) throw bad(`Not yet. Auto-send unlocks after ${AUTO_MIN_REVIEWED} approved drafts with at least ${Math.round(AUTO_MIN_UNCHANGED * 100)}% sent unchanged. "${next.name}" has ${r.reviewed} reviewed, ${r.unchanged} unchanged.`, { readiness: r });
        }
        await d.db.q('insert into playbook_history (store_id, playbook_id, snapshot, changed_by) values ($1, $2, $3::text::jsonb, $4)', [p.store_id, id, cur ? JSON.stringify(cur) : null, m.userId]);
        if (cur) await d.db.q(`update playbook set name = $3, icon = $4, color = $5, mode = $6, rule = $7, example = $8, auto_enabled_at = case when $6 = 'auto' and mode <> 'auto' then now() when $6 <> 'auto' then null else auto_enabled_at end where store_id = $1 and id = $2`, [p.store_id, id, next.name, next.icon, next.color, next.mode, next.rule, next.example]);
        else {
          const [mx] = await d.db.q<Any>('select coalesce(max(sort), 0) + 1 as n from playbook where store_id = $1', [p.store_id]);
          await d.db.q(`insert into playbook (store_id, id, sort, name, icon, color, mode, rule, example, custom) values ($1, $2, $3, $4, $5, $6, $7, $8, $9, true)`, [p.store_id, id, mx.n, next.name, next.icon, next.color, next.mode === 'auto' ? 'draft' : next.mode, next.rule, next.example]);
        }
        const [row] = await d.db.q<Any>('select * from playbook where store_id = $1 and id = $2', [p.store_id, id]);
        return ok({ item: row });
      }
      case 'undo_playbook': {
        const m = await member(true);
        const [h] = p.history_id ? await d.db.q<Any>('select * from playbook_history where id = $1 and store_id = $2', [p.history_id, p.store_id])
          : await d.db.q<Any>('select * from playbook_history where store_id = $1 and playbook_id = $2 order by created_at desc, id desc limit 1', [p.store_id, p.playbook_id]);
        if (!h) throw bad('There is nothing to undo.');
        const [cur] = await d.db.q<Any>('select * from playbook where store_id = $1 and id = $2', [p.store_id, h.playbook_id]);
        const s = h.snapshot;
        if (!s) { if (cur?.custom) await d.db.q('delete from playbook where store_id = $1 and id = $2', [p.store_id, h.playbook_id]); }
        else {
          // undo never switches Auto back ON by itself
          const mode = s.mode === 'auto' && cur?.mode !== 'auto' ? 'draft' : s.mode;
          await d.db.q('update playbook set name = $3, icon = $4, color = $5, mode = $6, rule = $7, example = $8 where store_id = $1 and id = $2', [p.store_id, h.playbook_id, s.name, s.icon, s.color, mode, s.rule, s.example]);
        }
        await d.db.q('delete from playbook_history where id = $1', [h.id]);
        void m; const [row] = await d.db.q<Any>('select * from playbook where store_id = $1 and id = $2', [p.store_id, h.playbook_id]);
        return ok({ item: row ?? null });
      }
      case 'delete_playbook': {
        await member(true);
        const [cur] = await d.db.q<Any>('select * from playbook where store_id = $1 and id = $2', [p.store_id, p.playbook_id]);
        if (!cur) return ok();
        if (!cur.custom) throw bad('Built-in email types cannot be deleted. Set it to "Always me" instead.');
        if ((await d.db.q('select 1 from tickets where store_id = $1 and category = $2 limit 1', [p.store_id, cur.id])).length) throw bad('Emails are already sorted under this type, so it cannot be deleted.');
        await d.db.q('delete from playbook where store_id = $1 and id = $2', [p.store_id, cur.id]);
        return ok();
      }
      case 'test_rule': {
        await member();
        const [t] = await d.db.q<Any>('select id, store_id from tickets where id = $1 and store_id = $2', [p.ticket_id, p.store_id]);
        if (!t) throw new HttpError(404, 'Pick an old email to test on.');
        const [msg] = await d.db.q<Any>(`select id from messages where ticket_id = $1 and direction = 'in' order by created_at desc, id desc limit 1`, [t.id]);
        const it = p.item ?? {};
        const out = await draftFor(d, t.id, msg.id, { dry: true, playbookOverride: it.id ? { id: it.id, rule: String(it.rule ?? ''), example: String(it.example ?? '') } : undefined });
        return ok({ draft: out.ai?.reply ?? '', category: out.ai?.category ?? null, confidence: out.ai?.confidence ?? 0, flags: out.flags, would_go_to: out.status === 'escalated' ? 'you' : 'draft', cost_usd: out.ai?.usage.costUsd ?? 0, note: 'This was only a test. Nothing was saved or sent.' });
      }

      // ----- lessons and the weekly check -----
      case 'add_lesson': { const m = await member(true); return ok({ lesson: await addLesson(d, p.store_id, p.text, p.category || null, m.userId) }); }
      case 'delete_lesson': { await member(true); await d.db.q('delete from lessons where id = $1 and store_id = $2', [p.lesson_id, p.store_id]); return ok(); }
      case 'spot_check': { const m = await member(true); return ok(await answerSpotCheck(d, p.store_id, p.check_id, String(p.verdict ?? ''), p.note, m.userId)); }

      // ----- settings -----
      case 'save_settings': {
        await member(true);
        const s = p.settings ?? {}; const sets: string[] = [], vals: Any[] = [p.store_id];
        for (const [k, kind] of Object.entries(SETTING_FIELDS)) {
          if (s[k] === undefined) continue;
          let v: Any = s[k];
          if (kind === 'bool') v = !!v;
          else if (kind === 'text') v = k === 'alert_topic' ? (String(v).trim().replace(/[^A-Za-z0-9_-]/g, '').slice(0, 64) || null) : cleanLine(v, 200);
          else if (kind === 'intnull') { v = v === null || v === '' ? null : Math.round(Number(v)); if (v !== null && (!Number.isFinite(v) || v < 7)) throw bad('Keep emails for at least 7 days, or leave it blank to keep them forever.'); }
          else { v = kind === 'int' ? Math.round(Number(v)) : Number(v); if (!Number.isFinite(v) || v < 0) throw bad(`${k.replace(/_/g, ' ')} must be a number, 0 or more.`); }
          if (k === 'timezone') v = zone(v);
          if (k === 'alert_topic' && v && v.length < 12) throw bad('Make the alert topic at least 12 letters and numbers, so nobody can guess it.');
          vals.push(v); sets.push(`${k} = $${vals.length}`);
        }
        if (sets.length) await d.db.q(`update stores set ${sets.join(', ')} where id = $1`, vals);
        const [store] = await d.db.q<Any>('select * from stores where id = $1', [p.store_id]);
        return ok({ store });
      }
      case 'set_paused': {
        await member();
        await d.db.q('update stores set paused = $2, paused_at = case when $2 then now() else null end where id = $1', [p.store_id, !!p.paused]);
        await event(d, p.store_id, null, 'draft', p.paused ? 'AI paused. Emails are still saved' : 'AI resumed. Drafting everything that waited');
        return ok(p.paused ? {} : { caught_up: (await tick(d, p.store_id, 20_000)).jobs });     // Resume drafts everything that waited
      }
      case 'test_alert': {
        await member(true);
        const [s] = await d.db.q<Any>('select * from stores where id = $1', [p.store_id]);
        if (!s.alert_topic) throw bad('Set an alert topic first.');
        if (!(await alertOwner(d, s, 'Test alert. Phone alerts are working.'))) throw new HttpError(502, 'The alert was not accepted by ntfy.sh. Try again in a few minutes, or pick a different topic.');
        return ok();
      }
      case 'delete_customer': {
        await member(true);
        const [c] = await d.db.q<Any>('select id, email from customers where id = $1 and store_id = $2', [p.customer_id, p.store_id]);
        if (!c) throw new HttpError(404, 'Customer not found');
        const files = await d.db.q<Any>(`select a.storage_path from attachments a join messages m on m.id = a.message_id join tickets t on t.id = m.ticket_id where t.customer_id = $1 and a.storage_path is not null`, [c.id]);
        if (files.length) await d.files.remove(files.map((f) => f.storage_path)).catch((e) => { throw new HttpError(502, `Nothing was deleted yet: their saved photos could not be removed (${errText(e)}). Try again in a minute.`); });
        await d.db.q('delete from customers where id = $1', [c.id]);     // threads, emails, attachments, examples and actions go with it
        return ok({ deleted_files: files.length, note: 'Their emails and details are deleted here. The action log keeps the amounts and ids (no names or emails). Their data in Shopify, Reign and the inbox itself is not touched.' });
      }

      // ----- paste mode, attachments, order link -----
      case 'paste': { await member(); return { status: 200, body: await pasteEmail(d, p.store_id, { text: p.text, customer_email: p.customer_email, subject: p.subject }) }; }
      case 'attachment_url': {
        await member();
        const [a] = await d.db.q<Any>('select * from attachments where id = $1 and store_id = $2', [p.attachment_id, p.store_id]);
        if (!a || !a.storage_path) throw new HttpError(404, 'This attachment was not saved (too big, or a file type that is not kept).');
        return ok({ url: await d.files.signedUrl(a.storage_path, 300), is_image: a.is_image, filename: a.filename });
      }
      case 'link_order': {
        // The owner vouches for an order when the customer wrote from a different email than they bought with.
        await member(true);
        const [t] = await d.db.q<Any>('select t.*, c.email as customer_email from tickets t join customers c on c.id = t.customer_id where t.id = $1 and t.store_id = $2', [p.ticket_id, p.store_id]);
        if (!t) throw new HttpError(404, 'Thread not found');
        const found = await shopifyFor(d, await loadCreds(d, p.store_id)).ordersByNumber(String(p.order_number ?? ''));
        if (!found.length) throw bad('No order with that number was found in Shopify.');
        const exact = found.filter((x) => x.name.replace(/\W/g, '').toLowerCase() === String(p.order_number).replace(/\W/g, '').toLowerCase());
        if (found.length > 1 && exact.length !== 1) throw bad(`More than one order has that number: ${found.map((x) => x.name).join(', ')}. Type it exactly as Shopify shows it.`);
        const o = exact[0] ?? found[0];
        const facts = { ...(t.facts ?? { customerEmail: t.customer_email, membership: null, pastActions: [] }), order: o, orderVerified: true, orderMismatch: false, pinned: true };
        await d.db.q(`update tickets set facts = $2::text::jsonb, order_verified = true, order_number = $3, shopify_order_id = $4, product = $5, amount = $6, tracking_url = $7 where id = $1`, [t.id, JSON.stringify(facts), o.name.replace('#', ''), o.legacyId, o.product, Number(o.total), o.trackingUrl]);
        await event(d, p.store_id, t.id, 'lookup', `Order ${o.name} linked by you`, `Placed with ${o.email}`);
        return ok({ order: o });
      }
      default: throw bad('Unknown action.');
    }
  });
}

// =====================================================================================
// mail-oauth: Google / Microsoft send the browser back here after sign-in
// =====================================================================================
import { readState } from './crypto.ts';
import { googleExchange, GoogleMail } from './mail/google.ts';
import { microsoftExchange, MicrosoftMail } from './mail/microsoft.ts';

export async function handleOAuthCallback(d: Deps, query: Record<string, string>): Promise<{ redirect: string } | { status: number; text: string }> {
  const st = await readState(master(d), query.state ?? '', d.now());
  if (!st) return { status: 400, text: 'This sign-in link is too old or was changed. Go back to the app and click Connect again.' };
  const back = (msg: string, good: boolean) => { const base = String(st.r || d.env('APP_URL') || ''); if (!base) return { status: good ? 200 : 400, text: msg + ' You can close this tab.' }; const u = new URL(base); u.hash = `connect?${good ? 'connected' : 'error'}=${encodeURIComponent(msg)}`; return { redirect: u.toString() }; };
  // only pages we were told about: the app's own address
  const app = d.env('APP_URL'); if (st.r && app && new URL(st.r).origin !== new URL(app).origin) st.r = app;
  if (query.error) return back(query.error === 'access_denied' ? 'Sign-in was cancelled. Nothing was connected.' : `Sign-in failed (${String(query.error).slice(0, 80)}).`, false);
  if (!query.code) return back('Sign-in did not finish. Nothing was connected.', false);
  try {
    const [m] = await d.db.q<Any>(`select role from store_members where store_id = $1 and user_id = $2`, [st.s, st.u]);
    if (!m || m.role !== 'owner') return back('Only a store owner can connect an inbox.', false);
    const redirect = `${d.env('SUPABASE_URL')}/functions/v1/mail-oauth`;
    const provider: 'google' | 'microsoft' = st.p === 'microsoft' ? 'microsoft' : 'google';
    const oa = oauthApp(d, provider);
    const tok = provider === 'google' ? await googleExchange(d.fetch, oa, redirect, query.code) : await microsoftExchange(d.fetch, oa, redirect, query.code);
    const plug = provider === 'google' ? new GoogleMail(oa, { refreshToken: tok.refreshToken }, d.fetch, d.now) : new MicrosoftMail(oa, { refreshToken: tok.refreshToken }, d.fetch, d.now);
    const email = (await plug.profile()).email;
    if (!email) return back('Signed in, but the email address could not be read.', false);
    await onlyHere(d, st.s, email);
    // signed in again after it stopped working: carry on where it stopped, so nothing that arrived meanwhile is missed
    const [was] = await d.db.q<Any>(`select cursor, start_at from mail_connections where store_id = $1 and email = $2 and provider = $3 and status <> 'disconnected' and cursor is not null`, [st.s, email, provider]);
    const cursor = was?.cursor ?? await plug.startCursor(null), startAt = new Date(was?.start_at ?? d.now()).toISOString();
    const secret = plug.newSecret?.() ?? { refreshToken: tok.refreshToken };
    await d.db.q(`insert into mail_connections (store_id, provider, email, config, secret_enc, cursor, start_at, status, last_ok_at) values ($1, $2, $3, '{}'::jsonb, $4, $5::text::jsonb, $6, 'active', now())
      on conflict (store_id, email) do update set provider = excluded.provider, secret_enc = excluded.secret_enc, cursor = excluded.cursor, start_at = excluded.start_at, status = 'active', last_error = null, last_ok_at = now()`,
      [st.s, provider, email, await seal(master(d), secret), JSON.stringify(cursor), startAt]);
    await event(d, st.s, null, 'lookup', `Inbox connected: ${email}`, 'Only mail that arrives from now on is read. Nothing in the inbox is changed.');
    return back(`${email} is connected.`, true);
  } catch (e) { return back(errText(e), false); }
}
