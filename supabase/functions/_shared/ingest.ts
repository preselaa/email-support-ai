// Step 1 of handling an email: SAVE IT FIRST, before anything else can fail. Then queue a job for it.
// Also: reading every connected inbox, page by page, with a lock so two runs never read the same inbox at once.
import type { Deps, InEmail, Any } from './types.ts';
import { skipReason, customerAddress } from './skip.ts';
import { cleanLine } from './text.ts';
import { quickCategory } from './ai.ts';
import { open, seal } from './crypto.ts';
import { event, alertOwner, errText } from './util.ts';

const SAFE_TYPES = /^(image\/(jpeg|png|gif|webp|heic|heif)|application\/pdf|text\/plain)$/;
const IMAGE = /^image\/(jpeg|png|gif|webp)$/;      // only these are ever shown inline. Never SVG or HTML

export type Saved = { ticketId: string; messageId: string; skipped: string | null };

/** Saves one email (thread, message, attachments) and queues its job. Returns null if it was already saved. */
export async function saveEmail(d: Deps, store: Any, connectionId: string | null, e: InEmail, source: 'mail' | 'paste' = 'mail', ownEmails: string[] = []): Promise<Saved | null> {
  const own = [...new Set([store.support_email, ...ownEmails].filter(Boolean).map((x: string) => x.toLowerCase()))];
  const saved = await d.db.tx(async (db) => {
    // never save the same email twice (same inbox id, or same Message-ID seen through another inbox)
    if ((await db.q('select 1 from messages where store_id = $1 and provider_message_id = $2', [store.id, e.providerId])).length) return null;
    if (e.messageId && (await db.q('select 1 from messages where store_id = $1 and message_id_header = $2', [store.id, e.messageId])).length) return null;

    const skip = source === 'paste' ? null : skipReason(e, own);
    const custEmail = customerAddress(e, own);
    if (!custEmail) return null;
    const fromIsCustomer = custEmail === e.fromEmail.toLowerCase();
    const [cust] = await db.q(`insert into customers (store_id, email, name) values ($1, $2, nullif($3, ''))
      on conflict (store_id, email) do update set name = coalesce(customers.name, excluded.name) returning *`, [store.id, custEmail, fromIsCustomer ? cleanLine(e.fromName, 120) : '']);

    // which thread? 1) a message this one replies to  2) the inbox's own thread id  3) a new thread
    let ticket: Any = null;
    if (!skip) {
      const refs = [...new Set([e.inReplyTo, ...e.references].filter(Boolean))] as string[];
      if (refs.length) {
        [ticket] = await db.q(`select t.* from messages m join tickets t on t.id = m.ticket_id
          where m.store_id = $1 and m.message_id_header in (select jsonb_array_elements_text($2::text::jsonb)) and t.status <> 'skipped' order by m.created_at desc limit 1`, [store.id, JSON.stringify(refs)]);
      }
      if (!ticket && e.providerThreadId) [ticket] = await db.q('select * from tickets where store_id = $1 and provider_thread_id = $2', [store.id, e.providerThreadId]);
    }
    const subject = cleanLine(e.subject, 300) || '(no subject)';
    if (!ticket) {
      [ticket] = await db.q(`insert into tickets (store_id, customer_id, connection_id, source, provider_thread_id, subject, status, skip_reason, reply_to_email, created_at, last_inbound_at)
        values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $10) returning *`,
        [store.id, cust.id, connectionId, source, skip ? null : e.providerThreadId, subject, skip ? 'skipped' : 'open', skip?.why ?? null, custEmail, e.date.toISOString()]);
    } else {
      // A new reply re-opens the thread. It does NOT reset actions: those are tracked per order, not per email (bug 16).
      await db.q(`update tickets set status = 'open', resolution = null, resolved_at = null, last_inbound_at = $2, reply_to_email = $3 where id = $1`, [ticket.id, e.date.toISOString(), custEmail]);
    }
    const [msg] = await db.q(`insert into messages (store_id, ticket_id, direction, sent_by, from_email, from_name, reply_to, subject, body, body_original, provider_message_id, message_id_header, in_reply_to, auto_kind, created_at)
      values ($1, $2, 'in', 'customer', $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13) returning id`,
      [store.id, ticket.id, e.fromEmail.toLowerCase(), cleanLine(e.fromName, 120), e.replyTo, subject, e.text || '(no text)', e.original, e.providerId, e.messageId, e.inReplyTo, skip?.kind ?? null, e.date.toISOString()]);

    const name = cust.name || custEmail;
    if (skip) {
      await db.q(`insert into events (store_id, ticket_id, type, title, sub) values ($1, $2, 'skipped', $3, $4)`, [store.id, ticket.id, `Skipped: ${skip.why}`, `${name} · "${subject}"`.slice(0, 300)]);
    } else {
      if (!ticket.category) {
        const cats = (await db.q<{ id: string }>('select id from playbook where store_id = $1', [store.id])).map((p) => p.id);
        const quick = quickCategory(`${subject}\n${e.text}`, cats);
        if (quick) await db.q('update tickets set category = $2 where id = $1 and category is null', [ticket.id, quick]);
      }
      await db.q(`insert into jobs (store_id, kind, ticket_id, message_id) values ($1, 'draft', $2, $3) on conflict (kind, message_id) do nothing`, [store.id, ticket.id, msg.id]);
      await db.q(`insert into events (store_id, ticket_id, type, title, sub) values ($1, $2, 'received', $3, $4)`, [store.id, ticket.id, `Email received from ${name}`.slice(0, 200), `"${subject}"`.slice(0, 300)]);
    }
    return { ticketId: ticket.id as string, messageId: msg.id as string, skipped: skip?.why ?? null };
  });
  if (!saved) return null;

  // Attachments are saved after the email itself, so a storage hiccup can never lose the email.
  for (const a of e.attachments.slice(0, 10)) {
    const type = a.contentType.split(';')[0].trim();
    let path: string | null = null;
    if (a.content && SAFE_TYPES.test(type)) {
      path = `${store.id}/${saved.messageId}/${crypto.randomUUID()}-${a.filename.replace(/[^\w.\-]+/g, '_').slice(-60)}`;
      try { await d.files.put(path, a.content, type); } catch { path = null; }
    }
    await d.db.q('insert into attachments (store_id, message_id, filename, content_type, size_bytes, is_image, storage_path) values ($1, $2, $3, $4, $5, $6, $7)',
      [store.id, saved.messageId, a.filename, type, a.size, IMAGE.test(type) && !!path, path]);
  }
  return saved;
}

