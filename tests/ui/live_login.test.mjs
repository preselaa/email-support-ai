// The real (non-demo) path in a browser: login → second code → data from Supabase → approve.
// Supabase itself is replaced by a pretend server inside the test, answering in the same shapes Supabase uses.
// This checks the wiring (js/auth.js, js/backend.js). A real Supabase project is still on James's list: TODO-JAMES.md.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { readFileSync, existsSync } from 'node:fs';
import { extname, join, normalize } from 'node:path';
import { chromium } from 'playwright';

const root = new URL('../../', import.meta.url).pathname;
let server, browser, base;
const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
const jwt = (aal) => `${b64({ alg: 'HS256', typ: 'JWT' })}.${b64({ sub: 'u1', email: 'james@example.com', aal, amr: [{ method: aal === 'aal2' ? 'totp' : 'password', timestamp: 1 }], exp: Math.floor(Date.now() / 1000) + 3600, role: 'authenticated' })}.sig`;
const user = { id: 'u1', aud: 'authenticated', email: 'james@example.com', factors: [{ id: 'f1', factor_type: 'totp', status: 'verified', friendly_name: 'x' }] };
const session = (aal) => ({ access_token: jwt(aal), token_type: 'bearer', expires_in: 3600, refresh_token: 'r-' + aal, user });
const store = { id: 's1', slug: 'presela', name: 'Presela', support_email: 'support@presela.com', color: '#3b82f6', paused: false, rep_hourly_rate: 17, minutes_per_email: 4, ai_monthly_limit_usd: 20, auto_daily_cap: 50, signature: 'Presela Support', tone: 'Friendly & short', created_at: '2026-12-01T00:00:00Z' };
const arrive = { on: false };
const ticket = { id: 't1', store_id: 's1', customer_id: 'c1', status: 'pending', category: 'tracking', subject: 'Where is <b>my</b> order?', source: 'mail', urgent: false, confidence: 0.93, ai_draft: 'Hi Dana,\n\nYour order #48213 is on its way.\n\nPresela Support', draft_original: 'x', draft_flags: [], order_verified: true, order_number: '48213', product: 'Magnetic Pickup Tool', amount: 24.95,
  facts: { customerEmail: 'dana@example.com', orderVerified: true, order: { name: '#48213', product: 'Magnetic Pickup Tool', total: '24.95', fulfillment: 'FULFILLED', trackingUrl: 'https://track.example/1', address: '12 Oak St, Tampa FL 33602' }, membership: null, pastActions: [] },
  created_at: new Date(Date.now() - 3600_000).toISOString(), updated_at: new Date(Date.now() - 3500_000).toISOString(), customers: { id: 'c1', name: 'Dana <i>Lee</i>', email: 'dana@example.com' },
  messages: [{ id: 'm1', direction: 'in', body: 'Hi, where is my order?', sent_by: 'customer', created_at: new Date(Date.now() - 3600_000).toISOString(), from_name: 'Dana', unchanged: null, attachments: [] }] };

before(async () => {
  const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css' };
  server = http.createServer((req, res) => { let p = normalize(decodeURIComponent(new URL(req.url, 'http://x').pathname)); if (p === '/') p = '/index.html'; const f = join(root, p); if (!f.startsWith(root) || !existsSync(f)) { res.writeHead(404); return res.end(); } res.writeHead(200, { 'Content-Type': types[extname(f)] || 'application/octet-stream' }); res.end(readFileSync(f)); });
  await new Promise((r) => server.listen(0, '127.0.0.1', r)); base = `http://127.0.0.1:${server.address().port}/`;
  const chrome = ['/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser'].find(existsSync);
  browser = await chromium.launch({ ...(chrome ? { executablePath: chrome } : {}), args: ['--no-sandbox', '--no-proxy-server', '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1'] });      // this browser can reach nothing but this machine
});
after(async () => { await browser?.close(); server?.close(); });

