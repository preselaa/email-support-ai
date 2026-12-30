// Step 6: the general email plug, tested over the real IMAP and SMTP protocols against local test servers.
// (A real Yahoo inbox could not be used from the build machine. That check is on James's list: TODO-JAMES.md.)
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import hoodiecrow from 'hoodiecrow-imap';
import { SMTPServer } from 'smtp-server';
import { makeDb, addUser, presela, type TestDb } from './helpers/db.ts';
import { makeWorld, connectAll, type World } from './helpers/fakes.ts';
import { plugFor } from '../supabase/functions/_shared/mail/index.ts';
import { imapConfigFor } from '../supabase/functions/_shared/mail/imap.ts';
import { handleAdmin } from '../supabase/functions/_shared/api.ts';
import { tick } from '../supabase/functions/_shared/jobs.ts';
import { sendReply } from '../supabase/functions/_shared/send.ts';

let db: TestDb, w: World, store: string, imap: any, smtp: any, imapPort: number, smtpPort: number, connId: string;
const delivered: { from: string; to: string[]; raw: string }[] = [];
const one = async <T = any>(sql: string, p: unknown[] = []) => (await db.q<T>(sql, p))[0];
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');

const withPhoto = (from: string, subject: string, extra = '') => [
  `From: Dana Lee <${from}>`, 'To: inbox@test.example', `Subject: ${subject}`, 'Message-ID: <photo-1@customer.example>', 'Date: Wed, 30 Dec 2026 10:00:00 +0000', ...(extra ? [extra] : []), 'MIME-Version: 1.0',
  'Content-Type: multipart/mixed; boundary="B1"', '',
  '--B1', 'Content-Type: multipart/alternative; boundary="B2"', '',
  '--B2', 'Content-Type: text/html; charset=UTF-8', '', '<html><body><p>Hi, my <b>mug</b> arrived cracked. Photo attached.</p><script>steal()</script></body></html>', '--B2--', '',
  '--B1', 'Content-Type: image/png; name="cracked mug.png"', 'Content-Disposition: attachment; filename="cracked mug.png"', 'Content-Transfer-Encoding: base64', '', PNG.toString('base64'), '',
  '--B1', 'Content-Type: image/svg+xml; name="x.svg"', 'Content-Disposition: attachment; filename="x.svg"', '', '<svg onload="alert(1)"/>', '--B1--', '',
].join('\r\n');

before(async () => {
  db = await makeDb(); store = await presela(db); w = makeWorld(db, { OWNER_EMAIL: 'james@example.com', MAIL_TEST_LOCAL: '1' });
  w.users.set('james', { userId: await addUser(db, 'james@example.com'), email: 'james@example.com', aal: 'aal2', emailConfirmed: true });
  await handleAdmin(w.deps, { headers: { authorization: 'Bearer james' }, body: { action: 'whoami' } });
  await connectAll(w, store, { inbox: null });
  w.deps.mail = (conn, secret) => plugFor(w.deps, conn, secret);            // the REAL plug from here on
  imap = hoodiecrow({ plugins: ['ID', 'UIDPLUS', 'LITERALPLUS'], storage: { INBOX: { messages: [
    { raw: 'From: old@customer.example\r\nSubject: Old email from last month\r\nMessage-ID: <old-1@customer.example>\r\n\r\nThis was here before connecting.', internaldate: '14-Nov-2026 21:22:28 +0000' },
  ] } } });
  await new Promise<void>((r) => imap.listen(0, () => r())); imapPort = imap.server.address().port;
  smtp = new SMTPServer({ allowInsecureAuth: true, disabledCommands: ['STARTTLS'], logger: false,
    onAuth(a: any, _s: any, cb: any) { a.username === 'testuser' && a.password === 'testpass' ? cb(null, { user: 'testuser' }) : cb(new Error('Invalid login')); },
    onData(stream: any, session: any, cb: any) { let raw = ''; stream.on('data', (c: Buffer) => (raw += c)); stream.on('end', () => { delivered.push({ from: session.envelope.mailFrom.address, to: session.envelope.rcptTo.map((r: any) => r.address), raw }); cb(); }); } });
  await new Promise<void>((r) => smtp.listen(0, '127.0.0.1', () => r())); smtpPort = smtp.server.address().port;
});
after(async () => { await db.close(); imap.close(); smtp.close(); });

