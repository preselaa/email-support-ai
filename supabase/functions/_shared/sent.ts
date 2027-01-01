// Replies the owner writes in their own mail app (Fastmail, Gmail...) instead of here.
// The Sent folder is only READ. A reply found there marks the thread as answered and becomes an example the AI learns from.
import type { Deps, Any, SentEmail } from './types.ts';
import { skipReason, customerAddress } from './skip.ts';
import { quickCategory } from './ai.ts';
import { scrub, firstName, storable } from './text.ts';
import { event } from './util.ts';

const MIN_LEARN = 20;      // "Hey" or "ok" teaches nothing

export async function learnSent(d: Deps, store: Any, connId: string, plug: Any, own: string[]): Promise<{ answered: number; learned: number }> {
  const out = { answered: 0, learned: 0 };
  if (!plug.fetchSent) return out;
  const [conn] = await d.db.q<Any>('select sent_cursor from mail_connections where id = $1', [connId]);
  const r = await plug.fetchSent(conn.sent_cursor, 20);
  let older = 0;
  for (const e of r.emails as SentEmail[]) {
    const done = await one(d, store, connId, e, own);
    if (done.answered) out.answered++;
    if (done.learned) { out.learned++; if (!done.answered) older++; }
  }
  await d.db.q('update mail_connections set sent_cursor = $2::text::jsonb where id = $1', [connId, JSON.stringify(r.cursor)]);
  if (older) await event(d, store.id, null, 'ai', `Learned from ${older} of your past ${older === 1 ? 'reply' : 'replies'}`, 'Read from your Sent folder');
  return out;
}

async function one(d: Deps, store: Any, connId: string, e: SentEmail, own: string[]): Promise<{ answered: boolean; learned: boolean }> {
  const no = { answered: false, learned: false };
  const text = storable(e.text).trim();
  if (!text) return no;
  // sent by this app: already saved and already learned from
  if (e.messageId && (await d.db.q('select 1 from messages where store_id = $1 and message_id_header = $2 union all select 1 from outbox where store_id = $1 and message_id_header = $2', [store.id, e.messageId])).length) return no;
  const refs = [...new Set([e.inReplyTo, ...e.references].filter(Boolean))];
  if (!refs.length) return no;      // not a reply to anything: an email the owner started is not customer support

  const [hit] = await d.db.q<Any>(`select m.id, m.ticket_id, m.body, m.created_at from messages m where m.store_id = $1 and m.direction = 'in'
    and m.message_id_header in (select jsonb_array_elements_text($2::text::jsonb)) order by (m.message_id_header = $3) desc, m.created_at desc limit 1`, [store.id, JSON.stringify(refs), e.inReplyTo]);

  if (hit) {
    return d.db.tx(async (db) => {
      const [t] = await db.q<Any>(`select t.*, c.email as customer_email, c.name as customer_name from tickets t join customers c on c.id = t.customer_id where t.id = $1 for update of t`, [hit.ticket_id]);
      // answered to somebody else (forwarded to a supplier, say), or a thread that never needed a reply
      if (t.status === 'skipped' || !e.toEmails.includes(String(t.reply_to_email || t.customer_email).toLowerCase())) return no;
      const [newest] = await db.q<Any>(`select id from messages where ticket_id = $1 and direction = 'in' order by created_at desc, id desc limit 1`, [t.id]);
      const at = new Date(Math.max(e.date.getTime(), new Date(hit.created_at).getTime() + 1)).toISOString();
      const saved = await db.q(`insert into messages (store_id, ticket_id, direction, sent_by, from_email, subject, body, provider_message_id, message_id_header, in_reply_to, unchanged, created_at)
        values ($1, $2, 'out', 'human', $3, $4, $5, $6, $7, $8, false, $9) on conflict do nothing returning id`,
        [store.id, t.id, e.fromEmail, storable(e.subject), text, `sent:${connId}:${e.providerId}`, e.messageId, e.inReplyTo, at]);
      if (!saved.length) return no;
      const open = newest.id === hit.id && t.status !== 'resolved';
      if (open) {
        await db.q(`update tickets set status = 'resolved', resolution = 'you_wrote', resolved_at = $2, urgent = false, ai_draft = $3, first_response_sec = coalesce(first_response_sec, greatest(0, extract(epoch from ($2::timestamptz - created_at))::int)) where id = $1`, [t.id, at, text]);
        await db.q(`update jobs set status = 'done', updated_at = now() where ticket_id = $1 and status in ('queued','waiting','stuck')`, [t.id]);
      } else await db.q('update tickets set updated_at = now() where id = $1', [t.id]);
      const learned = await learn(db, store, t.category ?? null, t.customer_id, String(hit.body), text, { names: [t.customer_name, String(t.customer_email).split('@')[0]], address: t.facts?.order?.address });
      await db.q(`insert into events (store_id, ticket_id, type, title, sub) values ($1, $2, 'sent', $3, 'Sent from your mail app')`, [store.id, t.id, `You answered ${firstName(t.customer_name ?? '', t.customer_email)}`]);
      return { answered: true, learned };
    });
  }

  // an email from before the app was connected: nothing to show, but still something to learn
  const q = e.answered;
  if (!q || skipReason(q, own)) return no;
  const who = customerAddress(q, own);
  if (!e.toEmails.includes(who)) return no;
  const [c] = await d.db.q<Any>('select id from customers where store_id = $1 and email = $2', [store.id, who]);
  return { answered: false, learned: await learn(d.db, store, null, c?.id ?? null, `${q.subject}\n${q.text}`, text, { names: [q.fromName, who.split('@')[0]] }) };
}

/** The same rule as a reply sent from here: the style is kept, the private details are not. */
async function learn(db: Any, store: Any, category: string | null, customerId: string | null, question: string, reply: string, known: Any): Promise<boolean> {
  if (reply.length < MIN_LEARN) return false;
  const cats: string[] = (await db.q('select id from playbook where store_id = $1', [store.id])).map((p: Any) => p.id);
  const cat = category && cats.includes(category) ? category : quickCategory(question, cats);
  if (!cat) return false;
  // the name after "Hi" is taken out even when it differs from the name on their email
  const answer = scrub(reply, known).replace(/^(\s*(?:hi|hello|hey|dear)[ \t]+)(?!there\b|\{)[\p{L}][\p{L}'\- ]{0,40}?(?=[ \t]*[,!:\r\n])/iu, '$1{first_name}').slice(0, 4000);
  const saved = await db.q(`insert into playbook_examples (store_id, category, customer_id, customer_text, reply_text)
    select $1, $2, $3::uuid, $4, $5 where not exists (select 1 from playbook_examples where store_id = $1 and reply_text = $5) returning id`, [store.id, cat, customerId, scrub(question, known).slice(0, 2000), answer]);
  return saved.length > 0;
}
