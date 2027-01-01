// With a read-only Reign key nothing can be refunded or cancelled, by a click or otherwise.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeDb, presela } from './helpers/db.ts';
import { makeWorld, connectAll } from './helpers/fakes.ts';
import { loadCreds, saveCredential } from '../supabase/functions/_shared/creds.ts';
import { reignFor } from '../supabase/functions/_shared/facts.ts';

test('a read-only Reign key is accepted and says it cannot refund or cancel; Reign refuses both', async () => {
  const db = await makeDb(), store = await presela(db), w = makeWorld(db);
  await connectAll(w, store);
  w.reign.scopes = ['read'];
  await saveCredential(w.deps, store, 'reign', { key: 'reign_test_readonly' }, { scopes: ['read'] });
  const reign = reignFor(w.deps, await loadCreds(w.deps, store));
  assert.match(await reign.ping(), /Read only/);
  await assert.rejects(() => reign.refund('ord_1', { amount: 100, currency: 'USD' }, 'x', 'k1'));
  await assert.rejects(() => reign.cancel('cus_1', 'sub_1', 'k2'));
  assert.deepEqual((await loadCreds(w.deps, store)).reign.scopes, ['read']);
  await db.close();
});
