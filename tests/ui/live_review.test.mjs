// Safety review of the real (non-demo) screens. Supabase is a pretend server inside the test; the browser can reach nothing else.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { readFileSync, existsSync } from 'node:fs';
import { extname, join, normalize } from 'node:path';
import { chromium } from 'playwright';

const root = new URL('../../', import.meta.url).pathname;
let server, browser, base;
const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
const jwt = (aal) => `${b64({ alg: 'HS256', typ: 'JWT' })}.${b64({ sub: 'u1', email: 'james@example.com', aal, amr: [{ method: 'password', timestamp: 1 }], exp: Math.floor(Date.now() / 1000) + 3600, role: 'authenticated' })}.sig`;
const user = { id: 'u1', aud: 'authenticated', email: 'james@example.com', factors: [{ id: 'f1', factor_type: 'totp', status: 'verified', friendly_name: 'x' }] };
const session = (aal) => ({ access_token: jwt(aal), token_type: 'bearer', expires_in: 3600, expires_at: Math.floor(Date.now() / 1000) + 3600, refresh_token: 'r-' + aal, user });
const store = { id: 's1', name: 'Presela', support_email: 'support@presela.com', color: '#3b82f6', paused: false, rep_hourly_rate: 17, minutes_per_email: 4, ai_monthly_limit_usd: 20, auto_daily_cap: 50, signature: 'x', tone: 'Friendly & short', timezone: 'America/New_York', created_at: '2026-12-01T00:00:00Z' };
const mk = (id, o = {}) => ({ id, store_id: 's1', customer_id: 'c-' + id, status: 'resolved', category: 'tracking', subject: 'Subject ' + id, source: 'mail', ai_draft: 'Hi there.', draft_original: 'Hi there.', draft_flags: [], facts: null, order_verified: false, created_at: '2026-12-29T10:00:00Z', updated_at: '2026-12-29T10:00:00Z',
  customers: { id: 'c-' + id, name: 'Customer ' + id, email: id + '@example.com' }, messages: [{ id: 'm-' + id, direction: 'in', body: 'Hello from ' + id, sent_by: 'customer', created_at: '2026-12-29T10:00:00Z', attachments: [] }], ...o });

before(async () => {
  const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css' };
  server = http.createServer((req, res) => { let p = normalize(decodeURIComponent(new URL(req.url, 'http://x').pathname)); if (p === '/') p = '/index.html'; const f = join(root, p); if (!f.startsWith(root) || !existsSync(f)) { res.writeHead(404); return res.end(); } res.writeHead(200, { 'Content-Type': types[extname(f)] || 'application/octet-stream' }); res.end(readFileSync(f)); });
  await new Promise((r) => server.listen(0, '127.0.0.1', r)); base = `http://127.0.0.1:${server.address().port}/`;
  const chrome = ['/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser'].find(existsSync);
  browser = await chromium.launch({ ...(chrome ? { executablePath: chrome } : {}), args: ['--no-sandbox', '--no-proxy-server', '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1'] });
});
after(async () => { await browser?.close(); server?.close(); });