const connect = (password: string) => handleAdmin(w.deps, { headers: { authorization: 'Bearer james' }, body: { action: 'connect_imap', store_id: store, provider: 'other', email: 'inbox@test.example', password,
  custom: { user: 'testuser', imapHost: '127.0.0.1', imapPort, imapSecure: false, smtpHost: '127.0.0.1', smtpPort, smtpSecure: false } } });

test('server names are filled in for the big providers, and sending uses port 465', () => {
  const y = imapConfigFor('yahoo', 'me@yahoo.com');
  assert.deepEqual([y.imapHost, y.imapPort, y.smtpHost, y.smtpPort], ['imap.mail.yahoo.com', 993, 'smtp.mail.yahoo.com', 465]);
  assert.equal(imapConfigFor('aol', 'me@aol.com').smtpPort, 465);
  assert.equal(imapConfigFor('zoho', 'me@zoho.com').imapHost, 'imap.zoho.com');
  assert.throws(() => imapConfigFor('other', 'me@outlook.com', { imapHost: 'outlook.office365.com', smtpHost: 'smtp.office365.com' }), /Use the Connect Outlook button/);
  assert.throws(() => imapConfigFor('other', 'me@corp.example'), /server names/);
});

test('a wrong app password is refused with a plain explanation, and nothing is saved', async () => {
  const r = await connect('wrong-password');
  assert.equal(r.status, 400); assert.match(r.body.error, /did not accept the login/);
  assert.equal((await db.q('select 1 from mail_connections')).length, 0);
});

test('Atomic Mail is not connected by this plug (Paste mode is the answer today)', async () => {
  const r = await handleAdmin(w.deps, { headers: { authorization: 'Bearer james' }, body: { action: 'connect_imap', store_id: store, provider: 'other', email: 'someone@atomicmail.io', password: 'x' } });
  assert.equal(r.status, 400); assert.match(r.body.error, /Atomic Mail does not offer IMAP or SMTP yet/);
});

test('step 6: connect, test reading and sending; the password is stored encrypted', async () => {
  const r = await connect('test pass'.replace(' ', ''));
  assert.equal(r.status, 200, JSON.stringify(r.body)); assert.match(r.body.detail, /Reading and sending both work/);
  connId = r.body.connection_id;
  const row = await one('select secret_enc, cursor, config from mail_connections where id = $1', [connId]);
  assert.ok(row.secret_enc.startsWith('v1.') && !row.secret_enc.includes('testpass'));
  assert.equal(row.cursor.lastUid, 1, 'starts after the mail that was already there');
});

test('step 6: only mail that arrives AFTER connecting is read', async () => {
  await tick(w.deps);
  assert.equal((await db.q('select 1 from messages')).length, 0, 'the old email was left alone');
});

