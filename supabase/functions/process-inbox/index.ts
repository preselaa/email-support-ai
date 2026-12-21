// Runs every minute (pg_cron). Reads new emails → saves thread → AI drafts → only sends if a category is set to Auto and has no action.
import { db, json, cors, event } from '../_shared/db.ts';
import { fetchNewEmails, sendEmail } from '../_shared/jmap.ts';
import { analyze } from '../_shared/ai.ts';
import { findOrder } from '../_shared/shopify.ts';

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });
  const started = Date.now();
  try {
    const { data: s } = await db.from('app_settings').select('*').eq('id', 1).single();
    const since = new Date(new Date(s.last_sync).getTime() - 5 * 60000).toISOString();
    const emails = await fetchNewEmails(since);
    const { data: playbook } = await db.from('playbook').select('*').order('sort');
    let processed = 0;

    for (const e of emails) {
      if (e.fromEmail === s.support_email.toLowerCase()) continue;                       // our own replies
      const { data: seen } = await db.from('messages').select('id').eq('jmap_email_id', e.id).maybeSingle();
      if (seen) continue;

      // customer
      const { data: cust } = await db.from('customers').upsert({ email: e.fromEmail, name: e.fromName || null }, { onConflict: 'email', ignoreDuplicates: false }).select().single();

      // ticket = thread
      let { data: ticket } = await db.from('tickets').select('*').eq('jmap_thread_id', e.threadId).maybeSingle();
      if (!ticket) ({ data: ticket } = await db.from('tickets').insert({ customer_id: cust.id, jmap_thread_id: e.threadId, subject: e.subject, created_at: e.receivedAt }).select().single());
      else await db.from('tickets').update({ status: 'open', action_done: false }).eq('id', ticket.id);

      await db.from('messages').insert({ ticket_id: ticket.id, direction: 'in', sent_by: 'customer', from_email: e.fromEmail, subject: e.subject, body: e.text, jmap_email_id: e.id, message_id_header: e.messageId, created_at: e.receivedAt });
      const name = cust.name || e.fromEmail;
      await event(ticket.id, 'received', `Email received from ${name}`, `"${e.subject}"`);
      processed++;

      if (s.paused) { await event(ticket.id, 'draft', 'Queued. AI is paused', name); continue; }

      try {
        const { data: msgs } = await db.from('messages').select('direction,body').eq('ticket_id', ticket.id).order('created_at');
        const thread = msgs!.map(m => ({ from: m.direction === 'in' ? 'customer' : 'us', text: m.body }));
        const guess = (e.subject + ' ' + e.text).match(/#?\b(\d{4,6})\b/)?.[1] ?? ticket.order_number ?? null;
        const order = await findOrder(guess, e.fromEmail).catch(() => null);
        if (order) await event(ticket.id, 'lookup', `Found order ${order.name}`, `${order.product} · $${order.total} · ${order.fulfillment}`);

        const { data: examples } = await db.from('playbook_examples').select('*').order('created_at', { ascending: false }).limit(15);
        const ai = await analyze({ thread, customerName: name, order, playbook: playbook!, examples: examples ?? [], signature: s.signature, tone: s.tone });
        const pb = playbook!.find(p => p.id === ai.category) ?? playbook!.find(p => p.id === 'product_q')!;
        await event(ticket.id, 'ai', `Categorized: ${pb.name}`, `Confidence ${Math.round(ai.confidence * 100)}% · sentiment ${ai.sentiment}`);

        const escalate = pb.mode === 'human' || ai.sentiment === 'angry';
        const autoSend = pb.mode === 'auto' && !pb.action_type && !escalate && ai.confidence >= 0.8;
        const base = { category: pb.id, sentiment: ai.sentiment, confidence: ai.confidence, ai_draft: ai.reply, suggested_action: pb.action_type,
          order_number: order?.name?.replace('#', '') ?? ai.order_number, shopify_order_id: order?.legacyId ?? null, product: order?.product ?? null, amount: order ? +order.total : null, tracking_url: order?.trackingUrl ?? null };

        if (autoSend) {
          const sentId = await sendEmail({ to: e.fromEmail, toName: cust.name ?? '', subject: e.subject, text: ai.reply, inReplyTo: e.messageId, references: e.references, fromEmail: s.support_email });
          await db.from('messages').insert({ ticket_id: ticket.id, direction: 'out', sent_by: 'ai', from_email: s.support_email, subject: e.subject, body: ai.reply, jmap_email_id: sentId });
          await db.from('tickets').update({ ...base, status: 'resolved', first_response_sec: ticket.first_response_sec ?? Math.round((Date.now() - new Date(e.receivedAt).getTime()) / 1000) }).eq('id', ticket.id);
          await event(ticket.id, 'sent', `Email sent to ${name}`, ai.reply.split('\n').filter(Boolean)[1] ?? '');
        } else {
          await db.from('tickets').update({ ...base, status: escalate ? 'escalated' : 'pending' }).eq('id', ticket.id);
          await event(ticket.id, escalate ? 'escalated' : 'draft', escalate ? `Escalated to you: ${pb.name}` : 'Draft ready for approval', `${name} · ${pb.name}`);
        }
      } catch (err) {
        await db.from('tickets').update({ status: 'escalated' }).eq('id', ticket.id);
        await event(ticket.id, 'escalated', 'AI error, needs you', String(err).slice(0, 140));
      }
    }

    await db.from('app_settings').update({ last_sync: new Date(started).toISOString() }).eq('id', 1);
    return json({ ok: true, fetched: emails.length, processed });
  } catch (err) {
    return json({ ok: false, error: String(err) }, 500);
  }
});
