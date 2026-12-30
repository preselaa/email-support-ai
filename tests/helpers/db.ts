// A real Postgres (PGlite, in memory) with the same pieces Supabase provides: auth.users, auth.uid(), auth.jwt(), the anon/authenticated roles.
// The real migration files run against it, so the security rules are tested for real.
import { PGlite } from '@electric-sql/pglite';
import { readFileSync, readdirSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import type { Db } from '../../supabase/functions/_shared/types.ts';

export const SUPABASE_STUBS = `
create schema if not exists auth;
create table auth.users (id uuid primary key default gen_random_uuid(), email text unique);
create or replace function auth.jwt() returns jsonb language sql stable as $$ select coalesce(nullif(current_setting('request.jwt.claims', true), ''), '{}')::jsonb $$;
create or replace function auth.uid() returns uuid language sql stable as $$ select nullif(auth.jwt() ->> 'sub', '')::uuid $$;
do $$ begin create role anon nologin; exception when duplicate_object then null; end $$;
do $$ begin create role authenticated nologin; exception when duplicate_object then null; end $$;
do $$ begin create role service_role nologin bypassrls; exception when duplicate_object then null; end $$;
grant usage on schema public, auth to anon, authenticated, service_role;
grant execute on function auth.jwt(), auth.uid() to anon, authenticated;
-- What new Supabase projects do (checked on the live project, Dec 30, 2026): logged-in people can NOT read a new table by default.
-- Every table the page reads needs its own "grant select". (Older projects granted everything. See OLD_DEFAULTS.)
alter default privileges in schema public grant truncate, references, trigger on tables to anon, authenticated, service_role;
`;
/** Projects made before Supabase changed this: everything is open by default, so the upgrade has to close it. */
export const OLD_DEFAULTS = `
alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
alter default privileges in schema public grant execute on functions to anon, authenticated, service_role;
`;

export type TestDb = Db & { pg: PGlite; asUser: <T>(userId: string | null, fn: (db: Db) => Promise<T>, opts?: { aal?: string; role?: string }) => Promise<T>; close: () => Promise<void> };

function wrap(pg: { query: PGlite['query'] }): Pick<Db, 'q'> {
  return { q: async (sql, params = []) => (await pg.query(sql, params as unknown[])).rows as never[] };
}

export async function makeDb(opts: { migrations?: string[]; oldDefaults?: boolean } = {}): Promise<TestDb> {
  const pg = new PGlite();
  await pg.exec(SUPABASE_STUBS + (opts.oldDefaults ? OLD_DEFAULTS : ''));
  const dir = new URL('../../supabase/migrations/', import.meta.url);
  const files = opts.migrations ?? readdirSync(dir).filter((f) => f.endsWith('.sql')).sort();
  for (const f of files) {
    const sql = readFileSync(new URL(f, dir), 'utf8').replace(/create extension if not exists pgcrypto;/g, '');
    try { await pg.exec(sql); } catch (e) { throw new Error(`Migration ${f} failed: ${(e as Error).message}`); }
  }
  let chain: Promise<unknown> = Promise.resolve();
  const lock = <T>(fn: () => Promise<T>): Promise<T> => { const p = chain.then(fn, fn); chain = p.catch(() => {}); return p; };
  const db: TestDb = {
    pg,
    q: (sql, params = []) => lock(async () => (await pg.query(sql, params as unknown[])).rows as never[]),
    tx: (fn) => lock(() => pg.transaction(async (t) => fn({ ...wrap(t as never), tx: (f) => f({ ...wrap(t as never), tx: () => { throw new Error('nested'); } }) } as Db)) as never),
    // Run queries exactly like the browser does: as the "authenticated" (or "anon") role with that user's login claims.
    asUser: (userId, fn, o = {}) => lock(() => pg.transaction(async (t) => {
      const role = o.role ?? (userId ? 'authenticated' : 'anon');
      await t.query(`select set_config('request.jwt.claims', $1, true)`, [JSON.stringify(userId ? { sub: userId, role, aal: o.aal ?? 'aal2' } : { role })]);
      await t.exec(`set local role ${role}`);
      try { return await fn({ ...wrap(t as never), tx: () => { throw new Error('nested'); } } as Db); }
      finally { await t.exec('reset role').catch(() => {}); }
    }) as never),
    close: () => pg.close(),
  };
  return db;
}

export async function addUser(db: Db, email: string): Promise<string> {
  const id = randomUUID();
  await db.q('insert into auth.users (id, email) values ($1, $2)', [id, email]);
  return id;
}
export async function addStore(db: Db, name: string, supportEmail: string): Promise<string> {
  const [s] = await db.q<{ id: string }>(`insert into stores (slug, name, support_email, signature) values ($1, $2, $3, $4) returning id`, [name.toLowerCase().replace(/\W+/g, '-'), name, supportEmail, name + ' Support']);
  return s.id;
}
export const presela = async (db: Db) => (await db.q<{ id: string }>(`select id from stores where slug = 'presela'`))[0].id;
