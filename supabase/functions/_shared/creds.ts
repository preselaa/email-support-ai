// Loads one store's settings and API keys. Keys come from the store_secrets table (service role only).
import { db } from './db.ts';

// deno-lint-ignore no-explicit-any
export type Store = Record<string, any>;
export type Creds = {
  store: Store;
  mailKey: string;
  shopify: { domain: string; clientId: string; clientSecret: string; adminToken: string };
  aiKey: string;
  reign: { url: string; key: string };
};

export async function loadCreds(storeId: string): Promise<Creds> {
  const { data: store } = await db.from('stores').select('*').eq('id', storeId).single();
  if (!store) throw new Error('Store not found');
  const { data: s } = await db.from('store_secrets').select('*').eq('store_id', storeId).maybeSingle();
  return {
    store,
    mailKey: s?.atomic_mail_api_key ?? '',
    shopify: { domain: store.shopify_domain ?? '', clientId: s?.shopify_client_id ?? '', clientSecret: s?.shopify_client_secret ?? '', adminToken: s?.shopify_admin_token ?? '' },
    aiKey: s?.anthropic_api_key || Deno.env.get('ANTHROPIC_API_KEY') || '',   // per-store key, else the shared one
    reign: { url: s?.reign_api_url ?? '', key: s?.reign_api_key ?? '' },
  };
}
