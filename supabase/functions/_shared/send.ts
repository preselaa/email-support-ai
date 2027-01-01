// Step 8: send once, save the proof, update the thread.
//   * A reply that says "refunded" or "cancelled" is blocked unless the action log shows it really happened (bug 2).
//   * A one-time send key means the same reply can never go out twice, even with two clicks or two workers (bug 11).
import type { Deps, Any } from './types.ts';
import { open, seal } from './crypto.ts';
import { checkDraft, blocked, actionFirst } from './guard.ts';
import { ratingLine } from './quality.ts';
import { provenClaims, allowedHosts } from './draft.ts';
import { newMessageId, replySubject } from './mail/mime.ts';
import { event, bad, errText, HttpError } from './util.ts';
import { firstName, scrub } from './text.ts';
import { NO_ADDRESS } from './ingest.ts';

export type SendInput = { ticketId: string; text?: string | null; sentBy: 'ai' | 'human'; userId: string | null; teach?: boolean; markOnly?: boolean; noAction?: boolean; forMessage?: string | null; after?: string | null };      // after = send one MORE message: the id of the last message on screen      // forMessage = the customer email the person was looking at

/** The plain-code check on the exact text of a reply. Used before sending, and before a pasted-email reply is copied. */
export async function checkReply(d: Deps, t: Any, text: string) {
  const [s] = await d.db.q<Any>('select * from stores where id = $1', [t.store_id]);
  const msgs = await d.db.q<Any>('select body from messages where ticket_id = $1 order by created_at, id', [t.id]);
  const proven = await provenClaims(d, t, text);
  const [pb] = t.category ? await d.db.q<Any>('select rule, example, action_type from playbook where store_id = $1 and id = $2', [s.id, t.category]) : [];
  const flags = checkDraft({ draft: text, facts: t.facts ?? { customerEmail: t.customer_email, order: null, orderVerified: !!t.order_verified, orderMismatch: false, membership: null, pastActions: [] },
    thread: msgs.map((m) => m.body).join('\n') + '\n' + (t.subject ?? ''), rule: `${pb?.rule ?? ''}\n${pb?.example ?? ''}`, proven: proven.claims, refundCents: proven.refundCents, allowedHosts: allowedHosts(s) });
  const first = actionFirst(pb?.action_type, proven.types); if (first) flags.push(first);
  return { flags, stop: flags.filter((f) => f.level === 'block' && (f.code.startsWith('claim_') || f.code === 'action_first' || f.code === 'placeholder' || f.code === 'empty')) };
}

export const NEWER = 'A newer email from this customer came in after this draft was written. Nothing was sent. Reload to see it.';

