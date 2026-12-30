// Emails that must never get a reply: auto-replies, bounces, no-reply senders, newsletters, our own mail.
// They are still saved and shown in the Skipped list.
import type { InEmail } from './types.ts';

export type SkipKind = 'own' | 'bounce' | 'auto_reply' | 'no_reply' | 'bulk' | 'empty';

const NO_REPLY = /^(no[-_.]?reply|do[-_.]?not[-_.]?reply|donotreply|noreply|mailer[-_.]?daemon|postmaster|bounce[s]?|notifications?|notify|alerts?|newsletter|news|marketing|info-noreply|auto[-_.]?confirm|automated|system)([+\-_.].*)?@/i;
const BOUNCE_FROM = /^(mailer[-_.]?daemon|postmaster|bounce[s]?)([+\-_.].*)?@/i;
// Only wording that mail servers use. "Undelivered package" is a real customer.
const BOUNCE_SUBJECT = /^(undeliverable:|undelivered mail returned|delivery status notification|mail delivery (failed|subsystem|failure)|returned mail:|failure notice$|delivery failure\b.*\b(mail|message)|message not delivered$)/i;
// "On vacation, please hold my order" is a real customer too. Real auto-replies say so in their hidden headers, which are checked first.
const AUTO_SUBJECT = /^(auto(matic)?[- ]?(reply|response)|out of (the )?office|ooo\b|autoreply)/i;

export function skipReason(e: InEmail, storeEmails: string[]): { kind: SkipKind; why: string } | null {
  const h = e.headers ?? {};
  const from = e.fromEmail.toLowerCase();
  const own = storeEmails.map((x) => x.toLowerCase());
  if (own.includes(from) && (!e.replyTo || own.includes(e.replyTo.toLowerCase()))) return { kind: 'own', why: 'Sent from this inbox itself' };

  const ctype = (h['content-type'] ?? '').toLowerCase();
  if (BOUNCE_FROM.test(from) || ctype.includes('multipart/report') || ctype.includes('delivery-status') || BOUNCE_SUBJECT.test(e.subject.trim()) || 'x-failed-recipients' in h)
    return { kind: 'bounce', why: 'Bounce (an email could not be delivered)' };

  const autoSub = (h['auto-submitted'] ?? '').toLowerCase();
  if ((autoSub && autoSub !== 'no') || 'x-autoreply' in h || 'x-autorespond' in h || /auto[-_]?repl/i.test(h['precedence'] ?? '') || AUTO_SUBJECT.test(e.subject.trim()))
    return { kind: 'auto_reply', why: 'Automatic reply (out of office or similar)' };

  // A contact form sends from a no-reply address but sets Reply-To to the real customer. That one is real.
  const replyTo = (e.replyTo ?? '').toLowerCase();
  const realReplyTo = replyTo && replyTo !== from && !NO_REPLY.test(replyTo) && !own.includes(replyTo);
  if (NO_REPLY.test(from) && !realReplyTo) return { kind: 'no_reply', why: 'Sent from a no-reply address' };

  const prec = (h['precedence'] ?? '').toLowerCase();
  if (!realReplyTo && (prec === 'bulk' || prec === 'junk' || prec === 'list' || 'list-unsubscribe' in h || 'list-id' in h))
    return { kind: 'bulk', why: 'Newsletter or bulk email' };

  if (!e.text.trim() && !e.subject.trim() && !e.attachments.length) return { kind: 'empty', why: 'Empty email' };
  return null;
}

/** Who the answer goes to: Reply-To beats From (contact forms send from their own address). */
export function customerAddress(e: InEmail, storeEmails: string[]): string {
  const own = storeEmails.map((x) => x.toLowerCase());
  const r = (e.replyTo ?? '').toLowerCase();
  return r && !own.includes(r) && !NO_REPLY.test(r) ? r : e.fromEmail.toLowerCase();
}
