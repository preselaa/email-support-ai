// Step 9: the screens, in a real browser (Chrome), at desktop and phone size.
// The screens run on the demo backend here (made-up data in the browser), so no real service is touched.
// Run with:  npm run test:ui     (needs Chrome or Playwright's browser installed)
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { readFileSync, existsSync, mkdirSync } from 'node:fs';
import { extname, join, normalize } from 'node:path';
import { chromium } from 'playwright';

const root = new URL('../../', import.meta.url).pathname;
const SHOTS = process.env.UI_SHOTS || '';
const VIEWS = ['needs', 'paste', 'inbox', 'live', 'customers', 'dashboard', 'analytics', 'checklist', 'connect', 'playbook', 'automations', 'health', 'settings'];
let server, browser, base;

before(async () => {
  const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css' };
  server = http.createServer((req, res) => { let p = normalize(decodeURIComponent(new URL(req.url, 'http://x').pathname)); if (p === '/') p = '/index.html'; const f = join(root, p); if (!f.startsWith(root) || !existsSync(f)) { res.writeHead(404); return res.end(); } res.writeHead(200, { 'Content-Type': types[extname(f)] || 'application/octet-stream' }); res.end(readFileSync(f)); });
  await new Promise((r) => server.listen(0, '127.0.0.1', r)); base = `http://127.0.0.1:${server.address().port}/`;
  const chrome = ['/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser'].find(existsSync);
  browser = await chromium.launch({ ...(chrome ? { executablePath: chrome } : {}), args: ['--no-sandbox', '--no-proxy-server', '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1'] });      // this browser can reach nothing but this machine
  if (SHOTS) mkdirSync(SHOTS, { recursive: true });
});
after(async () => { await browser?.close(); server?.close(); });

async function open(size = 'desktop', { demo = true, prepare } = {}) {
  const phone = size === 'phone';
  const ctx = await browser.newContext({ viewport: phone ? { width: 390, height: 844 } : { width: 1366, height: 900 }, isMobile: phone, hasTouch: phone });
  if (demo) await ctx.addInitScript(() => { sessionStorage.setItem('psa_demo', '1'); window.__NO_DEMO_TIMER__ = true; });
  const page = await ctx.newPage(); const errors = [];
  page.on('console', (m) => { if (m.type() === 'error' && !/fonts\.g|ERR_FAILED|ERR_INTERNET|ERR_NAME|net::/.test(m.text())) errors.push(m.text()); });
  page.on('pageerror', (e) => errors.push('PAGE ERROR: ' + e.message));
  await page.route(/fonts\.(googleapis|gstatic)\.com|supabase\.co/, (r) => r.abort());       // nothing leaves the machine
  await page.goto(base);
  if (demo) { await page.waitForFunction(() => window.App?.S?.data); if (prepare) { await page.evaluate(prepare); await page.evaluate(() => window.App.reload()); } }
  const go = async (v) => { await page.evaluate((x) => window.App.go(x), v); await page.waitForTimeout(350); };
  return { page, errors, go, close: () => ctx.close() };
}
const text = (page, sel) => page.locator(sel).first().innerText();

