// OPTIONAL separate worker. Only needed if Supabase's edge functions cannot hold an IMAP connection for your provider,
// or for iCloud (which only sends on port 587, a port Supabase blocks). It runs the SAME code as the process-inbox function.
// Run it on any always-on machine:   npm install && npm run worker
// It needs these in the environment: SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, SUPABASE_DB_URL, KEYS_ENCRYPTION_KEY (same values as the functions).
import postgres from 'postgres';
import type { Deps } from '../supabase/functions/_shared/types.ts';
import { pgDb, supabaseFiles } from '../supabase/functions/_shared/pg.ts';
import { plugFor } from '../supabase/functions/_shared/mail/index.ts';
import { tick } from '../supabase/functions/_shared/jobs.ts';

const env = (k: string) => process.env[k];
for (const k of ['SUPABASE_URL', 'SUPABASE_SERVICE_ROLE_KEY', 'SUPABASE_DB_URL', 'KEYS_ENCRYPTION_KEY']) if (!env(k)) { console.error(`Missing ${k}. See SETUP.md, "Separate worker".`); process.exit(1); }
const sql = postgres(env('SUPABASE_DB_URL')!, { prepare: false, max: 3, onnotice: () => {} });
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
