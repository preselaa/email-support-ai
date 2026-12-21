import { createClient } from 'npm:@supabase/supabase-js@2';
export const db = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!);
export const cors = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type, x-setup-token' };
export const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { ...cors, 'Content-Type': 'application/json' } });
export async function event(store_id: string, ticket_id: string | null, type: string, title: string, sub = '') { await db.from('events').insert({ store_id, ticket_id, type, title, sub }); }
