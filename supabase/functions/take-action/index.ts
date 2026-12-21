// Called only when YOU click a button: Send reply, Skip, or Take action. Uses the ticket's own store keys.
import { allowed } from '../_shared/guard.ts';
import { db, json, cors, event } from '../_shared/db.ts';
import { loadCreds } from '../_shared/creds.ts';
import { AtomicMail } from '../_shared/mail.ts';
import { Shopify } from '../_shared/shopify.ts';
import { Reign } from '../_shared/reign.ts';

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });
  if (!(await allowed(req))) return json({ error: 'Not allowed. Enter your setup password (or sign in).' }, 401);
  try {
    const { ticket_id, type, body, teach } = await req.json();
    const { data: t } = await db.from('tickets').select('*, customers(*)').eq('id', ticket_id).single();
    if (!t) return json({ error: 'Ticket not found' }, 404);
    const creds = await loadCreds(t.store_id);
    const s = creds.store;
    const name = t.customers.name || t.customers.email;

    // who clicked (optional, once login is on)
    let userId: string | null = null;
    const auth = req.headers.get('Authorization')?.replace('Bearer ', '');
    if (auth) { const { data } = await db.auth.getUser(auth); userId = data.user?.id ?? null; }

    if (type === 'skip') {
      await db.from('tickets').update({ status: 'resolved' }).eq('id', t.id);
      return json({ ok: true });
    }

    if (type === 'send_reply') {
      const text = (body ?? t.ai_draft ?? '').trim();
      if (!text) return json({ error: 'Reply is empty' }, 400);
      const mail = new AtomicMail(creds.mailKey);
      const { data: last } = await db.from('messages').select('message_id_header, body').eq('ticket_id', t.id).eq('direction', 'in').order('created_at', { ascending: false }).limit(1).maybeSingle();
      const sentId = await mail.send({ to: t.customers.email, toName: t.customers.name ?? '', subject: t.subject ?? '', text, inReplyTo: last?.message_id_header, fromEmail: s.support_email, fromName: s.name + ' Support' });
      await db.from('messages').insert({ store_id: t.store_id, ticket_id: t.id, direction: 'out', sent_by: 'human', from_email: s.support_email, subject: t.subject, body: text, jmap_email_id: sentId });
      const { data: first } = await db.from('messages').select('created_at').eq('ticket_id', t.id).order('created_at').limit(1).single();
      await db.from('tickets').update({ status: 'resolved', ai_draft: text, first_response_sec: t.first_response_sec ?? Math.round((Date.now() - new Date(first!.created_at).getTime()) / 1000) }).eq('id', t.id);
      if (teach && t.category && last) await db.from('playbook_examples').insert({ store_id: t.store_id, category: t.category, customer_text: last.body, reply_text: text });
      await event(t.store_id, t.id, 'sent', `Email sent to ${name}`, text.split('\n').filter(Boolean)[1] ?? '');
      return json({ ok: true });
    }

    if (type === 'run_suggested') {
      const a = t.suggested_action;
      if (!a) return json({ error: 'No action for this email' }, 400);
      if (t.action_done) return json({ error: 'Already done' }, 400);
      const shopify = new Shopify(creds.shopify), reign = new Reign(creds.reign);
      let status = 'done', detail: unknown = null;

      if (a === 'refund') {
        const legacy = t.shopify_order_id ?? (await shopify.findOrder(t.order_number, t.customers.email))?.legacyId;
        if (!legacy) return json({ error: 'No Shopify order found to refund' }, 400);
        detail = await shopify.refundOrder(legacy);
      } else if (a === 'cancel_vip' || a === 'refund_last_charge') {
        const r = a === 'cancel_vip' ? await reign.cancelVip(t.customers.email) : await reign.refundLastCharge(t.customers.email);
        if (a === 'refund_last_charge' && !r.manual) await reign.cancelVip(t.customers.email);
        status = r.manual ? 'manual' : 'done'; detail = r.detail;
      } else if (a === 'replacement' || a === 'update_address') {
        status = 'manual'; detail = a === 'replacement' ? 'Create a free replacement order in Shopify' : 'Edit the shipping address on the order in Shopify';
      }

      await db.from('actions').insert({ store_id: t.store_id, ticket_id: t.id, type: a, status, detail, done_by: userId });
      await db.from('tickets').update({ action_done: true }).eq('id', t.id);
      await event(t.store_id, t.id, 'lookup', status === 'manual' ? `Marked done (manual): ${a.replace(/_/g, ' ')}` : `Action taken: ${a.replace(/_/g, ' ')}`, `${name}${t.order_number ? ' · #' + t.order_number : ''}`);
      return json({ ok: true, status, detail });
    }

    return json({ error: 'Unknown action type' }, 400);
  } catch (err) {
    return json({ error: String(err) }, 500);
  }
});
