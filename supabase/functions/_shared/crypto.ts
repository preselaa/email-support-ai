// Keys are stored encrypted (AES-256-GCM). The master key is the KEYS_ENCRYPTION_KEY secret, which only the edge functions have.
// A copy of the database alone cannot read any store's keys.
const te = new TextEncoder(), td = new TextDecoder();
const b64 = (u: Uint8Array) => { let s = ''; for (const b of u) s += String.fromCharCode(b); return btoa(s); };
const unb64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

async function key(master: string, usage: KeyUsage[]): Promise<CryptoKey> {
  if (!master || master.length < 32) throw new Error('KEYS_ENCRYPTION_KEY is missing or too short. Run 003_settings_in_database.sql in Supabase (see SETUP.md, step 1).');
  const raw = await crypto.subtle.digest('SHA-256', te.encode(master));
  return crypto.subtle.importKey('raw', raw, 'AES-GCM', false, usage);
}

export async function seal(master: string, value: unknown): Promise<string> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, await key(master, ['encrypt']), te.encode(JSON.stringify(value))));
  return `v1.${b64(iv)}.${b64(ct)}`;
}

// deno-lint-ignore no-explicit-any
export async function open(master: string, sealed: string | null | undefined): Promise<any> {
  if (!sealed) return null;
  const [v, iv, ct] = sealed.split('.');
  if (v !== 'v1' || !iv || !ct) throw new Error('Saved key is in an unknown format.');
  try {
    const pt = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: unb64(iv) }, await key(master, ['decrypt']), unb64(ct));
    return JSON.parse(td.decode(pt));
  } catch { throw new Error('A saved key could not be unlocked. KEYS_ENCRYPTION_KEY was changed after the key was saved. Enter the key again on the Connect page.'); }
}

// Signed, short-lived state for the Google / Microsoft sign-in round trip.
async function hmac(master: string, data: string): Promise<string> {
  const k = await crypto.subtle.importKey('raw', te.encode('state:' + master), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return b64(new Uint8Array(await crypto.subtle.sign('HMAC', k, te.encode(data)))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
export async function signState(master: string, payload: Record<string, unknown>, ttlSec: number, now: Date): Promise<string> {
  const body = b64(te.encode(JSON.stringify({ ...payload, exp: Math.floor(now.getTime() / 1000) + ttlSec }))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  return `${body}.${await hmac(master, body)}`;
}
// deno-lint-ignore no-explicit-any
export async function readState(master: string, state: string, now: Date): Promise<any | null> {
  const [body, sig] = String(state ?? '').split('.');
  if (!body || !sig) return null;
  const want = await hmac(master, body);
  if (want.length !== sig.length) return null;
  let diff = 0; for (let i = 0; i < want.length; i++) diff |= want.charCodeAt(i) ^ sig.charCodeAt(i);
  if (diff) return null;
  try {
    const p = JSON.parse(td.decode(unb64(body.replace(/-/g, '+').replace(/_/g, '/'))));
    return p.exp && p.exp >= Math.floor(now.getTime() / 1000) ? p : null;
  } catch { return null; }
}

export function safeEqual(a: string, b: string): boolean {
  if (!a || !b || a.length !== b.length) return false;
  let d = 0; for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}