test('bug 6: a bad sender name, subject, email body or feed line cannot run code anywhere in the dashboard', async () => {
  const s = await open('desktop', { prepare: () => {
    const B = window.App.B;
    B._inject({ status: 'escalated', category: 'chargeback', customer: { name: 'Urgent Person', first: 'Urgent', email: 'urgent@example.com', color: '#3b82f6' } });      // an urgent email always sits above the bad one
    B._inject({ subject: '<script>window.__xss = "subject"</script><img src=x onerror="window.__xss=\'subject-img\'">', body: '<img src=x onerror="window.__xss=\'body\'"><svg onload="window.__xss=\'svg\'">', status: 'pending',
      customer: { name: '"><img src=x onerror="window.__xss=\'name\'">', first: '<b onmouseover=alert(1)>x</b>', email: 'x"onmouseover="window.__xss=1"@evil.example', color: 'red;background:url(javascript:window.__xss=2)' },
      reply: '</textarea><script>window.__xss = "draft"</script>', product: '<img src=x onerror="window.__xss=\'product\'">', thread: [{ from: 'customer', text: '<img src=x onerror="window.__xss=\'thread\'">', time: new Date() }] });
    B._event('received', 'Email received from <img src=x onerror="window.__xss=\'feed\'">', '"<script>window.__xss=\'feed-sub\'</script>"');
  } });
  for (const v of ['needs', 'inbox', 'live', 'customers', 'dashboard', 'analytics']) {
    await s.go(v);
    if (v === 'inbox') { await s.page.locator('#ticketList .ticket', { hasText: '<script>' }).first().click(); await s.page.waitForTimeout(300); }
    if (v === 'customers') { await s.page.locator('#customerList .ticket', { hasText: '<img src=x' }).first().click(); await s.page.waitForTimeout(200); }
    assert.equal(await s.page.evaluate(() => window.__xss), undefined, `code ran on the ${v} screen`);
    assert.equal(await s.page.locator('img[src="x"], svg[onload], script:not([src])').count(), 0, `a tag from an email became real on the ${v} screen`);
  }
  await s.go('needs');
  const bad = s.page.locator('#needsList .approval', { hasText: '<img src=x onerror' }).first();          // found by its text: urgent emails can sit above it
  assert.match(await bad.locator('b').first().innerText(), /<img src=x onerror/, 'the name is shown as plain text instead');
  assert.equal(await bad.locator('.reply-edit').inputValue(), '</textarea><script>window.__xss = "draft"</script>');
  assert.deepEqual(s.errors, []);
  await s.close();
});

test('the browser itself refuses inline code on this page (content security policy)', async () => {
  const s = await open('desktop');
  await s.page.evaluate(() => { const d = document.createElement('div'); d.innerHTML = '<img src="data:image/png;base64,AAAA" onerror="window.__inline = 1">'; document.body.appendChild(d); const sc = document.createElement('script'); sc.textContent = 'window.__inline2 = 1'; document.body.appendChild(sc); });
  await s.page.waitForTimeout(300);
  assert.equal(await s.page.evaluate(() => window.__inline ?? window.__inline2), undefined);
  await s.close();
});

test('bug 5: the real app shows only a login screen. No data, no "create account", no way in without logging in', async () => {
  const s = await open('desktop', { demo: false });
  await s.page.waitForSelector('#authOverlay:not([hidden])');
  assert.equal(await s.page.locator('#app').isHidden(), true);
  assert.equal(await s.page.locator('#needsList .approval, .ticket, .feed-item').count(), 0);
  assert.doesNotMatch(await text(s.page, '#authOverlay'), /create account|sign up/i);
  assert.match(await text(s.page, '#authOverlay'), /Invite only/);
  await s.close();
});

test('the demo wears a clear DEMO label on every screen', async () => {
  const s = await open('desktop');
  for (const v of VIEWS) { await s.go(v); assert.equal(await s.page.locator('#demoBar').isVisible(), true, v); }
  assert.match(await text(s.page, '#demoBar'), /DEMO[\s\S]*Nothing here is real/);
  await s.close();
});

for (const size of ['desktop', 'phone']) {
  test(`step 9 (${size}): every screen opens with no errors, fits the screen, and never shows "NaN" or "undefined"`, async () => {
    const s = await open(size);
    for (const v of VIEWS) {
      await s.go(v); await s.page.waitForTimeout(250);
      if (v === 'inbox') { await s.page.locator('#ticketList .ticket').first().click(); await s.page.waitForTimeout(500); }
      const body = await s.page.locator('.view.active').innerText();
      assert.doesNotMatch(body, /NaN|undefined|\[object Object\]/, `${v}: ${body.match(/.{0,40}(NaN|undefined|\[object Object\]).{0,40}/)?.[0]}`);
      const over = await s.page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
      assert.ok(over <= 1, `${v} is ${over}px wider than the ${size} screen`);
      if (SHOTS) await s.page.screenshot({ path: `${SHOTS}/${size}-${v}.png` });
    }
    assert.deepEqual(s.errors, []);
    await s.close();
  });
}

test('with no emails at all, every screen says what to do next, and nothing shows "NaN%"', async () => {
  const s = await open('phone', { prepare: () => window.App.B._empty() });
  for (const v of VIEWS) { await s.go(v); const body = await s.page.locator('.view.active').innerText(); assert.doesNotMatch(body, /NaN|undefined/, v); assert.ok(body.trim().length > 20, `${v} is not blank`); }
  await s.go('needs'); assert.match(await text(s.page, '#needsList'), /All caught up|No emails yet/);
  await s.go('dashboard'); assert.equal(await text(s.page, '#autoRate'), '—');
  await s.go('inbox'); assert.match(await text(s.page, '#ticketList'), /No emails yet/);
  await s.go('analytics'); assert.match(await text(s.page, '#issueTable'), /Numbers appear here once real emails come in/);
  assert.deepEqual(s.errors, []);
  await s.close();
});

