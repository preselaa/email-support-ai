// Sending a second message after a reply already went out.
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { makeDb, addUser, presela, type TestDb } from './helpers/db.ts';
import { makeWorld, connectAll, type World } from './helpers/fakes.ts';
import { email } from './helpers/fixtures.ts';
import { handleAction } from '../supabase/functions/_shared/api.ts';
import { tick } from '../supabase/functions/_shared/jobs.ts';

let db: TestDb, w: World, store: string;
const act = (body: any) => handleAction(w.deps, { headers: { authorization: 'Bearer james' }, body });
const one = async (sql: string, p: any[] = []) => (await db.q<any>(sql, p))[0];
const lastMsg = (t: string) => one('select id, direction from messages where ticket_id = $1 order by created_at desc, id desc limit 1', [t]);
beforeEach(async () => {
  db = await makeDb(); store = await presela(db); w = makeWorld(db);
  const james = await addUser(db, 'james@example.com');
  await db.q(`insert into store_members (store_id, user_id, role) values ($1, $2, 'owner')`, [store, james]);
  w.users.set('james', { userId: james, email: 'james@example.com', aal: 'aal2', emailConfirmed: true });
  await connectAll(w, store);
});
afterEach(() => db.close());
const answered = async () => {
  w.ai.reply = () => ({ category: 'product_q', reply: 'Hi, yes it fits.' }); w.mail.deliver(email({ fromEmail: 'dana@example.com', subject: 'Hi', text: 'Does it fit?' })); await tick(w.deps);
  const t = await one('select id from tickets'); assert.equal((await act({ type: 'send_reply', ticket_id: t.id })).status, 200); return t.id as string;
};

test('a second and third message go out, each once, and the numbers stay put', async () => {
  const id = await answered(); const before = await one('select resolution, first_response_sec from tickets');
  const after = (await lastMsg(id)).id;
  const r = await act({ type: 'send_reply', ticket_id: id, body: 'One more thing: it ships Monday.', after });
  assert.equal(r.status, 200); assert.equal(w.mail.sent.length, 2);
  const again = await act({ type: 'send_reply', ticket_id: id, body: 'One more thing: it ships Monday.', after });
  assert.equal(again.body.already, true); assert.equal(w.mail.sent.length, 2, 'a double click sends once');
  assert.equal((await act({ type: 'send_reply', ticket_id: id, body: 'And thanks!', after: (await lastMsg(id)).id })).status, 200);
  assert.equal(w.mail.sent.length, 3);
  assert.deepEqual(await one('select resolution, first_response_sec from tickets'), before);
  assert.equal((await one('select count(*)::int n from draft_reviews')).n, 1, 'extra messages teach nothing');
});
test('it still cannot claim a refund that never happened', async () => {
  const id = await answered();
  const r = await act({ type: 'send_reply', ticket_id: id, body: 'I have refunded you in full.', after: (await lastMsg(id)).id });
  assert.equal(r.status, 409); assert.equal(w.mail.sent.length, 1);
});
test('if the customer wrote back meanwhile, nothing goes out', async () => {
  const id = await answered(); const after = (await lastMsg(id)).id;
  const first = w.mail.sent[0];
  w.mail.deliver(email({ fromEmail: 'dana@example.com', subject: 'Re: Hi', text: 'Wait, which colour?', inReplyTo: first.messageId, references: [first.messageId] } as any)); await tick(w.deps);
  assert.equal((await lastMsg(id)).direction, 'in');
  const r = await act({ type: 'send_reply', ticket_id: id, body: 'Also, thanks!', after });
  assert.equal(r.status, 409); assert.equal(w.mail.sent.length, 1);
});
