// Supabase (Deno) glue: builds the real database connection, file storage and login check, and serves a handler.
// Nothing with logic lives here. All logic is in the other _shared files, which the tests cover.
import postgres from 'postgres';
import type { Deps } from './types.ts';
import { pgDb, supabaseFiles, supabaseVerifier, supabaseInviter, supabaseKey, storedSettings, settingReader } from './pg.ts';
import { plugFor } from './mail/index.ts';
import type { Req, Res } from './api.ts';

declare const Deno: { env: { get(k: string): string | undefined }; serve(h: (r: Request) => Response | Promise<Response>): void };
let stored: Record<string, string> = {};
const env = settingReader((k) => Deno.env.get(k), () => stored);

let loaded: Promise<void> | null = null; let loadedAt = 0;
/** Reads the settings kept in the database (Vault + app_config). */
export function ready(): Promise<void> {
  // Read again once a minute, so a change in the database (for example the owner's email) is picked up without redeploying.
  // A failed or empty read never wipes what we already have: the key that unlocks saved keys must not vanish mid-flight.
  if (!loaded || Date.now() - loadedAt > 60_000) {
    loadedAt = Date.now();
    loaded = storedSettings(deps().db).then((s) => { stored = { ...stored, ...s }; }).catch((e) => { if (!Object.keys(stored).length) loaded = null; throw e; });
  }
  return loaded;
}

let cached: Deps | null = null;
export function deps(): Deps {
  if (cached) return cached;
  const url = env('SUPABASE_URL')!, service = supabaseKey(env, 'secret'), anon = supabaseKey(env, 'public') || service;
  const dbUrl = env('SUPABASE_DB_URL');
  if (!dbUrl) throw new Error('SUPABASE_DB_URL is missing.');
  const sql = postgres(dbUrl, { prepare: false, max: 3, idle_timeout: 20, connect_timeout: 10, onnotice: () => {} });
  const d: Deps = {
    db: pgDb(sql), fetch: (i, o) => fetch(i, o), now: () => new Date(), env, sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
    files: supabaseFiles(fetch, url, service), verifyUser: supabaseVerifier(fetch, url, anon), inviteUser: (email) => supabaseInviter(fetch, url, service, env('APP_URL'))(email),
    mail: (conn, secret) => plugFor(d, conn, secret),
  };
  return (cached = d);
}

function cors(req: Request): Record<string, string> {
  // The dashboard's own address only (APP_URL). Login tokens are what actually guard the functions.
  const app = env('APP_URL'); const origin = req.headers.get('Origin') ?? '';
  let allow = '*';
  if (app) { try { allow = new URL(app).origin; } catch { /* keep * */ } if (/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin)) allow = origin; }
  return { 'Access-Control-Allow-Origin': allow, 'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type, x-worker-secret', 'Access-Control-Allow-Methods': 'POST, OPTIONS', Vary: 'Origin' };
}

export function serve(handler: (d: Deps, req: Req) => Promise<Res>) {
  Deno.serve(async (req) => {
    await ready().catch((e) => console.error('settings', e));
    const c = cors(req);
    if (req.method === 'OPTIONS') return new Response('ok', { headers: c });
    const send = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { ...c, 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } });
    if (req.method !== 'POST') return send(405, { error: 'Use POST.' });
    try {
      const headers: Record<string, string> = {}; req.headers.forEach((v, k) => (headers[k.toLowerCase()] = v));
      const body = await req.json().catch(() => ({}));
      const res = await handler(deps(), { headers, body });
      return send(res.status, res.body);
    } catch (e) {
      console.error(e);
      return send(500, { error: 'Something went wrong on the server. Check Health, then try again.' });
    }
  });
}
