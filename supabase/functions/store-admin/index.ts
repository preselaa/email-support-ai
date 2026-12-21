// Store setup: create/edit a store, save its API keys, test each connection.
// Keys are write-only: this function never sends a key back, only "set / not set".
// Until login is turned on, calls must carry the SETUP_TOKEN you chose (header x-setup-token).
import { db, json, cors } from '../_shared/db.ts';
import { loadCreds } from '../_shared/creds.ts';
import { AtomicMail } from '../_shared/mail.ts';
import { Shopify } from '../_shared/shopify.ts';
import { Reign } from '../_shared/reign.ts';
import { pingAI } from '../_shared/ai.ts';

const SETUP = Deno.env.get('SETUP_TOKEN') ?? '';
const SECRET_FIELDS = ['atomic_mail_api_key', 'shopify_client_id', 'shopify_client_secret', 'shopify_admin_token', 'anthropic_api_key', 'reign_api_url', 'reign_api_key'];
const STORE_FIELDS = ['name', 'support_email', 'shopify_domain', 'color', 'timezone', 'signature', 'tone', 'escalate_phone', 'active'];
const slugify = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'store';

// deno-lint-ignore no-explicit-any
const has = (s: any) => ({ mail: !!s?.atomic_mail_api_key, shopify: !!(s?.shopify_admin_token || (s?.shopify_client_id && s?.shopify_client_secret)), ai: !!s?.anthropic_api_key, reign: !!(s?.reign_api_url && s?.reign_api_key) });

async function runTest(storeId: string, service: string) {
  const c = await loadCreds(storeId);
  const one = async (name: string, fn: () => Promise<string>) => { try { return { service: name, ok: true, detail: await fn() }; } catch (e) { return { service: name, ok: false, detail: String(e instanceof Error ? e.message : e).slice(0, 400) }; } };
  const all = service === 'all';
  const out = [];
  if (all || service === 'mail') out.push(await one('mail', () => new AtomicMail(c.mailKey).ping()));
  if (all || service === 'shopify') out.push(await one('shopify', async () => { const sh = new Shopify(c.shopify); if (!sh.ready) throw new Error('Shopify is not connected yet.'); return await sh.ping(); }));
  if (all || service === 'ai') out.push(await one('ai', () => pingAI(c.aiKey)));
  if (all || service === 'reign') out.push(await one('reign', () => new Reign(c.reign).ping()));
  return out;
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });
  try {
    if (!SETUP) return json({ error: 'First set the SETUP_TOKEN secret in Supabase (any password you choose). See the README, step 4.' }, 403);
    if (req.headers.get('x-setup-token') !== SETUP) return json({ error: 'Wrong setup token.' }, 401);
    const p = await req.json();

    if (p.action === 'status') {
      const { data: stores } = await db.from('stores').select('id,last_sync,last_error').order('created_at');
      const { data: secrets } = await db.from('store_secrets').select('*');
      return json({ ok: true, shared_ai: !!Deno.env.get('ANTHROPIC_API_KEY'), stores: (stores ?? []).map(s => ({ ...s, has: has(secrets?.find(x => x.store_id === s.id)) })) });
    }

    if (p.action === 'test') return json({ ok: true, results: await runTest(p.store_id, p.service ?? 'all') });

    if (p.action === 'save') {
      const st = p.store ?? {};
      // deno-lint-ignore no-explicit-any
      const fields: Record<string, any> = {};
      for (const k of STORE_FIELDS) if (st[k] !== undefined) fields[k] = typeof st[k] === 'string' ? st[k].trim() : st[k];
      if (fields.shopify_domain) {
        const d = String(fields.shopify_domain).toLowerCase().replace(/^https?:\/\//, '').replace(/\/.*$/, '');
        if (!d.endsWith('.myshopify.com')) return json({ error: 'Use the store\'s .myshopify.com address (Shopify admin → Settings → Domains shows it), not the public website address.' }, 400);
        fields.shopify_domain = d;
      }
      if (fields.support_email !== undefined && !String(fields.support_email).includes('@')) return json({ error: 'Support email must be a full email address.' }, 400);

      let storeId = st.id as string | undefined;
      if (storeId) {
        if (Object.keys(fields).length) { const { error } = await db.from('stores').update(fields).eq('id', storeId); if (error) throw error; }
      } else {
        if (!fields.name || !fields.support_email) return json({ error: 'A store needs a name and a support email.' }, 400);
        let slug = slugify(fields.name);
        const { data: taken } = await db.from('stores').select('slug').like('slug', slug + '%');
        if (taken?.some(t => t.slug === slug)) slug += '-' + (taken.length + 1);
        const { data, error } = await db.from('stores').insert({ slug, signature: `${fields.name} Support`, ...fields }).select().single();
        if (error) throw error; storeId = data.id;
      }

      const sec: Record<string, string | null> = {};
      for (const k of SECRET_FIELDS) { const v = p.secrets?.[k]; if (typeof v === 'string' && v.trim()) sec[k] = v.trim(); }
      for (const k of (p.clear ?? []) as string[]) if (SECRET_FIELDS.includes(k)) sec[k] = null;
      if (Object.keys(sec).length) { const { error } = await db.from('store_secrets').upsert({ store_id: storeId, ...sec, updated_at: new Date().toISOString() }, { onConflict: 'store_id' }); if (error) throw error; }

      const { data: store } = await db.from('stores').select('*').eq('id', storeId).single();
      const { data: s } = await db.from('store_secrets').select('*').eq('store_id', storeId).maybeSingle();
      return json({ ok: true, store, has: has(s) });
    }

    return json({ error: 'Unknown action' }, 400);
  } catch (err) {
    return json({ error: String((err as Error)?.message ?? err) }, 500);
  }
});
