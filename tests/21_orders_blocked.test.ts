// Shopify can refuse to show orders. The reply must still be written.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { makeDb, presela, type TestDb } from './helpers/db.ts';
import { makeWorld, connectAll, type World } from './helpers/fakes.ts';
import { tick } from '../supabase/functions/_shared/jobs.ts';
import { saveEmail } from '../supabase/functions/_shared/ingest.ts';

let db: TestDb, w: World, store: string;
const one = async <T = any>(sql: string) => (await db.q<T>(sql))[0];
const email = (n: number, text: string) => ({ providerId: `t:${n}`, providerThreadId: null, messageId: `<m${n}@x>`, inReplyTo: null, references: [], subject: 'Where is my order',
  fromEmail: 'omar@example.com', fromName: 'Omar', replyTo: null, toEmails: [], text, original: text, date: new Date(), attachments: [], headers: {} });

before(async () => {
  db = await makeDb(); store = await presela(db); w = makeWorld(db);
  await connectAll(w, store);
  w.routes.push((url) => (url.includes('graphql.json') ? new Response(JSON.stringify({ errors: [{ message: 'This app is not approved to access the Order object.', extensions: { code: 'ACCESS_DENIED' } }] }), { status: 200 }) : null));
});
after(async () => { await db.close(); });

test('a draft is still written when Shopify refuses to show orders', async () => {
  const first = await saveEmail(w.deps, { id: store, support_email: 'support@presela.com' } as any, null as any, email(1, 'Where is my order?') as any, 'mail', []);
  await tick(w.deps);
  const t = await one(`select ai_draft, facts from tickets`);
  assert.ok(t.ai_draft, 'a draft was written');
  assert.equal(t.facts.ordersBlocked, true);
  assert.ok(first);
});
