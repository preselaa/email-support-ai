// Step 7: the Google and Microsoft plugs, against fake Google / Microsoft servers that behave like the real ones
// (sign-in, expiring access, refresh, paging). Real Gmail and Outlook inboxes are on James's list: TODO-JAMES.md.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { makeDb, addUser, presela, type TestDb } from './helpers/db.ts';
import { makeWorld, connectAll, type World } from './helpers/fakes.ts';
import { plugFor } from '../supabase/functions/_shared/mail/index.ts';
import { handleAdmin, handleOAuthCallback } from '../supabase/functions/_shared/api.ts';
import { tick } from '../supabase/functions/_shared/jobs.ts';
import { sendReply } from '../supabase/functions/_shared/send.ts';
import { open } from '../supabase/functions/_shared/crypto.ts';
import { b64url } from '../supabase/functions/_shared/mail/mime.ts';

let db: TestDb, w: World, store: string;
const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { 'Content-Type': 'application/json' } });
const one = async <T = any>(sql: string, p: unknown[] = []) => (await db.q<T>(sql, p))[0];
const form = (init: RequestInit) => Object.fromEntries(new URLSearchParams(String(init.body)));
const rawMail = (from: string, subject: string, id: string, text = 'Where is my order?') => `From: ${from}\r\nTo: me@gmail.example\r\nSubject: ${subject}\r\nMessage-ID: <${id}@customer.example>\r\nDate: Wed, 30 Dec 2026 17:00:00 +0000\r\n\r\n${text}`;

// ---------------- a pretend Google ----------------
const G = { refresh: 'g-refresh-1', access: new Map<string, number>(), n: 0, history: 100, msgs: [] as { id: string; threadId: string; raw: string; labels: string[]; historyId: number }[], sent: [] as any[], revoked: [] as string[], refreshes: 0, dead: false,
  add(raw: string, threadId?: string, labels = ['INBOX']) { const id = 'gm' + (++this.n); this.msgs.push({ id, threadId: threadId ?? 'th' + this.n, raw, labels, historyId: ++this.history }); return id; } };
function google(url: string, init: RequestInit, now: () => number): Response | null {
  if (url === 'https://oauth2.googleapis.com/token') {
    const f = form(init);
    if (f.client_id !== 'g-id' || f.client_secret !== 'g-secret') return json({ error: 'invalid_client' }, 401);
    if (f.grant_type === 'authorization_code') { if (f.code !== 'good-code') return json({ error: 'invalid_grant' }, 400); const t = 'g-access-' + (++G.n); G.access.set(t, now() + 3600_000); return json({ access_token: t, refresh_token: G.refresh, expires_in: 3600 }); }
    if (G.dead || f.refresh_token !== G.refresh) return json({ error: 'invalid_grant', error_description: 'Token has been expired or revoked.' }, 400);
    G.refreshes++; const t = 'g-access-' + (++G.n); G.access.set(t, now() + 3600_000); return json({ access_token: t, expires_in: 3600 });
  }
  if (url === 'https://oauth2.googleapis.com/revoke') { G.revoked.push(form(init).token); return json({}); }
  if (!url.startsWith('https://gmail.googleapis.com/')) return null;
  const tok = String((init.headers as any)?.Authorization ?? '').replace('Bearer ', '');
  if (!G.access.has(tok) || G.access.get(tok)! < now()) return json({ error: { message: 'Invalid Credentials' } }, 401);
  const u = new URL(url), path = u.pathname.replace('/gmail/v1/users/me', '');
  if (path === '/profile') return json({ emailAddress: 'Me@Gmail.example', historyId: String(G.history) });
  if (path === '/history') {
    const start = Number(u.searchParams.get('startHistoryId')); if (start < 50) return json({ error: { message: 'Requested entity was not found.' } }, 404);
    const max = Number(u.searchParams.get('maxResults')), page = Number(u.searchParams.get('pageToken') ?? 0);
    const all = G.msgs.filter((m) => m.historyId > start && m.labels.includes('INBOX'));
    const slice = all.slice(page, page + max);
    return json({ history: slice.map((m) => ({ id: String(m.historyId), messagesAdded: [{ message: { id: m.id, threadId: m.threadId } }] })), historyId: String(G.history), ...(page + max < all.length ? { nextPageToken: String(page + max) } : {}) });
  }
  if (path === '/messages' && (init.method ?? 'GET') === 'GET') { const after = Number(/after:(\d+)/.exec(u.searchParams.get('q') ?? '')?.[1] ?? 0); void after; return json({ messages: G.msgs.filter((m) => m.labels.includes('INBOX')).map((m) => ({ id: m.id })) }); }
  if (path === '/messages/send') { const b = JSON.parse(String(init.body)); G.sent.push({ ...b, text: Buffer.from(b.raw, 'base64url').toString() }); return json({ id: 'gm-sent-' + G.sent.length, threadId: b.threadId ?? 'new' }); }
  let m = path.match(/^\/messages\/([^/]+)$/);
  if (m) { const x = G.msgs.find((y) => y.id === m![1]); return x ? json({ id: x.id, threadId: x.threadId, labelIds: x.labels, internalDate: String(Date.parse('2026-12-30T17:00:00Z')), raw: b64url(new TextEncoder().encode(x.raw)) }) : json({ error: { message: 'Not Found' } }, 404); }
  m = path.match(/^\/threads\/([^/]+)$/);
  if (m) return json({ id: m[1], messages: G.msgs.filter((y) => y.threadId === m![1]).map((y) => ({ id: y.id })) });
  return json({ error: { message: 'unknown' } }, 404);
}

