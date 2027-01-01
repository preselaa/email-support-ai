// Old threads get their order by themselves, short mail hiccups raise no alarm, and the Shopify test is honest.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { makeDb, presela, type TestDb } from './helpers/db.ts';
import { makeWorld, connectAll, type World } from './helpers/fakes.ts';
import { tick } from '../supabase/functions/_shared/jobs.ts';
import { pollConnection } from '../supabase/functions/_shared/ingest.ts';
import { Shopify } from '../supabase/functions/_shared/shopify.ts';

let db: TestDb, w: World, store: string;
const one = async <T = any>(sql: string, p: unknown[] = []) => (await db.q<T>(sql, p))[0];
before(async () => { db = await makeDb(); store = await presela(db); w = makeWorld(db); await connectAll(w, store); });
after(async () => { await db.close(); });

test('a thread answered in the mail app gets its order looked up, and keeps its place in the inbox', async () => {
  w.shopify.add({ name: '#1154', email: 'bev@example.com', total: '19.99', product: 'Neck Relaxer' } as any);
  const c = await one(`insert into customers (store_id, email, name) values ($1, 'bev@example.com', 'Bev') returning id`, [store]);
  const t = await one(`insert into tickets (store_id, customer_id, source, subject, status, resolution) values ($1, $2, 'mail', 'Question', 'resolved', 'you_wrote') returning id, updated_at`, [store, c.id]);
  await db.q(`insert into messages (store_id, ticket_id, direction, sent_by, body) values ($1, $2, 'in', 'customer', 'Hi there')`, [store, t.id]);
  await new Promise((r) => setTimeout(r, 20));
  await tick(w.deps);
  const x = await one('select * from tickets where id = $1', [t.id]);
  assert.equal(x.order_number, '1154');
  assert.equal(new Date(x.updated_at).getTime(), new Date(t.updated_at).getTime());
  await db.q(`update tickets set category = 'refund' where id = $1`, [t.id]);
  assert.ok(new Date((await one('select updated_at from tickets where id = $1', [t.id])).updated_at) > new Date(t.updated_at));
});

test('one dropped connection raises no alarm; ten minutes without mail does', async () => {
  const c = await one('select id from mail_connections');
  w.mail.fetchNew = () => Promise.reject(new Error('Reading mail: could not reach the server (read ECONNRESET).'));
  await db.q(`update mail_connections set last_ok_at = now(), status = 'active'`);
  await pollConnection(w.deps, c.id);
  assert.equal((await one('select status from mail_connections')).status, 'active');
  assert.equal((await db.q(`select 1 from events where type = 'alert'`)).length, 0);
  await db.q(`update mail_connections set last_ok_at = now() - interval '1 day'`);
  await pollConnection(w.deps, c.id);
  assert.equal((await one('select status from mail_connections')).status, 'error');
  assert.equal((await db.q(`select 1 from events where type = 'alert'`)).length, 1);
});

test('the Shopify test fails, with what to do, when orders are blocked', async () => {
  const f = (async () => new Response(JSON.stringify({ errors: [{ message: 'This app is not approved to access the Order object.' }] }))) as any;
  await assert.rejects(() => new Shopify({ domain: 'x.myshopify.com', clientId: '', clientSecret: '', adminToken: 't' }, f).pingOrders(), /Protected customer data access/);
});
