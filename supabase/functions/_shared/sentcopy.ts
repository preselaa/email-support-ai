// Sending over SMTP does not always leave a copy in the Sent folder, so the mail app shows the thread as unanswered.
// This adds the missing copy. It never sends anything.
import type { Any, Deps } from './types.ts';

export async function saveSentCopies(d: Deps, store: Any, conn: Any, plug: Any): Promise<void> {
  if (!plug.saveSent) return;
  const rows = await d.db.q<Any>(`select o.id, o.to_email, o.subject, o.body, o.message_id_header, o.sent_at, o.ticket_id, m.in_reply_to, cu.name as customer_name
    from outbox o join messages m on m.ticket_id = o.ticket_id and m.direction = 'out' and m.message_id_header = o.message_id_header
    join tickets t on t.id = o.ticket_id left join customers cu on cu.id = t.customer_id
    where o.store_id = $1 and o.status = 'sent' and o.saved_to_sent_at is null and o.sent_at > now() - interval '7 days' and lower(m.from_email) = lower($2)
    order by o.sent_at limit 5`, [store.id, conn.email]);
  for (const r of rows) {
    const earlier = await d.db.q<Any>(`select message_id_header as id from messages where ticket_id = $1 and message_id_header is not null and message_id_header <> $2
      and created_at <= $3 order by created_at`, [r.ticket_id, r.message_id_header, new Date(r.sent_at).toISOString()]);
    await plug.saveSent({ from: { email: conn.email, name: `${store.name} Support` }, to: { email: r.to_email, name: r.customer_name ?? undefined },
      subject: r.subject, text: r.body, messageId: r.message_id_header, inReplyTo: r.in_reply_to, references: earlier.map((x) => x.id).slice(-15) }, new Date(r.sent_at));
    await d.db.q('update outbox set saved_to_sent_at = now() where id = $1', [r.id]);
  }
}