export async function sendReply(d: Deps, i: SendInput): Promise<{ ok: true; already?: boolean; unchanged: boolean }> {
  const [t] = await d.db.q<Any>('select t.*, c.email as customer_email, c.name as customer_name from tickets t join customers c on c.id = t.customer_id where t.id = $1', [i.ticketId]);
  if (!t) throw new HttpError(404, 'Thread not found');
  const [s] = await d.db.q<Any>('select * from stores where id = $1', [t.store_id]);
  const text = String(i.text ?? t.ai_draft ?? '').replace(/\r\n?/g, '\n').trim();
  if (!text) throw bad('The reply is empty.');

  const msgs = await d.db.q<Any>('select id, direction, body, message_id_header, created_at from messages where ticket_id = $1 order by created_at, id', [t.id]);
  const inbound = msgs.filter((m) => m.direction === 'in');
  const last = inbound[inbound.length - 1];
  if (!last) throw bad('There is no customer email to reply to.');
  // One more message after we already answered. Its send key is the message it follows, so a double click still sends once.
  const more = !!i.after;
  if (more) {
    if (i.sentBy !== 'human' || t.source === 'paste') throw bad('Only a person can send another message, and only from a connected inbox.');
    const latest = msgs[msgs.length - 1];
    const [tried] = await d.db.q<Any>('select 1 from outbox where send_key = $1', [`follow:${t.id}:${i.after}`]);
    if (!tried && latest.id !== i.after) throw new HttpError(409, 'Something new is on this thread. Nothing was sent. Reload to see it.', { newer: true });
    if (!tried && latest.direction !== 'out') throw bad('This customer is waiting for a reply. Use the reply box.');
  }
  // the reply must answer the email the person (or the AI) was looking at, not one that slipped in since
  const answers = more ? i.forMessage : i.forMessage ?? (i.text == null ? t.draft_for_message : null);
  if (answers && answers !== last.id) throw new HttpError(409, NEWER, { newer: true });

  // ----- the safety check runs on the EXACT text that would be sent, whoever wrote it -----
  // (an extra message skips the "do the refund first" lock: that was decided on the first reply. Saying it was done without proof is still blocked)
  const check = await checkReply(d, t, text), skip = (!!i.noAction || more) && i.sentBy === 'human';
  const flags = check.flags.filter((f) => !(skip && f.code === 'action_first')), stop = check.stop.filter((f) => !(skip && f.code === 'action_first'));
  if (stop.length && stop.every((f) => f.code === 'action_first')) throw new HttpError(409, stop[0].text, { flags: stop, blocked: true, action_first: true });
  if (stop.length) throw new HttpError(409, stop[0].text, { flags: stop, blocked: true });
  if (i.sentBy === 'ai' && flags.length) throw new HttpError(409, 'Auto-send stopped: the draft has warnings.', { flags });

  const paste = t.source === 'paste';
  if (paste && !i.markOnly) throw bad('This thread came from Paste mode, so the app cannot send it. Copy the reply into your own inbox, send it there, then click "I sent it".');
  if (i.markOnly && !paste) throw bad('Only Paste-mode threads can be marked as sent by hand.');

  const to = t.reply_to_email || t.customer_email;
  if (!to || String(to).startsWith(NO_ADDRESS)) throw bad('There is no email address to answer: it could not be read. Open this email in the inbox itself and reply there.');
  const sendKey = more ? `follow:${t.id}:${i.after}` : `reply:${t.id}:${last.id}`;
  let conn: Any = null, fromEmail = s.support_email;
  if (!paste) {
    [conn] = await d.db.q<Any>(`select * from mail_connections where store_id = $1 and status <> 'disconnected' order by (id = $2) desc, created_at limit 1`, [s.id, t.connection_id]);
    if (!conn) throw bad('No inbox is connected for this store. Connect one on the Connect page.');
    fromEmail = conn.email;
  }
  const rating = paste || more ? '' : await ratingLine(d, s, t.id);
  const messageId = newMessageId(fromEmail, crypto.randomUUID());
  const subject = replySubject(t.subject ?? '');

  // ----- claim the one-time key -----
  let [ob] = await d.db.q<Any>(`insert into outbox (store_id, ticket_id, send_key, to_email, subject, body, message_id_header, status, sent_by, created_by)
    values ($1, $2, $3, $4, $5, $6, $7, 'sending', $8, $9) on conflict (send_key) do nothing returning *`, [s.id, t.id, sendKey, to, subject, text, messageId, i.sentBy, i.userId]);
  if (!ob) {
    const [old] = await d.db.q<Any>('select * from outbox where send_key = $1', [sendKey]);
    if (old.status === 'sent') {
      if (old.body.trim() !== text) throw new HttpError(409, 'You already answered this email, so this new text was NOT sent. Wait for the customer to write back, or write to them from your own inbox.', { already: true });
      return { ok: true, already: true, unchanged: old.body === t.draft_original };
    }
    if (old.status === 'unknown') throw new HttpError(409, 'An earlier try to send this reply may or may not have gone out. Check the Sent folder of the inbox, then pick "It was sent" or "Send again" under Needs You.', { outbox_id: old.id, unsure: true });
    if (old.status === 'sending') throw new HttpError(409, 'This reply is being sent right now. Give it a moment.', { in_flight: true });
    // failed before: take it over, exactly once
    [ob] = await d.db.q<Any>(`update outbox set status = 'sending', body = $2, message_id_header = $3, error = null, created_at = now(), sent_by = $4, created_by = $5 where id = $1 and status = 'failed' returning *`, [old.id, text, messageId, i.sentBy, i.userId]);
    if (!ob) throw new HttpError(409, 'This reply is being sent right now. Give it a moment.', { in_flight: true });
  }

  let providerMessageId: string | null = null, plug: Any = null;
  const keepSignIn = async () => { const fresh = plug?.newSecret?.(); if (fresh) await d.db.q(`update mail_connections set secret_enc = $2 where id = $1 and status <> 'disconnected'`, [conn.id, await seal(d.env('KEYS_ENCRYPTION_KEY') ?? '', fresh)]); };
  if (!paste) {
    try {
      const secret = await open(d.env('KEYS_ENCRYPTION_KEY') ?? '', conn.secret_enc);
      plug = await d.mail(conn, secret);
      const refs = msgs.map((m) => m.message_id_header).filter(Boolean).slice(-15);
      const r = await plug.send({ from: { email: fromEmail, name: `${s.name} Support` }, to: { email: to, name: t.customer_name ?? undefined }, subject, text: text + rating, messageId,
        inReplyTo: last.message_id_header ?? null, references: refs, providerThreadId: conn.provider === 'google' && conn.id === t.connection_id ? t.provider_thread_id : null });
      providerMessageId = r.providerMessageId;
    } catch (e) {
      const msg = errText(e);
      // Only a clear "no" counts as not sent. Anything else (a dropped line, a server error half-way) may have gone out: never retry that by itself.
      const unsure = !(e as Any)?.notSent && !/\bSMTP [45]\d\d\b|\bGmail 4\d\d\b|would not send \(4\d\d\)|did not accept the login|could not be unlocked|KEYS_ENCRYPTION_KEY|is not set up yet/i.test(msg);
      await d.db.q('update outbox set status = $2, error = $3 where id = $1', [ob.id, unsure ? 'unknown' : 'failed', msg]);
      await event(d, s.id, t.id, 'error', unsure ? 'Not sure if a reply went out' : 'A reply could not be sent', msg);
      await keepSignIn().catch(() => {});
      throw new HttpError(502, unsure ? `The connection dropped while sending, so it is not known whether the reply went out. Check the Sent folder. (${msg})` : `The reply was not sent: ${msg}`, { unsure });
    }
  }

  await keepSignIn().catch(() => {});       // a hiccup here must not hide that the reply went out

  // ----- save the proof -----
  const unchanged = !!t.draft_original && text === String(t.draft_original).trim();
  const hadDraft = !!t.draft_original;
  const resolution = i.sentBy === 'ai' ? 'ai_auto' : !hadDraft ? 'you_wrote' : unchanged ? 'ai_approved' : 'you_edited';
  await d.db.tx(async (db) => {
    await db.q(`update outbox set status = 'sent', sent_at = now(), provider_message_id = $2 where id = $1`, [ob.id, providerMessageId]);
    await db.q(`insert into messages (store_id, ticket_id, direction, sent_by, from_email, subject, body, provider_message_id, message_id_header, in_reply_to, unchanged)
      values ($1, $2, 'out', $3, $4, $5, $6, $7, $8, $9, $10)`, [s.id, t.id, i.sentBy, fromEmail, subject, text, providerMessageId && providerMessageId !== messageId ? providerMessageId : `out:${ob.id}`, messageId, last.message_id_header ?? null, unchanged]);
    // an email that came in while this one was going out keeps the thread open. (The lock makes a new email that is being saved right now go first or wait.)
    await db.q('select id from tickets where id = $1 for update', [t.id]);
    const who = firstName(t.customer_name ?? '', t.customer_email);
    // an extra message changes no numbers and teaches nothing: it is only added to the thread
    if (more) {
      await db.q('update tickets set updated_at = now() where id = $1', [t.id]);
      await db.q(`insert into events (store_id, ticket_id, type, title, sub) values ($1, $2, 'sent', $3, 'Another message from you')`, [s.id, t.id, `Email sent to ${who}`]);
      return;
    }
    const [newest] = await db.q<Any>(`select id from messages where ticket_id = $1 and direction = 'in' order by created_at desc, id desc limit 1`, [t.id]);
    await db.q(`update tickets set first_response_sec = coalesce(first_response_sec, greatest(0, extract(epoch from (now() - created_at))::int)) where id = $1`, [t.id]);
    if (newest.id === last.id) await db.q(`update tickets set status = 'resolved', resolution = $2, resolved_at = now(), ai_draft = $3, urgent = false where id = $1`, [t.id, resolution, text]);
    if (i.sentBy === 'human' && hadDraft && t.category) {
      await db.q('insert into draft_reviews (store_id, ticket_id, category, outcome) values ($1, $2, $3, $4)', [s.id, t.id, t.category, unchanged && !t.coached ? 'unchanged' : 'edited']);
      // step 9: an edited reply becomes an example for next time
      // and the first few approved as written too, so it also learns what was right
      const few = (await db.q<Any>('select count(*)::int as n from playbook_examples where store_id = $1 and category = $2', [s.id, t.category]))[0].n < 5;
      if ((!unchanged || t.coached || few || i.teach) && (await db.q('select 1 from playbook where store_id = $1 and id = $2', [s.id, t.category])).length)
      {
        // the style is kept, the private details are not: this is shown to the AI while it answers OTHER customers
        const known = { names: [t.customer_name, String(t.customer_email).split('@')[0]], address: t.facts?.order?.address };
        await db.q('insert into playbook_examples (store_id, category, customer_id, customer_text, reply_text) values ($1, $2, $3, $4, $5)', [s.id, t.category, t.customer_id, scrub(String(last.body), known).slice(0, 2000), scrub(text, known).slice(0, 4000)]);
      }
    }
    await db.q(`insert into events (store_id, ticket_id, type, title, sub) values ($1, $2, 'sent', $3, $4)`, [s.id, t.id, paste ? `Marked as sent to ${who}` : `Email sent to ${who}`, i.sentBy === 'ai' ? 'Sent by the AI on its own' : unchanged ? 'AI draft, approved by you' : 'Written or edited by you']);
  });
  return { ok: true, unchanged };
}