test('real path: password, then the second code, then the owner sees their store; a wrong password or code gets nowhere', async () => {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  const page = await ctx.newPage(); const errors = [], calls = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.route(/fonts\.(googleapis|gstatic)\.com/, (r) => r.abort());
  await page.route(/supabase\.co/, async (route) => {
    const req = route.request(), u = new URL(req.url()), body = req.postDataJSON?.() ?? null, auth = req.headers().authorization ?? '';
    const json = (b, status = 200) => route.fulfill({ status, contentType: 'application/json', headers: { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*' }, body: JSON.stringify(b) });
    if (req.method() === 'OPTIONS') return json({});
    calls.push(`${req.method()} ${u.pathname}${body?.action ? ' ' + body.action : body?.type ? ' ' + body.type : ''}`);
    if (u.pathname === '/auth/v1/token') return body.password === 'correct horse battery' ? json(session('aal1')) : json({ error: 'invalid_grant', error_description: 'Invalid login credentials', msg: 'Invalid login credentials' }, 400);
    if (u.pathname === '/auth/v1/user') return json(user);
    if (u.pathname === '/auth/v1/factors/f1/challenge') return json({ id: 'ch1', type: 'totp', expires_at: Math.floor(Date.now() / 1000) + 300 });
    if (u.pathname === '/auth/v1/factors/f1/verify') return body.code === '123456' ? json(session('aal2')) : json({ code: 'mfa_verification_failed', msg: 'Invalid TOTP code entered' }, 422);
    const aal2 = auth.includes(jwt('aal2').split('.')[1].slice(0, 30));
    if (u.pathname.startsWith('/functions/v1/process-inbox')) { calls.push('SCAN'); if (arrive.on) { ticket.subject = 'Brand new from the inbox'; ticket.updated_at = new Date().toISOString(); } return json({ ok: true }); }
    if (u.pathname.startsWith('/functions/v1/')) {
      if (!aal2) return json({ error: 'Enter the code from your authenticator app first.', need_mfa: true }, 403);
      if (body.action === 'whoami') return json({ ok: true, email: 'james@example.com', user_id: 'u1', mfa_required: true, mfa_ok: true, stores: [{ store_id: 's1', role: 'owner' }], can_create_store: true });
      if (body.action === 'status') return json({ ok: true, role: 'owner', has: { shopify: true, reign: false, ai: true }, connections: [], health: { stuck_jobs: 0, unsure_sends: 0, unsure_actions: 0, mail_errors: 0 }, people: [], invites: [], presets: {}, encryption_ready: true });
      if (body.type === 'send_reply') { ticket.status = 'resolved'; ticket.resolution = 'you_edited'; return json({ ok: true, unchanged: false }); }
      return json({ ok: true });
    }
    if (u.pathname.startsWith('/rest/v1/')) {
      if (!aal2) return json([]);                              // what the database does without the second code: nothing
      const t = u.pathname.split('/').pop(), one = (req.headers().accept ?? '').includes('vnd.pgrst.object');
      if (t === 'stores') return json([store]);
      if (t === 'tickets') return json(one ? ticket : [ticket]);
      if (t === 'playbook') return json([{ store_id: 's1', id: 'tracking', sort: 1, name: 'Where is my order', icon: 'truck', color: '#3b82f6', mode: 'draft', rule: 'r', example: 'e', action_type: null }]);
      if (t === 'support_stats') return json({ emails_today: 1, pending: 1, escalated: 0, replies_30d: 0, money_saved_30d: '0', hours_saved_30d: '0', ai_cost_30d: '0', ai_cost_today: '0', ai_cost_month: '0' });
      if (t === 'health') return json({ stuck_jobs: 0, unsure_sends: 0, unsure_actions: 0, mail_errors: 0, last_mail_check: null });
      return json([]);
    }
    return json({}, 404);
  });
  await page.goto(base);
  await page.waitForSelector('#authOverlay:not([hidden])');
  await page.fill('#authEmail', 'james@example.com'); await page.fill('#authPassword', 'wrong'); await page.click('#authSubmit');
  await page.waitForFunction(() => /Wrong email or password/.test(document.querySelector('#authMsg').textContent));
  assert.equal(await page.locator('#app').isHidden(), true);
  await page.fill('#authPassword', 'correct horse battery'); await page.click('#authSubmit');
  await page.waitForSelector('#authCode:not([hidden])');
  assert.match(await page.locator('#authTitle').innerText(), /Enter your code/);
  assert.equal(await page.locator('#app').isHidden(), true, 'a password alone shows nothing');
  await page.fill('#authCode', '000000'); await page.click('#authSubmit');
  await page.waitForFunction(() => /code was not right/.test(document.querySelector('#authMsg').textContent));
  await page.fill('#authCode', '123456'); await page.click('#authSubmit');
  await page.waitForSelector('#needsList .approval');
  assert.match(await page.locator('#aiCost').innerText(), /AI today: \$\d+\.\d\d\s+This month: \$\d+\.\d\d/);
  // new mail appears without touching anything, and a refresh stays on the same screen and email
  await page.click('#menuBtn'); await page.click('[data-view="inbox"]'); await page.click('#ticketList .ticket');
  arrive.on = true;
  await page.waitForSelector('#ticketList .ticket:has-text("Brand new from the inbox")', { timeout: 35000 });
  assert.ok(calls.includes('SCAN'), 'the open page asks the server to look in the inbox');
  await page.reload();
  await page.waitForSelector('#ticketDetail .thread-head');
  assert.match(await page.locator('#viewTitle').innerText(), /Inbox/);
  await page.click('#menuBtn'); await page.click('[data-view="needs"]'); await page.waitForSelector('#needsList .approval');
  assert.equal(await page.locator('#authOverlay').isHidden(), true);
  assert.equal(await page.locator('#demoBar').isHidden(), true, 'no DEMO label on real data');
  assert.match(await page.locator('#storeSwitch').innerText(), /Presela/);
  const card = page.locator('#needsList .approval').first();
  assert.match(await card.locator('b').first().innerText(), /Dana <i>Lee<\/i>/, 'text from the database is shown as text');
  assert.equal(await page.locator('#needsList i:not([data-lucide]):not(.lucide), #needsList b > b').count(), 0);
  await card.locator('.reply-edit').fill('Hi Dana,\n\nIt ships tomorrow.\n\nPresela Support');
  await card.locator('[data-do="send"]').tap(); await card.locator('[data-do="send"]').tap();
  await page.waitForFunction(() => /Email sent to Dana/.test(document.querySelector('#toasts').innerText));
  assert.ok(calls.includes('POST /functions/v1/take-action send_reply'));
  assert.ok(calls.includes('POST /functions/v1/store-admin whoami'));
  assert.equal(calls.some((c) => /rest\/v1\/.*(PATCH|DELETE)/.test(c) || /^(PATCH|DELETE|PUT) \/rest/.test(c)), false, 'the browser never writes to the database directly');
  assert.deepEqual(errors, []);
  await ctx.close();
});