// ---------------- a pretend Microsoft ----------------
const M = { refresh: 'm-refresh-1', rot: 1, access: new Map<string, number>(), msgs: [] as { id: string; conversationId: string; receivedDateTime: string; raw: string }[], sent: [] as string[], refreshes: 0,
  add(raw: string, at: string, conv = 'conv' + (this.msgs.length + 1)) { this.msgs.push({ id: 'AAMk' + (this.msgs.length + 1), conversationId: conv, receivedDateTime: at, raw }); } };
function microsoft(url: string, init: RequestInit, now: () => number): Response | null {
  if (url === 'https://login.microsoftonline.com/common/oauth2/v2.0/token') {
    const f = form(init);
    const fresh = () => { const t = 'm-access-' + Math.random(); M.access.set(t, now() + 3600_000); M.refresh = 'm-refresh-' + (++M.rot); return json({ access_token: t, refresh_token: M.refresh, expires_in: 3600 }); };
    if (f.grant_type === 'authorization_code') return f.code === 'good-code' ? fresh() : json({ error: 'invalid_grant' }, 400);
    if (f.refresh_token !== M.refresh) return json({ error: 'invalid_grant' }, 400);      // an old refresh token is dead: the new one MUST have been saved
    M.refreshes++; return fresh();
  }
  if (!url.startsWith('https://graph.microsoft.com/')) return null;
  const tok = String((init.headers as any)?.Authorization ?? '').replace('Bearer ', '');
  if (!M.access.has(tok) || M.access.get(tok)! < now()) return json({ error: { message: 'token expired' } }, 401);
  const u = new URL(url);
  if (u.pathname === '/v1.0/me') return json({ mail: 'Support@Outlook.example', userPrincipalName: 'support@outlook.example' });
  if (u.pathname === '/v1.0/me/sendMail') { M.sent.push(Buffer.from(String(init.body), 'base64').toString()); return new Response(null, { status: 202 }); }
  if (u.pathname === '/v1.0/me/mailFolders/inbox/messages') {
    const since = /receivedDateTime ge (\S+)/.exec(u.searchParams.get('$filter') ?? '')?.[1] ?? '', top = Number(u.searchParams.get('$top') ?? 10), skip = Number(u.searchParams.get('$skip') ?? 0);
    const all = M.msgs.filter((m) => m.receivedDateTime >= since).sort((a, b) => a.receivedDateTime.localeCompare(b.receivedDateTime));
    const next = new URL(url); next.searchParams.set('$skip', String(skip + top));
    return json({ value: all.slice(skip, skip + top).map(({ raw: _r, ...m }) => ({ ...m, isDraft: false })), ...(skip + top < all.length ? { '@odata.nextLink': next.toString() } : {}) });
  }
  if (u.pathname === '/v1.0/me/messages') { const conv = /conversationId eq '([^']+)'/.exec(u.searchParams.get('$filter') ?? '')?.[1]; return json({ value: M.msgs.filter((m) => m.conversationId === conv).map(({ raw: _r, ...m }) => m) }); }
  const mm = u.pathname.match(/^\/v1\.0\/me\/messages\/([^/]+)\/\$value$/);
  if (mm) { const x = M.msgs.find((y) => y.id === decodeURIComponent(mm[1])); return x ? new Response(x.raw) : json({ error: {} }, 404); }
  return json({ error: { message: 'unknown ' + u.pathname } }, 404);
}