const master = (d: Deps) => d.env('KEYS_ENCRYPTION_KEY') ?? '';

/** Reads everything new from one inbox. Pages through all of it and remembers the last email finished (bug 10). */
export async function pollConnection(d: Deps, connId: string, budgetMs = 40_000): Promise<{ fetched: number; saved: number; skipped: number; error?: string }> {
  // lock: only one reader per inbox at a time (bug 11)
  const [conn] = await d.db.q(`update mail_connections set poll_locked_until = now() + interval '3 minutes', last_checked_at = now()
    where id = $1 and status <> 'disconnected' and (poll_locked_until is null or poll_locked_until < now()) returning *`, [connId]);
  if (!conn) return { fetched: 0, saved: 0, skipped: 0 };
  const [store] = await d.db.q('select * from stores where id = $1', [conn.store_id]);
  const out = { fetched: 0, saved: 0, skipped: 0 };
  const started = d.now().getTime();
  try {
    const secret = await open(master(d), conn.secret_enc);
    const plug = await d.mail(conn, secret);
    const ownEmails = (await d.db.q<{ email: string }>('select email from mail_connections where store_id = $1', [store.id])).map((c) => c.email);
    let cursor = conn.cursor;
    if (!cursor) {
      // first run: start at "now" (or the older date the owner picked), so old mail is never answered by surprise
      const older = new Date(conn.start_at).getTime() < new Date(conn.created_at).getTime() - 60_000;
      cursor = await plug.startCursor(older ? new Date(conn.start_at) : null);
      await d.db.q('update mail_connections set cursor = $2::text::jsonb where id = $1', [connId, JSON.stringify(cursor)]);
    }
    for (let page = 0; page < 200; page++) {
      const r = await plug.fetchNew(cursor, 50);
      for (const e of r.emails) {
        out.fetched++;
        const s = await saveEmail(d, store, conn.id, e, 'mail', ownEmails);
        if (s) { out.saved++; if (s.skipped) out.skipped++; }
      }
      // the position is saved only after every email on the page is safely stored
      cursor = r.cursor;
      await d.db.q(`update mail_connections set cursor = $2::text::jsonb, poll_locked_until = now() + interval '3 minutes' where id = $1`, [connId, JSON.stringify(cursor)]);
      if (!r.more || d.now().getTime() - started > budgetMs) break;
    }
    const fresh = plug.newSecret?.();
    if (fresh) await d.db.q('update mail_connections set secret_enc = $2 where id = $1', [connId, await seal(master(d), fresh)]);
    await d.db.q(`update mail_connections set status = 'active', last_ok_at = now(), last_error = null, poll_locked_until = null where id = $1`, [connId]);
    return out;
  } catch (err) {
    const msg = errText(err);
    await d.db.q(`update mail_connections set status = 'error', last_error = $2, poll_locked_until = null where id = $1`, [connId, msg]);
    if (conn.status !== 'error') { await event(d, store.id, null, 'error', `Could not read ${conn.email}`, msg); await alertOwner(d, store, `The inbox ${conn.email} stopped connecting. Open Health.`); }
    return { ...out, error: msg };
  }
}