test('step 6: a new web-style email with a photo is read, cleaned, and the photo is saved (the unsafe file is not)', async () => {
  imap.appendMessage('INBOX', [], new Date(), withPhoto('dana@example.com', 'Cracked mug'));
  w.ai.reply = () => ({ category: 'damaged', reply: 'Hi Dana,\n\nSo sorry about that! Thank you for the photo. Would you like a replacement or a refund?\n\nPresela Support' });
  await tick(w.deps);
  const m = await one(`select m.id, m.body, m.body_original, m.from_email, m.from_name, m.message_id_header from messages m`);
  assert.equal(m.body, 'Hi, my mug arrived cracked. Photo attached.');
  assert.match(m.body_original, /<script>steal\(\)<\/script>/, 'the original is kept, unchanged');
  assert.equal(m.from_email, 'dana@example.com'); assert.equal(m.from_name, 'Dana Lee');
  const atts = await db.q<any>('select filename, content_type, is_image, storage_path, size_bytes from attachments order by filename');
  assert.equal(atts.length, 2);
  const png = atts.find((a) => a.filename === 'cracked mug.png')!, svg = atts.find((a) => a.filename === 'x.svg')!;
  assert.equal(png.is_image, true); assert.ok(png.storage_path); assert.equal(png.size_bytes, PNG.length);
  assert.deepEqual(Buffer.from(w.files.get(png.storage_path)!), PNG, 'the saved photo is byte-for-byte the one that was sent');
  assert.equal(svg.is_image, false); assert.equal(svg.storage_path, null, 'an SVG can carry code, so only its name is kept');
  const url = await handleAdmin(w.deps, { headers: { authorization: 'Bearer james' }, body: { action: 'attachment_url', store_id: store, attachment_id: (await one(`select id from attachments where is_image`)).id } });
  assert.match(url.body.url, /^https:\/\/files\.example\//);
  assert.equal((await one('select status, category from tickets')).status, 'pending');
});

test('step 6: nothing in the inbox was deleted, moved or marked as read', () => {
  const msgs = imap.storage.INBOX.messages;
  assert.equal(msgs.length, 2);
  for (const m of msgs) assert.ok(!(m.flags ?? []).includes('\\Seen') && !(m.flags ?? []).includes('\\Deleted'), JSON.stringify(m.flags));
});

test('step 6: the reply goes out over SMTP, to the customer, threaded to their email', async () => {
  const t = await one('select id from tickets');
  await sendReply(w.deps, { ticketId: t.id, sentBy: 'human', userId: null });
  assert.equal(delivered.length, 1);
  const d = delivered[0];
  assert.equal(d.from, 'inbox@test.example'); assert.deepEqual(d.to, ['dana@example.com']);
  assert.match(d.raw, /^Subject: Re: Cracked mug\r$/m);
  assert.match(d.raw, /^In-Reply-To: <photo-1@customer\.example>\r$/m);
  assert.match(d.raw, /^References: <photo-1@customer\.example>\r$/m);
  assert.match(d.raw, /^Message-ID: <[0-9a-f-]{36}@test\.example>\r$/m);
  assert.match(Buffer.from(d.raw.split('\r\n\r\n')[1].replace(/\s/g, ''), 'base64').toString(), /Thank you for the photo/);
});

test('step 6: when the customer answers, it lands in the same thread', async () => {
  const ours = (await one(`select message_id_header from messages where direction = 'out'`)).message_id_header;
  imap.appendMessage('INBOX', [], new Date(), `From: Dana Lee <dana@example.com>\r\nSubject: Re: Cracked mug\r\nMessage-ID: <photo-2@customer.example>\r\nIn-Reply-To: ${ours}\r\nReferences: <photo-1@customer.example> ${ours}\r\n\r\nA replacement please.\r\n\r\nOn Wed, Dec 30, 2026 at 10:05 AM Presela Support <inbox@test.example>\r\nwrote:\r\n> Hi Dana,\r\n> So sorry about that!`);
  await tick(w.deps);
  assert.equal((await db.q('select 1 from tickets')).length, 1);
  const last = await one(`select body from messages where direction = 'in' order by created_at desc, id desc limit 1`);
  assert.equal(last.body, 'A replacement please.');
  assert.equal((await one('select status from tickets')).status, 'pending', 're-opened with a new draft');
});

test('step 6: "read a thread" finds the emails of one conversation', async () => {
  const conn = await one('select * from mail_connections where id = $1', [connId]);
  const { open } = await import('../supabase/functions/_shared/crypto.ts');
  const plug = plugFor(w.deps, conn, await open(w.env.KEYS_ENCRYPTION_KEY, conn.secret_enc));
  const thread = await plug.fetchThread({ providerThreadId: null, messageId: '<photo-1@customer.example>' });
  assert.deepEqual(thread.map((e) => e.messageId).sort(), ['<photo-1@customer.example>', '<photo-2@customer.example>']);
});

test('step 6: an older start date can be picked, and old mail is then read once', async () => {
  const r = await handleAdmin(w.deps, { headers: { authorization: 'Bearer james' }, body: { action: 'set_mail_start', store_id: store, connection_id: connId, start_at: new Date(Date.now() - 50 * 86400_000).toISOString() } });
  assert.equal(r.status, 200);
  await tick(w.deps); await tick(w.deps);
  const subjects = (await db.q<any>(`select subject from messages where direction = 'in' order by created_at`)).map((m) => m.subject);
  assert.deepEqual(subjects.sort(), ['Cracked mug', 'Old email from last month', 'Re: Cracked mug'], 'old one read, nothing saved twice');
});

test('step 6: disconnect deletes the saved password and stops the reading', async () => {
  const r = await handleAdmin(w.deps, { headers: { authorization: 'Bearer james' }, body: { action: 'disconnect_mail', store_id: store, connection_id: connId } });
  assert.equal(r.status, 200);
  const row = await one('select status, secret_enc from mail_connections where id = $1', [connId]);
  assert.equal(row.status, 'disconnected'); assert.equal(row.secret_enc, null);
  imap.appendMessage('INBOX', [], new Date(), 'From: x@y.example\r\nSubject: after\r\n\r\nhi');
  await tick(w.deps);
  assert.equal((await db.q(`select 1 from messages where subject = 'after'`)).length, 0);
});
