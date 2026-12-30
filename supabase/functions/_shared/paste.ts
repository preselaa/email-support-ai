// Paste mode: the owner pastes a customer's email, the app finds the order and membership and writes the reply.
// Nothing is read from or sent through any inbox, so it works today with support@presela.com on regular Atomic Mail.
import type { Deps, InEmail, Any } from './types.ts';
import { saveEmail } from './ingest.ts';
import { draftNow } from './jobs.ts';
import { cleanBody, cleanLine, normEmail } from './text.ts';
import { bad } from './util.ts';

/** `guess` = an address found somewhere in the text. It is only offered to the owner, never used by itself: a customer could have typed somebody else's address. */
export function parsePasted(raw: string, storeEmails: string[]): { email: string; guess: string; name: string; subject: string; body: string } {
  const own = storeEmails.map((x) => x.toLowerCase());
  const lines = raw.replace(/\r\n?/g, '\n').split('\n');
  let from = '', name = '', subject = '', sawHeader = false, i = 0;
  while (i < lines.length && !lines[i].trim()) i++;
  for (; i < Math.min(lines.length, 20); i++) {
    const m = lines[i].match(/^\s*(from|reply-to|subject|to|date|sent|cc)\s*:\s*(.*)$/i);
    if (!m) break;
    sawHeader = true;
    const key = m[1].toLowerCase(), val = m[2].trim();
    if (key === 'subject') subject = val;
    if ((key === 'from' || key === 'reply-to') && normEmail(val) && !own.includes(normEmail(val)) && (key === 'reply-to' || !from)) {
      from = normEmail(val); name = cleanLine(val.replace(/<[^>]*>/g, '').replace(/["']/g, ''), 120); if (name.includes('@')) name = '';
    }
  }
  const bodyRaw = (sawHeader ? lines.slice(i) : lines).join('\n');
  // mail programs often show the sender as a line of its own at the top: "Dana Lee <dana@example.com>" or just the address
  let guess = '';
  if (!from) {
    const top = lines.filter((l) => l.trim()).slice(0, 5);
    for (const l of top) { const m = l.trim().match(/^(?:([^<>@:]{0,80})<\s*([^\s<>]+@[^\s<>]+)\s*>|([^\s<>]+@[^\s<>]+))$/); const e = m ? normEmail(m[2] ?? m[3]) : ''; if (e && !own.includes(e)) { from = e; name = cleanLine((m![1] ?? '').replace(/["']/g, ''), 120); break; } }
    if (!from) guess = (raw.match(/[^\s@<>"(),:;]+@[^\s@<>"(),:;]+\.[A-Za-z]{2,}/g) ?? []).map((x) => normEmail(x)).find((x) => x && !own.includes(x)) ?? '';
  }
  return { email: from, guess, name, subject, body: cleanBody(bodyRaw, null).text };
}

export async function pasteEmail(d: Deps, storeId: string, i: { text: string; customer_email?: string; subject?: string }) {
  const [store] = await d.db.q<Any>('select * from stores where id = $1', [storeId]);
  if (!store) throw bad('Store not found.');
  const raw = String(i.text ?? '');
  if (raw.trim().length < 3) throw bad('Paste the customer\'s email first.');
  if (raw.length > 100_000) throw bad('That is too long. Paste just the one email.');
  const own = [store.support_email, ...(await d.db.q<Any>('select email from mail_connections where store_id = $1', [storeId])).map((c) => c.email)];
  const p = parsePasted(raw, own);
  const email = normEmail(i.customer_email) || p.email;
  if (!email) throw bad(p.guess ? `Who sent this? ${p.guess} is mentioned in the text, but that does not prove the email came from them. Check the sender in your inbox and put that address in the "Customer email" box.`
    : 'The customer\'s email address was not in what you pasted. Type it in the "Customer email" box: the order is found by it.', { need_email: true, guess: p.guess });
  const e: InEmail = {
    providerId: `paste:${crypto.randomUUID()}`, providerThreadId: null, messageId: null, inReplyTo: null, references: [],
    subject: cleanLine(i.subject || p.subject, 300) || '(pasted email)', fromEmail: email, fromName: p.name, replyTo: null, toEmails: [], date: d.now(),
    text: p.body || '(no text)', original: raw.slice(0, 200_000), headers: {}, attachments: [],
  };
  const saved = await saveEmail(d, store, null, e, 'paste', own);
  if (!saved) throw bad('That email could not be saved.');
  const { note } = await draftNow(d, { storeId, ticketId: saved.ticketId, messageId: saved.messageId }, { allowAuto: false });
  const [t] = await d.db.q<Any>('select id, status, category, ai_draft, draft_flags, facts, order_verified, order_number, urgent, escalate_reason from tickets where id = $1', [saved.ticketId]);
  return { ok: true, ticket_id: t.id, customer_email: email, note, ticket: t };
}