before(async () => {
  db = await makeDb(); store = await presela(db); w = makeWorld(db, { OWNER_EMAIL: 'james@example.com' });
  w.users.set('james', { userId: await addUser(db, 'james@example.com'), email: 'james@example.com', aal: 'aal2', emailConfirmed: true });
  w.users.set('va', { userId: await addUser(db, 'va@example.com'), email: 'va@example.com', aal: 'aal2', emailConfirmed: true });
  await handleAdmin(w.deps, { headers: { authorization: 'Bearer james' }, body: { action: 'whoami' } });
  await db.q(`insert into store_members (store_id, user_id, role) values ($1, $2, 'agent')`, [store, w.users.get('va')!.userId]);
  await connectAll(w, store, { inbox: null });
  w.deps.mail = (conn, secret) => plugFor(w.deps, conn, secret);
  w.routes.push((u, i) => google(u, i, () => w.clock.now.getTime()), (u, i) => microsoft(u, i, () => w.clock.now.getTime()));
  w.ai.reply = () => ({ category: 'product_q', reply: 'Hi,\n\nThanks for your message. Happy to help!\n\nPresela Support' });
});
after(() => db.close());
const start = (tok: string, provider: string) => handleAdmin(w.deps, { headers: { authorization: `Bearer ${tok}` }, body: { action: 'oauth_start', store_id: store, provider, return_to: 'https://app.example/' } });
const hours = (n: number) => { w.clock.now = new Date(w.clock.now.getTime() + n * 3600_000); };

// ============ Google ============
let gState = '';
test('Google sign-in asks only for "read" and "send" (never "modify"), and only an owner can start it', async () => {
  assert.equal((await start('va', 'google')).status, 403);
  const r = await start('james', 'google');
  const u = new URL(r.body.url);
  assert.equal(u.origin + u.pathname, 'https://accounts.google.com/o/oauth2/v2/auth');
  assert.equal(u.searchParams.get('scope'), 'https://www.googleapis.com/auth/gmail.readonly https://www.googleapis.com/auth/gmail.send');
  assert.equal(u.searchParams.get('access_type'), 'offline');
  assert.equal(u.searchParams.get('redirect_uri'), 'https://proj.supabase.co/functions/v1/mail-oauth');
  gState = u.searchParams.get('state')!;
});

test('a changed or made-up sign-in link is refused', async () => {
  const bad = await handleOAuthCallback(w.deps, { code: 'good-code', state: gState.slice(0, -3) + 'abc' });
  assert.equal((bad as any).status, 400);
  assert.equal(((await handleOAuthCallback(w.deps, { code: 'good-code', state: 'nonsense' })) as any).status, 400);
  assert.equal((await db.q('select 1 from mail_connections')).length, 0);
});

