// Step 1 of handling an email: SAVE IT FIRST, before anything else can fail. Then queue a job for it.
// Also: reading every connected inbox, page by page, with a lock so two runs never read the same inbox at once.
import type { Deps, InEmail, Any } from './types.ts';
import { skipReason, customerAddress } from './skip.ts';
import { cleanLine, storable } from './text.ts';
import { quickCategory } from './ai.ts';
import { open, seal } from './crypto.ts';
import { event, alertOwner, errText } from './util.ts';
import { learnSent } from './sent.ts';
import { saveSentCopies } from './sentcopy.ts';

const SAFE_TYPES = /^(image\/(jpeg|png|gif|webp|heic|heif)|application\/pdf|text\/plain)$/;
const IMAGE = /^image\/(jpeg|png|gif|webp)$/;      // only these are ever shown inline. Never SVG or HTML

export type Saved = { ticketId: string; messageId: string; skipped: string | null };
export const NO_ADDRESS = 'no-address:';         // stands in for a sender whose address could not be read. Never written to.

/** The time an email counts from. Never in the future and never nonsense, whatever the sender's clock says. */
const saneDate = (x: Date, now: Date) => (Number.isNaN(x?.getTime?.()) || x.getTime() > now.getTime() || x.getTime() < Date.UTC(2005, 0, 1) ? now : x);