/** After an action was done: the customer's waiting drafts are checked again, so the lock opens by itself. */
export async function recheckDrafts(d: Deps, storeId: string, customerId: string) {
  for (const t of await d.db.q<Any>(`select t.*, c.email as customer_email from tickets t join customers c on c.id = t.customer_id where t.store_id = $1 and t.customer_id = $2 and t.status in ('pending','escalated') and t.ai_draft is not null`, [storeId, customerId]))
    await d.db.q('update tickets set draft_flags = $2::text::jsonb where id = $1', [t.id, JSON.stringify((await checkReply(d, t, t.ai_draft)).flags)]);
}

/** Skip: no reply goes out. Counted as skipped, never as "resolved by AI" (bug 18). */
export async function skipTicket(d: Deps, ticketId: string, forMessage?: string | null) {
  const t = await d.db.tx(async (db) => {
    await db.q('select id from tickets where id = $1 for update', [ticketId]);
    const [last] = await db.q<Any>(`select id from messages where ticket_id = $1 and direction = 'in' order by created_at desc, id desc limit 1`, [ticketId]);
    if (forMessage && last && last.id !== forMessage) throw new HttpError(409, 'A newer email from this customer came in. Nothing was skipped. Reload to see it.', { newer: true });
    const [t] = await db.q<Any>(`update tickets set status = 'resolved', resolution = 'skipped', resolved_at = now(), urgent = false where id = $1 and status <> 'skipped' returning *`, [ticketId]);
    if (!t) throw new HttpError(404, 'Thread not found');
    if (t.draft_original && t.category) await db.q(`insert into draft_reviews (store_id, ticket_id, category, outcome) values ($1, $2, $3, 'skipped')`, [t.store_id, t.id, t.category]);
    await db.q(`update jobs set status = 'done', updated_at = now() where ticket_id = $1 and status in ('queued','waiting','stuck')`, [t.id]);
    return t;
  });
  await event(d, t.store_id, t.id, 'draft', 'Skipped by you', 'No reply was sent');
}

