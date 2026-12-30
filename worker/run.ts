// OPTIONAL separate worker. Only needed if an inbox CONNECTS fine but the every-minute reading keeps timing out on Supabase.
// It runs the SAME code as the process-inbox function, and can run next to it: they share locks, so nothing is read or answered twice.
// It does not help with iCloud: replies you approve are sent by Supabase, which blocks the port iCloud needs.
// Run it on any always-on machine:   npm install && npm run worker
// It needs these in the environment: SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY (the secret key), SUPABASE_DB_URL.
// The key that unlocks saved keys is read from the database Vault (003_settings_in_database.sql), like the functions do.
// Plus every other secret the functions have (Google, Microsoft, shared AI key). Without them those inboxes would show an error.
import postgres from 'postgres';
import type { Deps } from '../supabase/functions/_shared/types.ts';
import { pgDb, supabaseFiles, storedSettings, settingReader } from '../supabase/functions/_shared/pg.ts';
import { plugFor } from '../supabase/functions/_shared/mail/index.ts';
import { tick } from '../supabase/functions/_shared/jobs.ts';

let stored: Record<string, string> = {};
const env = settingReader((k) => process.env[k], () => stored);
for (const k of ['SUPABASE_URL', 'SUPABASE_SERVICE_ROLE_KEY', 'SUPABASE_DB_URL']) if (!env(k)) { console.error(`Missing ${k}. See SETUP.md, "Separate worker".`); process.exit(1); }
const sql = postgres(env('SUPABASE_DB_URL')!, { prepare: false, max: 3, onnotice: () => {} });
stored = await storedSettings(pgDb(sql));
if (!env('KEYS_ENCRYPTION_KEY')) { console.error('The key that unlocks saved keys was not found. Run supabase/migrations/003_settings_in_database.sql first (SETUP.md, step 1).'); process.exit(1); }
const d: Deps = {
  db: pgDb(sql), fetch: (i, o) => fetch(i, o), now: () => new Date(), env, sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
  files: supabaseFiles(fetch, env('SUPABASE_URL')!, env('SUPABASE_SERVICE_ROLE_KEY')!), verifyUser: () => Promise.resolve(null),
  mail: (conn, secret) => plugFor(d, conn, secret),
};
const every = Math.max(20, Number(env('WORKER_EVERY_SECONDS')) || 60);
console.log(`Support AI worker started. Checking every ${every} seconds. Stop with Ctrl+C.`);
let stop = false; process.on('SIGINT', () => (stop = true)); process.on('SIGTERM', () => (stop = true));
while (!stop) {
  const t0 = Date.now();
  try { const r = await tick(d, undefined, 50_000); const read = r.inboxes.reduce((n: number, i: any) => n + (i.saved ?? 0), 0); if (read || r.jobs.done || r.jobs.stuck) console.log(new Date().toISOString(), `new emails: ${read}, drafted: ${r.jobs.done}, waiting: ${r.jobs.waiting}, stuck: ${r.jobs.stuck}`); }
  catch (e) { console.error(new Date().toISOString(), 'round failed:', (e as Error).message); }
  await new Promise((r) => setTimeout(r, Math.max(1000, every * 1000 - (Date.now() - t0))));
}
await sql.end();