/** Saves one email (thread, message, attachments) and queues its job. Returns null if it was already saved. */
export async function saveEmail(d: Deps, store: Any, connectionId: string | null, raw: InEmail, source: 'mail' | 'paste' = 'mail', ownEmails: string[] = []): Promise<Saved | null> {
  const own = [...new Set([store.support_email, ...ownEmails].filter(Boolean).map((x: string) => x.toLowerCase()))];
  // broken characters are removed here, once, so no email can ever block the ones behind it
  const e: InEmail = { ...raw, subject: storable(raw.subject), fromEmail: storable(raw.fromEmail), fromName: storable(raw.fromName), replyTo: raw.replyTo ? storable(raw.replyTo) : null, text: storable(raw.text), original: storable(raw.original),
    messageId: raw.messageId ? storable(raw.messageId) : null, inReplyTo: raw.inReplyTo ? storable(raw.inReplyTo) : null, references: raw.references.map(storable), date: saneDate(raw.date, new Date()) };
  let again: string | null = null;
  const saved = await d.db.tx(async (db) => {
    // never save the same email twice (same inbox id, or the very same email seen through another inbox)
    const [dup] = await db.q<Any>('select id from messages where store_id = $1 and provider_message_id = $2', [store.id, e.providerId]);
    if (dup) { again = dup.id; return null; }
    if (e.messageId) {
      // some contact forms put the same Message-ID on every email, so the sender and the text have to match too
      const same = await db.q<Any>(`select id, direction, from_email, body from messages where store_id = $1 and message_id_header = $2`, [store.id, e.messageId]);
      const hit = same.find((m) => m.direction === 'out' || (m.from_email === e.fromEmail.toLowerCase() && m.body === (e.text || '(no text)')));
      if (hit) { again = hit.id; return null; }
    }

    const skip = source === 'paste' ? null : skipReason(e, own);
    const known = customerAddress(e, own);
    const custEmail = known || NO_ADDRESS + e.providerId.slice(-80);
    const fromIsCustomer = custEmail === e.fromEmail.toLowerCase();
    const [cust] = await db.q(`insert into customers (store_id, email, name) values ($1, $2, nullif($3, ''))
      on conflict (store_id, email) do update set name = coalesce(customers.name, excluded.name) returning *`, [store.id, custEmail, !known ? cleanLine(e.fromName, 120) || 'Unknown sender' : fromIsCustomer ? cleanLine(e.fromName, 120) : '']);

    // which thread? 1) a message this one replies to  2) the inbox's own thread id  3) a new thread
    // Always the SAME customer. Somebody else who was forwarded or copied on an email gets a thread of their own,
    // so they never see, or get an answer based on, another customer's emails and order.
    let ticket: Any = null, threadTaken = false;
    if (!skip && known) {
      const refs = [...new Set([e.inReplyTo, ...e.references].filter(Boolean))] as string[];
      if (refs.length) {
        [ticket] = await db.q(`select t.* from messages m join tickets t on t.id = m.ticket_id
          where m.store_id = $1 and t.customer_id = $3 and m.message_id_header in (select jsonb_array_elements_text($2::text::jsonb)) and t.status <> 'skipped' order by m.created_at desc limit 1`, [store.id, JSON.stringify(refs), cust.id]);
      }
      if (!ticket && e.providerThreadId) {
        const [byThread] = await db.q('select * from tickets where store_id = $1 and provider_thread_id = $2', [store.id, e.providerThreadId]);
        if (byThread?.customer_id === cust.id) ticket = byThread; else threadTaken = !!byThread;
      }
    }
    const subject = cleanLine(e.subject, 300) || '(no subject)';
    const lost = !skip && !known ? "The sender's address could not be read. Open this email in the inbox itself and answer it there." : null;
    let at = e.date.toISOString();
    if (!ticket) {
      [ticket] = await db.q(`insert into tickets (store_id, customer_id, connection_id, source, provider_thread_id, subject, status, skip_reason, escalate_reason, reply_to_email, created_at, last_inbound_at)
        values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $11) returning *`,
        [store.id, cust.id, connectionId, source, skip || threadTaken || lost ? null : e.providerThreadId, subject, skip ? 'skipped' : lost ? 'escalated' : 'open', skip?.why ?? null, lost, known || null, at]);
    } else {
      // the newest email is always last in its thread, whatever the clocks say: it is the one that gets answered
      const [n] = await db.q<Any>(`select greatest($2::timestamptz, max(created_at) + interval '1 millisecond') as at from messages where ticket_id = $1`, [ticket.id, at]);
      at = new Date(n.at).toISOString();
      // A new reply re-opens the thread. It does NOT reset actions: those are tracked per order, not per email (bug 16).
      await db.q(`update tickets set status = 'open', resolution = null, resolved_at = null, last_inbound_at = $2, reply_to_email = $3 where id = $1`, [ticket.id, at, custEmail]);
    }
    const [msg] = await db.q(`insert into messages (store_id, ticket_id, direction, sent_by, from_email, from_name, reply_to, subject, body, body_original, provider_message_id, message_id_header, in_reply_to, auto_kind, created_at)
      values ($1, $2, 'in', 'customer', $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13) returning id`,
      [store.id, ticket.id, e.fromEmail.toLowerCase(), cleanLine(e.fromName, 120), e.replyTo, subject, e.text || '(no text)', e.original, e.providerId, e.messageId, e.inReplyTo, skip?.kind ?? null, at]);

    const name = cust.name || custEmail;
    if (skip) {
      await db.q(`insert into events (store_id, ticket_id, type, title, sub) values ($1, $2, 'skipped', $3, $4)`, [store.id, ticket.id, `Skipped: ${skip.why}`, `${name} · "${subject}"`.slice(0, 300)]);
    } else {
      if (!ticket.category) {
        const cats = (await db.q<{ id: string }>('select id from playbook where store_id = $1', [store.id])).map((p) => p.id);
        const quick = quickCategory(`${subject}\n${e.text}`, cats);
        if (quick) await db.q('update tickets set category = $2 where id = $1 and category is null', [ticket.id, quick]);
      }
      if (lost) await db.q(`insert into events (store_id, ticket_id, type, title, sub) values ($1, $2, 'escalated', 'Needs you: an email with no readable sender', $3)`, [store.id, ticket.id, `"${subject}"`.slice(0, 300)]);
      else {
        await db.q(`insert into jobs (store_id, kind, ticket_id, message_id) values ($1, 'draft', $2, $3) on conflict (kind, message_id) do nothing`, [store.id, ticket.id, msg.id]);
        await db.q(`insert into events (store_id, ticket_id, type, title, sub) values ($1, $2, 'received', $3, $4)`, [store.id, ticket.id, `Email received from ${name}`.slice(0, 200), `"${subject}"`.slice(0, 300)]);
      }
    }
    return { ticketId: ticket.id as string, messageId: msg.id as string, skipped: skip?.why ?? null };
  });
  // Attachments are saved after the email itself, so a storage hiccup can never lose the email.
  // If the app stopped in between, the second look at the same email finishes the job.
  if (saved) await saveAttachments(d, store.id, saved.messageId, e);
  else if (again && e.attachments.length && !(await d.db.q('select 1 from attachments where message_id = $1 limit 1', [again])).length) await saveAttachments(d, store.id, again, e);
  return saved;
}

async function saveAttachments(d: Deps, storeId: string, messageId: string, e: InEmail) {
  for (const a of e.attachments.slice(0, 10)) {
    const type = a.contentType.split(';')[0].trim();
    let path: string | null = null;
    if (a.content && SAFE_TYPES.test(type)) {
      path = `${storeId}/${messageId}/${crypto.randomUUID()}-${a.filename.replace(/[^\w.\-]+/g, '_').slice(-60)}`;
      try { await d.files.put(path, a.content, type); } catch { path = null; }
    }
    await d.db.q('insert into attachments (store_id, message_id, filename, content_type, size_bytes, is_image, storage_path) values ($1, $2, $3, $4, $5, $6, $7)',
      [storeId, messageId, storable(a.filename), type, a.size, IMAGE.test(type) && !!path, path]);
  }
}

