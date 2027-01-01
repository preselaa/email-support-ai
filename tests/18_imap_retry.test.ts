import { test } from 'node:test';
import assert from 'node:assert/strict';
import { retryRead } from '../supabase/functions/_shared/mail/imap.ts';

const reset = () => Object.assign(new Error('read ECONNRESET'), { code: 'ECONNRESET' });

test('IMAP: a dropped connection is tried again with a fresh one', async () => {
  let n = 0;
  assert.equal(await retryRead(async () => { if (++n < 3) throw reset(); return 'ok'; }, 0), 'ok');
  assert.equal(n, 3);
});

test('IMAP: it gives up after three drops, and never retries a refused password', async () => {
  let n = 0;
  await assert.rejects(retryRead(async () => { n++; throw reset(); }, 0), /ECONNRESET/);
  assert.equal(n, 3);
  let m = 0;
  await assert.rejects(retryRead(async () => { m++; throw Object.assign(new Error('Command failed'), { authenticationFailed: true }); }, 0));
  assert.equal(m, 1);
});
