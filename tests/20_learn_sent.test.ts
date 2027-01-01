// Replies written in the mail app (not here) are read from the Sent folder, over real IMAP, and learned from.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import hoodiecrow from 'hoodiecrow-imap';
import { makeDb, presela, type TestDb } from './helpers/db.ts';
import { makeWorld, connectAll, type World } from './helpers/fakes.ts';
import { ImapSmtp } from '../supabase/functions/_shared/mail/imap.ts';
import { tick } from '../supabase/functions/_shared/jobs.ts';

let db: TestDb, w: World, store: string, imap: any;
const one = async <T = any>(sql: string, p: unknown[] = []) => (await db.q<T>(sql, p))[0];
const mail = (from: string, to: string, subject: string, id: string, body: string, replyTo = '') => [`From: ${from}`, `To: ${to}`, `Subject: ${subject}`, `Message-ID: ${id}`,
  ...(replyTo ? [`In-Reply-To: ${replyTo}`, `References: ${replyTo}`] : []), '', body].join('\r\n');
const ME = 'Support <inbox@test.example>';

before(async () => {
  db = await makeDb(); store = await presela(db); w = makeWorld(db);
  await connectAll(w, store, { inbox: 'inbox@test.example' });
  imap = hoodiecrow({ plugins: ['ID', 'UIDPLUS', 'LITERALPLUS'], storage: {
    INBOX: { messages: [{ raw: mail('Omar Reed <omar@example.com>', ME, 'Where is my order', '<q-old@x>', 'Hi, where is my order? It has been a week.') }] },
    '': { folders: { Sent: { messages: [
      { raw: mail(ME, 'omar@example.com', 'Re: Where is my order', '<a-old@x>', 'Hi Ommie,\r\n\r\nSo sorry for the wait! I am checking the tracking right now.\r\n\r\nPresela Support', '<q-old@x>') },
      { raw: mail(ME, 'supplier@factory.example', 'Quote please', '<new@x>', 'Can you send me a price for 500 units of the mug?') },
    ] } } } } });
  await new Promise<void>((r) => imap.listen(0, () => r()));
  const port = imap.server.address().port;
  w.deps.mail = () => new ImapSmtp({ imapHost: '127.0.0.1', imapPort: port, imapSecure: false, smtpHost: '127.0.0.1', smtpPort: 1, user: 'testuser' }, { password: 'testpass' });
  await db.q(`update mail_connections set start_at = now() - interval '1 hour'`);
});
after(async () => { await db.close(); imap.close(); });

test('old replies are learned once, with names removed; an email the owner started is not', async () => {
  await db.q(`update mail_connections set cursor = '{"uidValidity":"1","lastUid":999}'::jsonb`);      // the old inbox mail is not opened as new
  await tick(w.deps); await tick(w.deps);
  const ex = await db.q<any>('select category, customer_text, reply_text from playbook_examples');
  assert.equal(ex.length, 1);
  assert.equal(ex[0].category, 'tracking');
  assert.match(ex[0].reply_text, /checking the tracking/); assert.doesNotMatch(ex[0].reply_text + ex[0].customer_text, /Omar|Ommie/);
});

test('a reply from the mail app marks the thread answered and is learned', async () => {
  imap.appendMessage('INBOX', [], new Date(), mail('Omar Reed <omar@example.com>', ME, 'Still waiting on my order', '<q-new@x>', 'Hello, my order still has not arrived. Where is it?'));
  await db.q(`update mail_connections set cursor = '{"uidValidity":"1","lastUid":1}'::jsonb`);
  await tick(w.deps);
  const t = await one(`select id, status from tickets`);
  assert.equal(t.status, 'pending');
  imap.appendMessage('Sent', [], new Date(), mail(ME, 'omar@example.com', 'Re: Where is my order', '<a-new@x>', 'Hi Omar, it shipped today and should be there Monday.', '<q-new@x>'));
  await tick(w.deps); await tick(w.deps);
  const after = await one(`select status, resolution from tickets`);
  assert.deepEqual([after.status, after.resolution], ['resolved', 'you_wrote']);
  assert.equal((await db.q(`select 1 from messages where direction = 'out'`)).length, 1);
  assert.equal((await db.q('select 1 from playbook_examples')).length, 2);
  for (const box of [imap.storage.INBOX, imap.storage[''].folders.Sent]) for (const m of box.messages) assert.ok(!(m.flags ?? []).includes('\\Deleted'));
});