test('phone: approving a draft takes two taps', async () => {
  const s = await open('phone', { prepare: () => window.App.B._inject({ status: 'pending', category: 'product_q', reply: 'Hi there,\n\nYes, it ships in 24 hours.\n\nDemo Store Support', customer: { name: 'Two Tap', first: 'Two', email: 'twotap@example.com', color: '#3b82f6' } }) });
  const card = s.page.locator('#needsList .approval', { hasText: 'Two Tap' });
  const btn = card.locator('[data-do="send"]');
  await btn.tap();                                                     // tap 1
  assert.match(await btn.innerText(), /Tap again to send/);
  assert.equal(await s.page.locator('.modal-overlay').count(), 0, 'no extra dialog in the way');
  await btn.tap();                                                     // tap 2
  await s.page.waitForFunction(() => !document.querySelector('#needsList')?.innerText.includes('Two Tap'));
  assert.match(await text(s.page, '#toasts'), /Email sent to Two/);
  const box = await s.page.evaluate(() => { const b = document.querySelector('#needsList [data-do="send"]')?.getBoundingClientRect(); return b ? b.height : 44; });
  assert.ok(box >= 44, 'buttons are big enough for a thumb');
  await s.close();
});

test('shortcuts: J and K move, E edits, S skips, A approves (twice)', async () => {
  const s = await open('desktop', { prepare: () => { const B = window.App.B; B._empty(); for (const n of ['Third', 'Second', 'First']) B._inject({ status: 'pending', category: 'product_q', reply: 'Hi,\n\nYes.\n\nDemo Store Support', customer: { name: n + ' Person', first: n, email: n.toLowerCase() + '@example.com', color: '#3b82f6' } }); } });
  const focused = () => s.page.locator('#needsList .approval.focus b').first().innerText();
  assert.equal(await focused(), 'First Person');
  await s.page.keyboard.press('j'); assert.equal(await focused(), 'Second Person');
  await s.page.keyboard.press('k'); assert.equal(await focused(), 'First Person');
  await s.page.keyboard.press('e'); assert.equal(await s.page.evaluate(() => document.activeElement.className), 'reply-edit');
  await s.page.keyboard.type(' j k a s'); assert.equal(await focused(), 'First Person', 'typing in the reply box never triggers shortcuts');
  await s.page.keyboard.press('Escape');
  await s.page.keyboard.press('s'); await s.page.waitForSelector('.modal-overlay'); assert.match(await text(s.page, '.modal'), /Skip this email\?/); await s.page.keyboard.press('Escape'); await s.page.waitForSelector('.modal-overlay', { state: 'detached' });
  await s.page.keyboard.press('j');
  await s.page.keyboard.press('a'); await s.page.keyboard.press('a');
  await s.page.waitForFunction(() => !document.querySelector('#needsList')?.innerText.includes('Second Person'));
  await s.close();
});

test('bug 4 on screen: "Approve all" reports what was sent and what was held back', async () => {
  const s = await open('desktop');
  const before = await s.page.evaluate(() => window.App.S.tickets.filter((t) => t.status === 'pending').length);
  const held = await s.page.evaluate(() => window.App.S.tickets.filter((t) => t.status === 'pending' && t.flags.length).length);
  await s.page.click('#approveAll'); await s.page.waitForSelector('.modal-overlay');
  assert.match(await text(s.page, '.modal'), new RegExp(`Send ${before - held} draft`));
  await s.page.click('.modal [data-r="1"]');
  if (held) { await s.page.waitForSelector('.modal-title:has-text("held back")'); assert.match(await text(s.page, '.modal'), new RegExp(`${before - held} sent · 0 failed · ${held} held back`)); await s.page.click('.modal [data-r="1"]'); }
  await s.page.waitForFunction((n) => window.App.S.tickets.filter((t) => t.status === 'pending').length === n, held);
  await s.close();
});

