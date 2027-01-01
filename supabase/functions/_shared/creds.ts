// Loads one store's settings and (decrypted) API keys. Keys never leave the edge functions.
import type { Deps, Any } from './types.ts';
import { open, seal } from './crypto.ts';

export type Creds = {
  store: Any;
  shopify: { domain: string; clientId: string; clientSecret: string; adminToken: string };
  aiKey: string;
  reign: { key: string; scopes?: string[] | null; mode: 'live' | 'test' | '' };
};

const master = (d: Deps) => d.env('KEYS_ENCRYPTION_KEY') ?? '';

export async function saveCredential(d: Deps, storeId: string, service: 'shopify' | 'reign' | 'ai', secret: Any, meta: Any = {}) {
  const enc = await seal(master(d), secret);
  await d.db.q(`insert into store_credentials (store_id, service, secret_enc, meta, updated_at) values ($1, $2, $3, $4::text::jsonb, now())
    on conflict (store_id, service) do update set secret_enc = excluded.secret_enc, meta = excluded.meta, updated_at = now()`, [storeId, service, enc, JSON.stringify(meta)]);
}
export async function clearCredential(d: Deps, storeId: string, service: string) {
  await d.db.q('delete from store_credentials where store_id = $1 and service = $2', [storeId, service]);
}

/** Old installs kept keys as plain text in store_secrets. Move them into the encrypted table once, then blank the old columns. */
async function moveLegacy(d: Deps, storeId: string) {
  const [s] = await d.db.q('select * from store_secrets where store_id = $1', [storeId]);
  if (!s) return;
  const has = await d.db.q<{ service: string }>('select service from store_credentials where store_id = $1', [storeId]);
  const got = new Set(has.map((x) => x.service));
  if (!got.has('shopify') && (s.shopify_admin_token || (s.shopify_client_id && s.shopify_client_secret)))
    await saveCredential(d, storeId, 'shopify', { clientId: s.shopify_client_id ?? '', clientSecret: s.shopify_client_secret ?? '', adminToken: s.shopify_admin_token ?? '' });
  if (!got.has('ai') && s.anthropic_api_key) await saveCredential(d, storeId, 'ai', { key: s.anthropic_api_key });
  // old Reign and Atomic keys are not carried over: the Reign address was a guess, and the Atomic key was for a different Atomic product
  await d.db.q(`update store_secrets set atomic_mail_api_key = null, shopify_client_id = null, shopify_client_secret = null, shopify_admin_token = null,
    anthropic_api_key = null, reign_api_url = null, reign_api_key = null, updated_at = now() where store_id = $1`, [storeId]);
}

export async function loadCreds(d: Deps, storeId: string): Promise<Creds> {
  const [store] = await d.db.q('select * from stores where id = $1', [storeId]);
  if (!store) throw new Error('Store not found');
  await moveLegacy(d, storeId);
  const rows = await d.db.q<{ service: string; secret_enc: string; meta: Any }>('select service, secret_enc, meta from store_credentials where store_id = $1', [storeId]);
  const get = async (svc: string) => { const r = rows.find((x) => x.service === svc); return r ? await open(master(d), r.secret_enc) : null; };
  const sh = await get('shopify'), ai = await get('ai'), rg = await get('reign');
  const reignKey: string = rg?.key ?? '';
  return {
    store,
    shopify: { domain: store.shopify_domain ?? '', clientId: sh?.clientId ?? '', clientSecret: sh?.clientSecret ?? '', adminToken: sh?.adminToken ?? '' },
    aiKey: ai?.key || d.env('ANTHROPIC_API_KEY') || '',
    reign: { key: reignKey, scopes: (rows.find((x) => x.service === 'reign')?.meta?.scopes ?? null) as string[] | null, mode: reignKey.startsWith('reign_test_') ? 'test' : reignKey ? 'live' : '' },
  };
}

/** What is connected, as yes/no only. Safe to send to the browser. */
export async function connectionStatus(d: Deps, storeId: string) {
  await moveLegacy(d, storeId);
  const rows = await d.db.q<{ service: string; meta: Any; updated_at: Date }>('select service, meta, updated_at from store_credentials where store_id = $1', [storeId]);
  const has = (s: string) => rows.find((r) => r.service === s);
  return {
    shopify: !!has('shopify'), reign: !!has('reign'), reign_meta: has('reign')?.meta ?? null,
    ai: !!has('ai') || !!d.env('ANTHROPIC_API_KEY'), ai_shared: !has('ai') && !!d.env('ANTHROPIC_API_KEY'),
  };
}