/** "Approve all": REALLY sends every clean draft, one by one, and reports each one that failed (bug 4). */
export async function approveAll(d: Deps, storeId: string, userId: string | null, limit = 50, budgetMs = 60_000) {
  const until = Date.now() + budgetMs;
  const list = await d.db.q<Any>(`select t.id, t.subject, t.draft_flags, c.name, c.email from tickets t join customers c on c.id = t.customer_id
    where t.store_id = $1 and t.status = 'pending' and t.ai_draft is not null and t.source = 'mail' order by jsonb_array_length(t.draft_flags) > 0, t.created_at`, [storeId]);
  const sent: string[] = [], failed: { id: string; who: string; why: string }[] = [], held: { id: string; who: string; why: string }[] = [];
  let left = 0;
  for (const t of list) {
    const who = t.name || t.email;
    if ((t.draft_flags ?? []).length) { held.push({ id: t.id, who, why: t.draft_flags[0].text }); continue; }
    if (sent.length + failed.length >= limit || Date.now() > until) { left++; continue; }       // a full page at a time, so the browser never gives up waiting. The rest is reported
    try { await sendReply(d, { ticketId: t.id, sentBy: 'human', userId }); sent.push(t.id); }
    catch (e) { failed.push({ id: t.id, who, why: errText(e) }); }
  }
  return { sent: sent.length, failed, held, left, total: list.length };
}