test('step 7 (Google): the inbox connects, and the sign-in is stored encrypted', async () => {
  G.add(rawMail('old@customer.example', 'Before connecting', 'old'));       // already in the inbox
  const r = await handleOAuthCallback(w.deps, { code: 'good-code', state: gState });
  assert.match((r as any).redirect, /^https:\/\/app\.example\/#connect\?connected=me%40gmail\.example/);
  const c = await one(`select * from mail_connections where provider = 'google'`);
  assert.equal(c.email, 'me@gmail.example');
  assert.ok(c.secret_enc.startsWith('v1.') && !c.secret_enc.includes('g-refresh'));
  assert.deepEqual(await open(w.env.KEYS_ENCRYPTION_KEY, c.secret_enc), { refreshToken: 'g-refresh-1' });
});

test('step 7 (Google): new mail is read in pages, old mail and Sent/Spam are left alone', async () => {
  await tick(w.deps);
  assert.equal((await db.q('select 1 from messages')).length, 0, 'mail from before connecting is not read');
  for (let i = 0; i < 120; i++) G.add(rawMail(`buyer${i}@example.com`, `Question ${i}`, 'q' + i));
  G.add(rawMail('me@gmail.example', 'my own sent mail', 'sent1'), undefined, ['SENT']);
  G.add(rawMail('spam@x.example', 'spam', 'spam1'), undefined, ['SPAM']);
  await db.q('update stores set paused = true');
  await tick(w.deps);
  assert.equal((await db.q(`select 1 from messages where direction = 'in'`)).length, 120);
  assert.equal(w.requests.filter((x) => x.includes('/history?')).length >= 4, true, 'read in pages');
  await db.q('update stores set paused = false');
});

test('step 7 (Google): still works after the sign-in refreshes, and replies stay in the Gmail thread', async () => {
  const before = G.refreshes;
  hours(3);                                                   // the one-hour access pass has long run out
  const id = G.add(rawMail('dana@example.com', 'Does it come in blue?', 'blue'), 'thread-blue');
  await db.q(`update jobs set status = 'done'`);
  await tick(w.deps);
  assert.ok(G.refreshes > before, 'a fresh pass was fetched with the saved sign-in');
  const t = await one(`select t.id, t.provider_thread_id, t.status from tickets t join messages m on m.ticket_id = t.id where m.provider_message_id like $1`, ['%:gmail:' + id]);
  assert.equal(t.provider_thread_id, 'thread-blue'); assert.equal(t.status, 'pending');
  hours(2);
  await sendReply(w.deps, { ticketId: t.id, sentBy: 'human', userId: null });
  assert.equal(G.sent.length, 1);
  assert.equal(G.sent[0].threadId, 'thread-blue');
  assert.match(G.sent[0].text, /^To: dana@example\.com\r$/m);
  assert.match(G.sent[0].text, /^In-Reply-To: <blue@customer\.example>\r$/m);
  assert.equal(w.requests.some((x) => /gmail.*\/(modify|trash|delete|batchModify)/.test(x) || (x.startsWith('DELETE') && x.includes('gmail'))), false, 'nothing was changed in the inbox');
});

test('step 7 (Google): a sign-in that died is reported in plain words and raises an alert, without losing position', async () => {
  await db.q(`update stores set alert_topic = 'presela-alerts-topic-1'`);
  G.dead = true; hours(2);
  await tick(w.deps);
  const c = await one(`select status, last_error, cursor from mail_connections where provider = 'google'`);
  assert.equal(c.status, 'error'); assert.match(c.last_error, /Click Connect Gmail again/); assert.match(c.last_error, /7 days/);
  assert.equal(w.alerts.length, 1);
  await tick(w.deps);
  assert.equal(w.alerts.length, 1, 'one alert, not one per minute');
  G.dead = false;
  G.add(rawMail('late@example.com', 'While it was down', 'late'));
  await tick(w.deps);
  assert.equal((await one(`select status from mail_connections where provider = 'google'`)).status, 'active');
  assert.equal((await db.q(`select 1 from messages where subject = 'While it was down'`)).length, 1, 'mail that came in meanwhile is not missed');
});

test('Google disconnect signs the app out at Google and deletes the saved sign-in', async () => {
  const c = await one(`select id from mail_connections where provider = 'google'`);
  await handleAdmin(w.deps, { headers: { authorization: 'Bearer james' }, body: { action: 'disconnect_mail', store_id: store, connection_id: c.id } });
  assert.deepEqual(G.revoked, ['g-refresh-1']);
  assert.equal((await one(`select secret_enc from mail_connections where id = $1`, [c.id])).secret_enc, null);
});

// ============ Microsoft ============
test('step 7 (Microsoft): sign-in asks for Mail.Read and Mail.Send only, then connects', async () => {
  const r = await start('james', 'microsoft');
  const u = new URL(r.body.url);
  assert.match(u.href, /^https:\/\/login\.microsoftonline\.com\/common\/oauth2\/v2\.0\/authorize/);
  const scope = u.searchParams.get('scope')!;
  assert.ok(scope.includes('Mail.Read') && scope.includes('Mail.Send') && scope.includes('offline_access') && !scope.includes('ReadWrite'));
  M.add(rawMail('old@customer.example', 'Before connecting', 'ms-old'), '2026-12-01T10:00:00Z');
  const cb = await handleOAuthCallback(w.deps, { code: 'good-code', state: u.searchParams.get('state')! });
  assert.match((cb as any).redirect, /connected=support%40outlook\.example/);
});

test('step 7 (Microsoft): reads new mail in pages; the rotating sign-in is saved every time, so it survives refreshes', async () => {
  await tick(w.deps);
  assert.equal((await db.q(`select 1 from messages where subject = 'Before connecting' and provider_message_id like '%:ms:%'`)).length, 0);
  await db.q('update stores set paused = true');
  const t0 = w.clock.now.getTime();
  for (let i = 0; i < 70; i++) M.add(rawMail(`ms${i}@example.com`, `MS question ${i}`, 'msq' + i), new Date(t0 + 1000 * (1 + Math.floor(i / 3))).toISOString());    // several share the same second
  await tick(w.deps);
  assert.equal((await db.q(`select 1 from messages where provider_message_id like '%:ms:%'`)).length, 70);
  await db.q('update stores set paused = false'); await db.q(`update jobs set status = 'done'`);
  const valueCalls = () => w.requests.filter((x) => x.includes('/$value')).length;
  const n = valueCalls();
  await tick(w.deps);
  assert.equal(valueCalls(), n, 'emails already read are not downloaded again');
  for (let round = 0; round < 3; round++) {                   // three refreshes in a row: each needs the token saved by the one before
    hours(2);
    M.add(rawMail(`round${round}@example.com`, `After refresh ${round}`, 'r' + round), new Date(w.clock.now.getTime() - 1000).toISOString());
    await tick(w.deps);
    assert.equal((await one(`select status, last_error from mail_connections where provider = 'microsoft'`)).status, 'active', `round ${round}`);
    assert.equal((await db.q(`select 1 from messages where subject = $1`, [`After refresh ${round}`])).length, 1);
  }
  assert.ok(M.refreshes >= 3);
  const c = await one(`select secret_enc from mail_connections where provider = 'microsoft'`);
  assert.equal((await open(w.env.KEYS_ENCRYPTION_KEY, c.secret_enc)).refreshToken, M.refresh, 'the newest sign-in token is the one on file');
});

test('step 7 (Microsoft): the reply is sent threaded to the customer', async () => {
  const t = await one(`select t.id from tickets t join customers c on c.id = t.customer_id where c.email = 'round2@example.com'`);
  hours(2);
  await sendReply(w.deps, { ticketId: t.id, sentBy: 'human', userId: null });
  assert.equal(M.sent.length, 1);
  assert.match(M.sent[0], /^To: round2@example\.com\r$/m);
  assert.match(M.sent[0], /^In-Reply-To: <r2@customer\.example>\r$/m);
  assert.match(M.sent[0], /^From: "Presela Support" <support@outlook\.example>\r$/m);
});

test('if Google or Microsoft sign-in is not set up yet, the button explains what to do', async () => {
  delete w.env.MICROSOFT_CLIENT_ID;
  const r = await start('james', 'microsoft');
  assert.equal(r.status, 400); assert.match(r.body.error, /Microsoft sign-in is not set up yet.*SETUP\.md/);
});