/** One email that cannot be saved whole must not hold up the rest. A short note takes its place, so the owner knows to look. */
async function saveOrNote(d: Deps, store: Any, connId: string, e: InEmail, own: string[]): Promise<Saved | null> {
  for (let i = 0; i < 2; i++) try { return await saveEmail(d, store, connId, e, 'mail', own); } catch { /* a hiccup: once more. Then the note below */ }
  {
    return await saveEmail(d, store, connId, { providerId: e.providerId, providerThreadId: null, messageId: null, inReplyTo: null, references: [], subject: String(e.subject ?? '').slice(0, 300), fromEmail: String(e.fromEmail ?? ''), fromName: '', replyTo: null, toEmails: [],
      date: new Date(), text: 'This email could not be read by the app. Open it in the inbox itself.', original: '', headers: {}, attachments: [] }, 'mail', own);      // if even this fails, the database is down: stop, and try the same page again next time
  }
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
  // "still mine": the owner may disconnect this inbox, or pick another start date, while it is being read. Then nothing here may overwrite that.
  const mine = `id = $1 and status <> 'disconnected' and date_trunc('milliseconds', start_at) = date_trunc('milliseconds', $2::timestamptz)`, me = [connId, new Date(conn.start_at).toISOString()];
  let plug: Any = null;
  // Microsoft hands out a new long-lasting sign-in at every refresh. It is saved even when the reading itself failed.
  const keepSignIn = async () => { const fresh = plug?.newSecret?.(); if (fresh) await d.db.q(`update mail_connections set secret_enc = $2 where id = $1 and status <> 'disconnected'`, [connId, await seal(master(d), fresh)]); };
  try {
    const secret = await open(master(d), conn.secret_enc);
    plug = await d.mail(conn, secret);
    const ownEmails = (await d.db.q<{ email: string }>('select email from mail_connections where store_id = $1', [store.id])).map((c) => c.email);
    let cursor = conn.cursor;
    if (!cursor) {
      // no position yet: start where start_at says. That is the moment it was connected, or the older date the owner picked.
      const from = new Date(conn.start_at);
      cursor = await plug.startCursor(from.getTime() < d.now().getTime() - 60_000 ? from : null);
      await d.db.q(`update mail_connections set cursor = $3::text::jsonb where ${mine}`, [...me, JSON.stringify(cursor)]);
    }
    for (let page = 0; page < 200; page++) {
      const r = await plug.fetchNew(cursor, 50);
      for (const e of r.emails) {
        out.fetched++;
        // two inboxes can number their emails the same way, so the number is kept together with the inbox
        const s = await saveOrNote(d, store, conn.id, { ...e, providerId: `${conn.id}:${e.providerId}` }, ownEmails);
        if (s) { out.saved++; if (s.skipped) out.skipped++; }
      }
      // the position is saved only after every email on the page is safely stored
      cursor = r.cursor;
      const still = await d.db.q(`update mail_connections set cursor = $3::text::jsonb, poll_locked_until = now() + interval '3 minutes' where ${mine} returning id`, [...me, JSON.stringify(cursor)]);
      if (!still.length) break;
      if (!r.more || d.now().getTime() - started > budgetMs) break;
    }
    // after the inbox, so the email being answered is already here. A problem with the Sent folder never stops new mail.
    await learnSent(d, store, conn.id, plug, [...new Set([store.support_email, ...ownEmails].filter(Boolean).map((x: string) => x.toLowerCase()))])
      .catch((e) => console.error('sent folder:', errText(e)));
    await saveSentCopies(d, store, conn, plug).catch((e) => console.error('sent copy:', errText(e)));
    await keepSignIn();
    await d.db.q(`update mail_connections set status = case when status = 'disconnected' then status else 'active' end, last_ok_at = now(), last_error = null, poll_locked_until = null where id = $1`, [connId]);
    return out;
  } catch (err) {
    const msg = errText(err);
    await keepSignIn().catch(() => {});
    // Mail servers drop a line now and then, and the next check a minute later works. Only worry the owner when it has not worked for 10 minutes, or the login is refused.
    const blip = !!conn.last_ok_at && Date.now() - new Date(conn.last_ok_at).getTime() < 10 * 60_000 && /could not reach the server|unexpected close|connection (not available|closed)/i.test(msg);
    if (blip) { await d.db.q('update mail_connections set last_error = $2, poll_locked_until = null where id = $1', [connId, msg]); return { ...out, error: msg }; }
    await d.db.q(`update mail_connections set status = case when status = 'disconnected' then status else 'error' end, last_error = $2, poll_locked_until = null where id = $1`, [connId, msg]);
    if (conn.status !== 'error') { await event(d, store.id, null, 'error', `Could not read ${conn.email}`, msg); await alertOwner(d, store, `The inbox ${conn.email} stopped connecting. Open Health.`); }
    return { ...out, error: msg };
  }
}