/** Opens the real app, already logged in (unless `hash` brings its own session). `fn` answers the edge functions, `rows` the database reads. */
async function open({ hash = '', loggedIn = true, tickets = [], fn = () => null, rows = {}, view } = {}) {
  const ctx = await browser.newContext({ viewport: { width: 1366, height: 900 } }); const page = await ctx.newPage(); const calls = [], errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  if (loggedIn) await ctx.addInitScript((s) => { if (!localStorage.getItem('sb-hlhnbdgstbrhlhojadsy-auth-token')) localStorage.setItem('sb-hlhnbdgstbrhlhojadsy-auth-token', JSON.stringify(s)); }, session('aal2'));
  await page.route(/fonts\.(googleapis|gstatic)\.com/, (r) => r.abort());
  await page.route(/supabase\.co/, async (route) => {
    const req = route.request(), u = new URL(req.url()), body = req.postDataJSON?.() ?? null, aal2 = (req.headers().authorization ?? '').includes(jwt('aal2').split('.')[1].slice(0, 60));
    const json = (b, status = 200) => route.fulfill({ status, contentType: 'application/json', headers: { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*' }, body: JSON.stringify(b) });
    if (req.method() === 'OPTIONS') return json({});
    calls.push({ m: req.method(), p: u.pathname, q: decodeURIComponent(u.search), body });
    if (u.pathname === '/auth/v1/user' && req.method() === 'PUT') return aal2 ? json(user) : json({ code: 'insufficient_aal', msg: 'AAL2 session is required to update email or password when MFA is enabled.' }, 401);
    if (u.pathname === '/auth/v1/user') return json(user);
    if (u.pathname.endsWith('/challenge')) return json({ id: 'ch1', type: 'totp', expires_at: Math.floor(Date.now() / 1000) + 300 });
    if (u.pathname.endsWith('/verify')) return json(session('aal2'));
    if (u.pathname.startsWith('/functions/v1/')) {
      const x = fn(body); if (x) return typeof x.status === 'number' ? json(x.body, x.status) : json(x);
      if (body.action === 'whoami') return json({ ok: true, email: 'james@example.com', user_id: 'u1', mfa_required: true, mfa_ok: true, stores: [{ store_id: 's1', role: 'owner' }], can_create_store: true });
      if (body.action === 'status') return json({ ok: true, role: 'owner', has: { shopify: true, reign: true, reign_meta: { mode: 'live' }, ai: true }, connections: [{ id: 'k', provider: 'imap', email: 'a@b.co', status: 'active', last_ok_at: new Date().toISOString(), start_at: new Date().toISOString() }], health: { stuck_jobs: 0, unsure_sends: 0, unsure_actions: 0, mail_errors: 0, last_mail_check: new Date().toISOString() }, people: [], invites: [], presets: {}, encryption_ready: true });
      if (body.action === 'test') return json({ ok: true, results: ['shopify', 'reign', 'ai'].map((service) => ({ service, ok: true, detail: 'ok' })) });
      return json({ ok: true });
    }
    if (u.pathname.startsWith('/rest/v1/')) {
      const t = u.pathname.split('/').pop(), one = (req.headers().accept ?? '').includes('vnd.pgrst.object'), q = decodeURIComponent(u.search);
      if (t === 'stores') return json([store]);
      if (t === 'tickets') {
        if (one) return json(tickets.find((x) => q.includes(x.id)));
        let list = [...tickets].sort((a, b) => b.updated_at.localeCompare(a.updated_at));
        if (/status=in/.test(q)) list = list.filter((x) => ['pending', 'escalated', 'open'].includes(x.status)); else if (/id=in/.test(q)) list = list.filter((x) => q.includes(`"${x.id}"`) || q.includes(x.id));
        return json(list.slice(0, Number(/limit=(\d+)/.exec(q)?.[1] ?? 1000)));
      }
      if (t === 'playbook') return json([{ store_id: 's1', id: 'tracking', sort: 1, name: 'Where is my order', icon: 'truck', color: '#3b82f6', mode: 'draft', rule: 'r', example: 'e', action_type: null }]);
      if (t === 'support_stats' || t === 'health') return json({ emails_today: 1, stuck_jobs: 0, unsure_sends: 0, unsure_actions: 0, mail_errors: 0 });
      return json(rows[t] ?? []);
    }
    return json({}, 404);
  });
  await page.goto(base + hash);
  if (view) { await page.waitForFunction(() => window.App?.S?.data); await page.evaluate((v) => window.App.go(v), view); }
  return { page, calls, errors, close: () => ctx.close(), toast: () => page.locator('#toasts').innerText() };
}

test('a draft that needs the owner is shown even when 200 newer threads came in after it', async () => {
  const s = await open({ view: 'needs', tickets: [mk('old1', { status: 'pending', updated_at: '2026-11-01T10:00:00Z' }), ...Array.from({ length: 230 }, (_, i) => mk('n' + i, { status: i % 2 ? 'skipped' : 'resolved', updated_at: new Date(Date.parse('2026-12-29T10:00:00Z') + i * 1000).toISOString() }))] });
  await s.page.waitForSelector('#needsList .approval');
  assert.match(await s.page.locator('#needsList').innerText(), /Customer old1/);
  assert.deepEqual(s.errors, []); await s.close();
});
test('sending passes along which email was on the screen; if a newer one came in, it is shown and nothing is called "sent"', async () => {
  const t = mk('t1', { status: 'pending' });
  const s = await open({ view: 'needs', tickets: [t], fn: (b) => { if (b.type !== 'send_reply') return null; t.messages.push({ id: 'm-new', direction: 'in', body: 'Actually, cancel it', sent_by: 'customer', created_at: '2026-12-30T10:00:00Z', attachments: [] }); return { status: 409, body: { error: 'A newer email from this customer came in after this draft was written. Nothing was sent. Reload to see it.', newer: true } }; } });
  const b = s.page.locator('#needsList [data-do="send"]').first(); await b.click(); await b.click();
  await s.page.waitForFunction(() => /newer email/.test(document.querySelector('#toasts').innerText));
  assert.equal(s.calls.find((c) => c.body?.type === 'send_reply').body.for_message, 'm-t1');
  await s.page.waitForFunction(() => /Actually, cancel it/.test(document.querySelector('#needsList').innerText));
  assert.doesNotMatch(await s.toast(), /Email sent/); await s.close();
});
test('a pasted reply that says "refunded" is not copied before the refund is done', async () => {
  const s = await open({ view: 'needs', tickets: [mk('p1', { status: 'pending', source: 'paste' })], fn: (b) => (b.type === 'check_reply' ? { ok: true, blocked: /refunded/.test(b.body), flags: [{ code: 'claim_refund', level: 'block', text: 'This reply says a refund was made, but nothing shows it was done.' }] } : null) });
  await s.page.locator('#needsList .reply-edit').first().fill("Hi, I've refunded you.");
  await s.page.locator('#needsList [data-do="copy"]').first().click();
  await s.page.waitForSelector('.modal'); assert.match(await s.page.locator('.modal').innerText(), /Not copied yet[\s\S]*nothing shows/);
  assert.doesNotMatch(await s.toast(), /Copied/); await s.close();
});
test('a password reset asks for the second code first (Supabase refuses it otherwise)', async () => {
  const s = await open({ loggedIn: false, hash: `#access_token=${jwt('aal1')}&refresh_token=r&expires_in=3600&token_type=bearer&type=recovery` });
  await s.page.waitForSelector('#authCode:not([hidden])'); await s.page.fill('#authCode', '123456'); await s.page.click('#authSubmit');
  await s.page.waitForSelector('#authPassword:not([hidden])'); assert.match(await s.page.locator('#authTitle').innerText(), /Choose a password/);
  await s.page.fill('#authPassword', 'correct horse battery staple'); await s.page.click('#authSubmit');
  await s.page.waitForSelector('#app:not([hidden])');
  assert.ok(s.calls.some((c) => c.m === 'PUT' && c.p === '/auth/v1/user')); assert.deepEqual(s.errors, []); await s.close();
});
test('an old invitation or reset link says so instead of just showing the login', async () => {
  const s = await open({ loggedIn: false, hash: '#error=access_denied&error_code=otp_expired&error_description=Email+link+is+invalid+or+has+expired' });
  await s.page.waitForFunction(() => /too old or was already used/.test(document.querySelector('#authMsg').textContent)); await s.close();
});
test('the checklist is not "green" with a practice Reign key, or with a key that stopped working', async () => {
  const status = (mode) => ({ ok: true, role: 'owner', has: { shopify: true, reign: true, reign_meta: { mode }, ai: true }, connections: [{ id: 'k', provider: 'imap', email: 'a@b.co', status: 'active', start_at: new Date().toISOString() }], health: { stuck_jobs: 0, unsure_sends: 0, unsure_actions: 0, mail_errors: 0, last_mail_check: new Date().toISOString() }, people: [], invites: [], presets: {}, encryption_ready: true });
  const see = async (o) => { const s = await open({ view: 'checklist', ...o }); await s.page.waitForFunction(() => /left before going live|Everything is green|Ready for Paste/.test(document.querySelector('#checklist').innerText)); const t = await s.page.locator('#checklist').innerText(); await s.close(); return t; };
  assert.match(await see({}), /Everything is green/);
  const paste = await see({ fn: (b) => (b.action === 'status' ? { ...status('live'), connections: [] } : null) }); assert.match(paste, /Ready for Paste an Email/); assert.doesNotMatch(paste, /Everything is green/);
  assert.match(await see({ fn: (b) => (b.action === 'status' ? status('test') : null) }), /1 thing left before going live/);
  const broken = await see({ fn: (b) => (b.action === 'test' ? { ok: true, results: [{ service: 'shopify', ok: false, detail: 'Shopify would not give a token (401).' }] } : null) });
  assert.match(broken, /1 thing left/); assert.match(broken, /would not give a token/);
});
test('refunding the same charge again asks first, and says how much was already refunded', async () => {
  const seen = [];
  const s = await open({ view: 'inbox', tickets: [mk('r1', { status: 'pending', suggested_action: 'refund' })], fn: (b) => {
    if (b.type === 'action_preview') return { ok: true, reign: { connected: true, sandbox: true }, shopify: { connected: true }, order: null, actions: [], membership: { memberships: [{ id: 'x', status: 'never_enrolled' }], charges: [{ orderId: 'ord_1', createdAt: '2026-12-13', total: { amount: 3999 }, refunded: { amount: 1000 }, refundable: 2999 }] } };
    if (b.type === 'refund') { seen.push(b.again_after ?? null); return b.again_after ? { ok: true, status: 'done', message: '$5.00 refunded', action: { id: 'a2' } } : { ok: true, already: true, status: 'done', message: 'This was already done.', refundable: 2999, action: { id: 'a1', amount_cents: 1000, created_at: '2026-12-30T10:00:00Z' } }; }
    return null; } });
  await s.page.locator('#ticketList .ticket').first().click(); await s.page.waitForSelector('[data-refund]');
  assert.equal(await s.page.locator('[data-cancel]').count(), 0, 'no Cancel button for a membership that never started');
  await s.page.locator('[data-refund]').click(); await s.page.locator('.modal [data-k="amount"]').fill('5'); await s.page.locator('.modal [data-r="1"]').click();
  await s.page.waitForFunction(() => /Refund \$5\.00\?/.test(document.querySelector('.modal-title')?.textContent || '')); await s.page.locator('.modal [data-r="1"]').last().click();
  await s.page.waitForFunction(() => [...document.querySelectorAll('.modal')].some((m) => /second time/.test(m.textContent)));
  assert.match(await s.page.locator('.modal').last().innerText(), /\$10\.00 was already refunded/); await s.page.locator('.modal [data-r="1"]').last().click();
  await s.page.waitForFunction(() => /\$5\.00 refunded/.test(document.querySelector('#toasts').innerText));
  assert.deepEqual(seen, [null, 'a1']); await s.close();
});
