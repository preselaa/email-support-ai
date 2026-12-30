// Wraps a postgres.js connection in the tiny Db shape the app uses. Same code in Supabase (Deno) and in the Node worker.
import type { Db, Any } from './types.ts';

export function pgDb(sql: Any): Db {
  const wrap = (s: Any, inTx: boolean): Db => ({
    q: async (text, params = []) => [...(await s.unsafe(text, params as Any[]))],
    tx: (fn) => (inTx ? s.savepoint((t: Any) => fn(wrap(t, true))) : s.begin((t: Any) => fn(wrap(t, true)))),
  });
  return wrap(sql, false);
}

/** Supabase has two kinds of keys. The old ones are login tokens (they start with "ey") and go in both places. The new sb_ keys only go in "apikey". */
export const keyHeaders = (key: string): Record<string, string> => (key.startsWith('ey') ? { Authorization: `Bearer ${key}`, apikey: key } : { apikey: key });
/** The old key names are being phased out (early 2027). The new ones are a small list: {"default":"sb_secret_..."}. */
export function supabaseKey(env: (k: string) => string | undefined, kind: 'secret' | 'public'): string {
  const old = env(kind === 'secret' ? 'SUPABASE_SERVICE_ROLE_KEY' : 'SUPABASE_ANON_KEY');
  try { const j = JSON.parse(env(kind === 'secret' ? 'SUPABASE_SECRET_KEYS' : 'SUPABASE_PUBLISHABLE_KEYS') ?? '{}'); const k = j.default ?? Object.values(j)[0]; if (typeof k === 'string' && k) return k; } catch { /* not there: use the old one */ }
  return old ?? '';
}

/** File storage on Supabase Storage (private bucket), over plain HTTPS so it works anywhere. */
export function supabaseFiles(f: typeof fetch, url: string, serviceKey: string, bucket = 'support-attachments') {
  const h = keyHeaders(serviceKey);
  const enc = (p: string) => p.split('/').map(encodeURIComponent).join('/');
  return {
    async put(path: string, bytes: Uint8Array, contentType: string) {
      const r = await f(`${url}/storage/v1/object/${bucket}/${enc(path)}`, { method: 'POST', headers: { ...h, 'Content-Type': contentType, 'x-upsert': 'true' }, body: bytes as Any });
      if (!r.ok) throw new Error(`Could not save the attachment (${r.status}).`);
    },
    async signedUrl(path: string, seconds: number) {
      const r = await f(`${url}/storage/v1/object/sign/${bucket}/${enc(path)}`, { method: 'POST', headers: { ...h, 'Content-Type': 'application/json' }, body: JSON.stringify({ expiresIn: seconds }) });
      const j: Any = await r.json().catch(() => ({}));
      if (!r.ok || !j.signedURL) throw new Error('Could not open the attachment.');
      return `${url}/storage/v1${j.signedURL}`;
    },
    async remove(paths: string[]) {
      for (let i = 0; i < paths.length; i += 500) {
        const r = await f(`${url}/storage/v1/object/${bucket}`, { method: 'DELETE', headers: { ...h, 'Content-Type': 'application/json' }, body: JSON.stringify({ prefixes: paths.slice(i, i + 500) }) });
        if (!r.ok) throw new Error(`Could not delete the saved photos (${r.status}).`);
      }
    },
  };
}

/** Checks a login token with Supabase Auth and reads how strong the login is (aal2 = second code entered). */
export function supabaseVerifier(f: typeof fetch, url: string, anonKey: string) {
  return async (bearer: string) => {
    const r = await f(`${url}/auth/v1/user`, { headers: { Authorization: `Bearer ${bearer}`, apikey: anonKey } });
    if (!r.ok) return null;
    const u: Any = await r.json().catch(() => null);
    if (!u?.id || !u?.email) return null;
    let aal = 'aal1';
    try { const p = JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(bearer.split('.')[1].replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0)))); aal = p.aal ?? 'aal1'; } catch { /* stays aal1 */ }
    return { userId: u.id as string, email: String(u.email).toLowerCase(), aal, emailConfirmed: !!(u.email_confirmed_at ?? u.confirmed_at) };
  };
}

export function supabaseInviter(f: typeof fetch, url: string, serviceKey: string, appUrl?: string) {
  return async (email: string): Promise<'sent' | 'exists'> => {
    const r = await f(`${url}/auth/v1/invite${appUrl ? `?redirect_to=${encodeURIComponent(appUrl)}` : ''}`, { method: 'POST', headers: { ...keyHeaders(serviceKey), 'Content-Type': 'application/json' }, body: JSON.stringify({ email }) });
    if (r.status === 422) return 'exists';        // that person already has a login: no email goes out
    if (!r.ok) throw new Error(`Supabase could not send the invitation (${r.status})`);
    return 'sent';
  };
}
