// Who is calling, and what may they do. Every edge function goes through here.
//   * No login = nothing. (The old "setup password" and no-login test mode are gone.)
//   * A logged-in person only reaches stores they were invited to, and needs the second code (authenticator app).
//   * Only owners can refund, cancel, change keys, invite people or connect inboxes.
//   * The every-minute worker proves itself with its own long secret, which lives in Supabase Vault (not in the schedule text).
import type { Deps, Caller, Any } from './types.ts';
import { safeEqual } from './crypto.ts';
import { HttpError } from './util.ts';

export type Who = { caller: Caller; worker: boolean };
export type Headers = Record<string, string | undefined>;
const h = (headers: Headers, name: string) => headers[name] ?? headers[name.toLowerCase()] ?? '';

export async function identify(d: Deps, headers: Headers): Promise<Who> {
  const ws = d.env('WORKER_SECRET') ?? '';
  const given = h(headers, 'x-worker-secret');
  if (given && ws.length >= 24 && safeEqual(given, ws)) return { caller: null, worker: true };
  const bearer = h(headers, 'authorization').replace(/^Bearer\s+/i, '').trim();
  if (!bearer) return { caller: null, worker: false };
  return { caller: await d.verifyUser(bearer).catch(() => null), worker: false };
}

export async function mfaRequired(d: Pick<Deps, 'db'>): Promise<boolean> {
  const [c] = await d.db.q<Any>('select require_mfa from app_config limit 1');
  return c ? !!c.require_mfa : true;
}

export function requireLogin(w: Who): NonNullable<Caller> {
  if (!w.caller) throw new HttpError(401, 'Please log in.');
  return w.caller;
}

/** Returns the caller's role in this store, or throws. */
export async function requireMember(d: Deps, w: Who, storeId: string, needOwner = false): Promise<{ userId: string | null; role: 'owner' | 'agent' | 'worker' }> {
  if (w.worker) { if (needOwner) throw new HttpError(403, 'Only a store owner can do this.'); return { userId: null, role: 'worker' }; }
  const c = requireLogin(w);
  if (!storeId) throw new HttpError(400, 'No store was given.');
  if ((await mfaRequired(d)) && c.aal !== 'aal2') throw new HttpError(403, 'Enter the code from your authenticator app first.', { need_mfa: true });
  const [m] = await d.db.q<Any>('select role from store_members where store_id = $1 and user_id = $2', [storeId, c.userId]);
  if (!m) throw new HttpError(403, 'You do not have access to this store.');
  if (needOwner && m.role !== 'owner') throw new HttpError(403, 'Only a store owner can do this.');
  return { userId: c.userId, role: m.role };
}

export async function storeOfTicket(d: Deps, ticketId: string): Promise<string> {
  const [t] = await d.db.q<Any>('select store_id from tickets where id = $1', [ticketId]);
  if (!t) throw new HttpError(404, 'Thread not found');
  return t.store_id;
}

/** First login: turn invitations for this email into access. The very first owner is the address in app_config.owner_email (or the OWNER_EMAIL secret). */
export async function whoami(d: Deps, w: Who) {
  const c = requireLogin(w);
  const email = c.email.toLowerCase(), need = await mfaRequired(d);
  // Access is handed out only to someone who proved the address is theirs AND entered the second code.
  // Without this, anybody who signs up with the owner's address would become the owner.
  const proven = c.emailConfirmed && (!need || c.aal === 'aal2');
  const invites = proven ? await d.db.q<Any>('select * from invites where email = $1 and accepted_at is null', [email]) : [];
  for (const inv of invites) {
    // a new invitation can raise a helper to owner, but never quietly takes an owner's rights away
    await d.db.q(`insert into store_members (store_id, user_id, role) values ($1, $2, $3) on conflict (store_id, user_id) do update set role = case when store_members.role = 'owner' then 'owner' else excluded.role end`, [inv.store_id, c.userId, inv.role]);
    await d.db.q('update invites set accepted_at = now() where id = $1', [inv.id]);
  }
  const owner = (d.env('OWNER_EMAIL') ?? '').trim().toLowerCase();
  if (proven && owner && email === owner) {
    // the named owner owns every store that has no owner yet (first setup, or a store whose owner was removed)
    await d.db.q(`insert into store_members (store_id, user_id, role) select s.id, $1, 'owner' from stores s
      where not exists (select 1 from store_members m where m.store_id = s.id and m.role = 'owner') on conflict (store_id, user_id) do update set role = 'owner'`, [c.userId]);
  }
  const stores = await d.db.q<Any>('select store_id, role from store_members where user_id = $1', [c.userId]);
  return { ok: true, email, user_id: c.userId, email_confirmed: c.emailConfirmed, mfa_required: need, mfa_ok: !need || c.aal === 'aal2', stores, can_create_store: (proven && !!owner && email === owner) || stores.some((s) => s.role === 'owner') };
}