test('step 5 on screen: paste an email, get the order, membership and reply, with a Copy button', async () => {
  const s = await open('phone');
  await s.go('paste');
  await s.page.click('#pasteGo'); assert.match(await text(s.page, '#toasts'), /Paste the customer's email first/);
  await s.page.fill('#pasteText', 'where is my order??'); await s.page.click('#pasteGo');
  await s.page.waitForSelector('#pasteResult:has-text("email address was not in what you pasted")');
  await s.page.fill('#pasteText', 'From: Dana Lee <dana@example.com>\nSubject: Where is my order?\n\nHi, where is my order?'); await s.page.click('#pasteGo');
  await s.page.waitForSelector('#pasteCopy');
  const r = await text(s.page, '#pasteResult');
  assert.match(r, /dana@example\.com/); assert.match(r, /Order/); assert.match(r, /Membership/);
  assert.match(await s.page.inputValue('#pasteReply'), /your order #\d+ is on its way/);
  await s.page.click('#pasteSent'); await s.page.waitForFunction(() => /Marked as sent/.test(document.querySelector('#toasts').innerText));
  assert.deepEqual(s.errors, []);
  await s.close();
});

test('bugs 2 + 16 on screen: a reply that says "cancelled" cannot be sent until the cancel is done; then the action shows as Done with proof', async () => {
  const s = await open('desktop', { prepare: () => window.App.B._inject({ status: 'pending', category: 'cancel_vip', subject: 'Cancel please', reply: "Hi Casey,\n\nYour VIP membership has been cancelled. You won't be charged again.\n\nDemo Store Support", customer: { name: 'Casey Cancel', first: 'Casey', email: 'casey@example.com', color: '#a855f7' } }) });
  const card = s.page.locator('#needsList .approval', { hasText: 'Casey Cancel' });
  assert.equal(await card.locator('[data-do="send"]').count(), 0, 'no Approve button while the draft is blocked');
  assert.match(await card.locator('.flags').innerText(), /nothing shows it was done/);
  await card.locator('[data-do="open"]').click();
  await s.page.waitForSelector('#actionsPanel [data-cancel]');
  assert.match(await text(s.page, '#actionsPanel'), /Nothing here runs unless you click/);
  await s.page.click('#actionsPanel [data-cancel]'); await s.page.waitForSelector('.modal-overlay');
  assert.match(await text(s.page, '.modal'), /Cancel this membership\?[\s\S]*Casey Cancel/);
  await s.page.click('.modal [data-r="1"]');
  await s.page.waitForSelector('#actionsPanel .hist:has-text("Done")');
  assert.match(await text(s.page, '#actionsPanel .hist'), /Cancel membership[\s\S]*Proof: sub_demo/);
  assert.equal(await s.page.locator('#ticketDetail .flags .block').count(), 0, 'the block is lifted once the action is confirmed');
  // refund: the amount is shown and capped before anything happens
  await s.page.click('#actionsPanel [data-refund]'); await s.page.waitForSelector('.modal-overlay');
  assert.match(await text(s.page, '.modal'), /most that can still be refunded on this charge is \$39\.99/);
  await s.page.fill('.modal [data-k="amount"]', '50'); await s.page.click('.modal [data-r="1"]');
  await s.page.waitForFunction(() => /most that can be refunded is \$39\.99/.test(document.querySelector('#toasts').innerText));
  assert.deepEqual(s.errors, []);
  await s.close();
});

test('auto-send switches are locked until earned, and locked forever for refunds, cancels, charge questions and chargebacks', async () => {
  const s = await open('desktop');
  await s.go('automations');
  const rowOf = (name) => s.page.locator('#autoList .auto-row', { hasText: name });
  assert.match(await rowOf('Cancel VIP').innerText(), /Always needs you/);
  assert.match(await rowOf('Where is my order').innerText(), /37 of 50 drafts reviewed/);
  await rowOf('Where is my order').locator('[data-m="auto"]').click();
  await s.page.waitForSelector('.modal-title:has-text("Not switched on")');
  assert.match(await text(s.page, '.modal'), /unlocks after 50 approved drafts/);
  await s.close();
});
for (const size of ['desktop', 'phone']) test(`teaching, the refund lock and the weekly check work on ${size}`, async () => {
  const s = await open(size, { prepare: () => { const B = window.DemoBackend; B._reset(); B._inject({ category: 'cancel_vip', subject: 'Lock me', status: 'pending', reply: 'Hi, all set. Bye.', over: { flags: [], suggestedAction: 'cancel_vip' } }); } });
  await s.go('needs');
  const card = s.page.locator('.approval', { hasText: 'Lock me' });
  await card.locator('[data-do="send"]').click(); await card.locator('[data-do="send"]').click();
  await s.page.waitForSelector('.modal-title:has-text("Nothing was refunded or cancelled yet")');
  await s.page.click('.modal [data-r="0"]'); await s.page.waitForSelector('.modal-overlay', { state: 'detached' });
  await card.locator('[data-do="coach"]').click(); await s.page.fill('.modal textarea', 'Say <b>thanks</b>'); await s.page.click('.modal [data-r="1"]');
  await s.page.waitForFunction(() => [...document.querySelectorAll('.reply-edit')].some((x) => x.value.includes('Say <b>thanks</b>')));
  await s.go('playbook'); assert.match(await text(s.page, '#lessonList'), /Say <b>thanks<\/b>/);
  await s.go('automations'); assert.equal(await s.page.locator('.spot').count(), 2);
  if (SHOTS) await s.page.screenshot({ path: `${SHOTS}/spot-${size}.png` });
  await s.page.locator('.spot [data-v="good"]').first().click(); await s.page.waitForFunction(() => document.querySelectorAll('.spot').length === 1);
  await s.go('needs'); if (SHOTS) await s.page.screenshot({ path: `${SHOTS}/needs-${size}.png` });
  await s.close();
});
test('the rating page sends the signed link and the answer, nothing else', async () => {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } }), page = await ctx.newPage(); let sent;
  await page.route(/supabase\.co/, (r) => { sent = r.request().postDataJSON() ?? sent; return r.fulfill({ status: 200, headers: { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': '*' }, contentType: 'application/json', body: '{"ok":true}' }); });
  await page.goto(base + 'rate.html#abc.def'); await page.click('[data-v="bad"]'); await page.waitForSelector('h1:has-text("Thank you!")');
  assert.deepEqual(sent, { action: 'rate', token: 'abc.def', verdict: 'bad' });
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/rate.png` }); await ctx.close();
});

test('new mail shows up by itself, and what you were typing stays', async () => {
  const s = await open('desktop'); const { page } = s;
  await page.click('[data-view="inbox"]'); await page.click('#replyTabs [data-r="needs"]'); await page.click('#ticketList .ticket');
  await page.fill('#detailReply', 'half written'); const first = await page.locator('#detailReply').elementHandle();
  await page.evaluate(() => { window.App.B._inject({ subject: 'Brand new email', over: { status: 'pending', updated: new Date(Date.now() + 5000) } }); window.App.B._event('received', 'Email received from Test', ''); });
  await page.waitForSelector('#ticketList .ticket:has-text("Brand new email")', { timeout: 8000 });
  assert.equal(await page.inputValue('#detailReply'), 'half written');
  assert.equal(await first.evaluate((e) => e.isConnected), true, 'the open thread was not redrawn');
  await page.click('[data-view="needs"]'); const box = page.locator('#needsList .reply-edit').last(); await box.fill('typing on a card'); await box.focus();
  await page.evaluate(() => { window.App.B._inject({ subject: 'Second new one', over: { status: 'pending', updated: new Date(Date.now() + 9000) } }); window.App.B._event('received', 'Email received from Test', ''); });
  await page.waitForSelector('#needsList :text("Second new one")', { timeout: 8000 });
  assert.equal(await page.evaluate(() => document.activeElement.value), 'typing on a card');
  assert.deepEqual(s.errors, []); await s.close();
});

test('analytics: refunds and cancels can be looked at by day range', async () => {
  const { page, close } = await open();
  await page.click('[data-view="analytics"]');
  await page.waitForSelector('#refundKpis .kpi');
  for (const id of ['today', 'yesterday', 'week', 'month', 'all']) {
    await page.click(`#refundRange [data-range="${id}"]`);
    await page.waitForSelector(`#refundRange [data-range="${id}"][aria-pressed="true"]`);
    await page.waitForFunction((n) => document.querySelector('#refundKpis .kpi-value')?.textContent === n, id === 'yesterday' ? '0' : '1');
  }
  await close();
});
