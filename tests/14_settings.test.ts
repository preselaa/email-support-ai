// Settings kept in the database (migration 003): nobody has to make up or type secrets by hand.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeDb } from './helpers/db.ts';
import { storedSettings, settingReader } from '../supabase/functions/_shared/pg.ts';

test('with no Vault (plain Postgres) the migration still runs, and settings come from function secrets', async () => {
  const db = await makeDb();
  assert.deepEqual(await storedSettings(db), {});
  const env = settingReader((k) => ({ KEYS_ENCRYPTION_KEY: 'from-env' } as Record<string, string>)[k], () => ({}));
  assert.equal(env('KEYS_ENCRYPTION_KEY'), 'from-env'); assert.equal(env('WORKER_SECRET'), undefined);
  await db.close();
});

test('the secrets are read from the Vault, and the owner email and app address from app_config', async () => {
  const db = await makeDb();
  await db.pg.exec(`create schema vault; create table vault.decrypted_secrets (name text, decrypted_secret text);
    insert into vault.decrypted_secrets values ('support_ai_keys_encryption_key', 'k-from-vault-0123456789abcdef0123456789'), ('support_ai_worker_secret', 'w-from-vault-0123456789abcdef'), ('something_else', 'nope');`);
  await db.q(`update app_config set owner_email = 'james@example.com', app_url = 'https://app.example/'`);
  const s = await storedSettings(db);
  assert.deepEqual(s, { OWNER_EMAIL: 'james@example.com', APP_URL: 'https://app.example/', KEYS_ENCRYPTION_KEY: 'k-from-vault-0123456789abcdef0123456789', WORKER_SECRET: 'w-from-vault-0123456789abcdef' });
  await assert.rejects(db.q(`update app_config set owner_email = 'James@Example.com'`), /app_config_owner_email_lower/);
  await assert.rejects(db.asUser(null, (u) => u.q('select * from app_config')), /permission denied/, 'the browser cannot read these settings');
  await db.close();
});

test('a function secret wins, except the worker secret: the schedule reads that from the Vault, so the Vault wins', () => {
  const stored = { KEYS_ENCRYPTION_KEY: 'vault-key', WORKER_SECRET: 'vault-worker', APP_URL: 'https://stored.example/' };
  const env = settingReader((k) => ({ KEYS_ENCRYPTION_KEY: 'env-key', WORKER_SECRET: 'env-worker' } as Record<string, string>)[k], () => stored);
  assert.equal(env('KEYS_ENCRYPTION_KEY'), 'env-key', 'changing where the key lives must never swap the key that locks saved keys');
  assert.equal(env('WORKER_SECRET'), 'vault-worker');
  assert.equal(env('APP_URL'), 'https://stored.example/');
  assert.equal(env('NOT_SET'), undefined);
});
