// Reading a raw email (any provider) into one clean shape, and writing a plain-text reply.
import PostalMime from 'postal-mime';
import type { InEmail, OutMail, Attachment, Any } from '../types.ts';
import { cleanBody, cleanLine, normEmail } from '../text.ts';

const MAX_ATTACHMENT = 10 * 1024 * 1024;
const idList = (s: string | null | undefined) => (String(s ?? '').match(/<[^<>\s]+>/g) ?? []);

/** `received` = when the mail company got it. That one is trusted; the Date the sender wrote can be anything. */
export async function parseRaw(raw: Uint8Array | string, providerId: string, providerThreadId: string | null = null, received: Date | null = null): Promise<InEmail> {
  let m: Any;
  try { m = await PostalMime.parse(raw as Any); }
  catch {      // so broken that it cannot be taken apart: keep it as plain text, so it is still seen
    const all = typeof raw === 'string' ? raw : new TextDecoder().decode(raw);
    m = { headers: [], text: all.slice(0, 20_000), subject: /^Subject:\s*(.*)$/mi.exec(all)?.[1] ?? '', from: { address: /^From:.*$/mi.exec(all)?.[0] ?? '' } };
  }
  const headers: Record<string, string> = {};
  for (const h of m.headers ?? []) { const k = String(h.key).toLowerCase(); if (!(k in headers)) headers[k] = String(h.value ?? '').slice(0, 500); }
  const body = cleanBody(m.text, m.html);
  const attachments: Attachment[] = (m.attachments ?? []).filter((a: Any) => a.disposition !== 'inline' || /^image\//i.test(a.mimeType ?? '')).map((a: Any) => {
    const bytes = a.content instanceof Uint8Array ? a.content : new Uint8Array(a.content ?? []);
    return { filename: cleanLine(a.filename || 'attachment', 120), contentType: String(a.mimeType ?? 'application/octet-stream').toLowerCase().slice(0, 100), size: bytes.byteLength, content: bytes.byteLength <= MAX_ATTACHMENT ? bytes : null };
  });
  const date = received ?? (m.date ? new Date(m.date) : new Date());
  return {
    providerId, providerThreadId,
    messageId: idList(m.messageId)[0] ?? (m.messageId ? `<${String(m.messageId).replace(/[<>\s]/g, '')}>` : null),
    inReplyTo: idList(m.inReplyTo)[0] ?? null,
    references: idList(m.references),
    subject: cleanLine(m.subject, 300),
    fromEmail: normEmail(m.from?.address), fromName: cleanLine(m.from?.name, 120),
    replyTo: normEmail(m.replyTo?.[0]?.address) || null,
    toEmails: [...(m.to ?? []), ...(m.cc ?? [])].map((x: Any) => normEmail(x.address)).filter(Boolean),
    date: Number.isNaN(date.getTime()) ? new Date() : date,
    text: body.text.slice(0, 50_000), original: body.original.slice(0, 200_000), headers, attachments,
  };
}

const te = new TextEncoder();
export const b64 = (u: Uint8Array) => { let s = ''; for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode(...u.subarray(i, i + 0x8000)); return btoa(s); };
export const b64url = (u: Uint8Array) => b64(u).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
export const unb64url = (s: string) => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));
// deno-lint-ignore no-control-regex
const word = (s: string) => (/^[\x20-\x7e]*$/.test(s) ? s : `=?UTF-8?B?${b64(te.encode(s))}?=`);
const noBreaks = (s: string) => s.replace(/[\r\n]+/g, ' ');
const addr = (a: { email: string; name?: string }) => (a.name ? `${/^[\w .'-]+$/.test(a.name) ? `"${a.name.replace(/"/g, '')}"` : word(noBreaks(a.name))} <${a.email}>` : a.email);

export const replySubject = (s: string) => (/^\s*re:/i.test(s) ? s.trim() : 'Re: ' + (s.trim() || 'your message'));
export const newMessageId = (fromEmail: string, uuid: string) => `<${uuid}@${fromEmail.split('@')[1] || 'support.local'}>`;

/** A complete plain-text email, ready for SMTP, Gmail or Microsoft. */
export function buildMime(o: OutMail, date: Date = new Date()): string {
  const refs = [...new Set([...(o.references ?? []), ...(o.inReplyTo ? [o.inReplyTo] : [])])].slice(-20);
  const body = b64(te.encode(o.text.replace(/\r\n?/g, '\n').replace(/\n/g, '\r\n'))).replace(/.{76}/g, '$&\r\n');
  return [
    `From: ${addr(o.from)}`, `To: ${addr(o.to)}`, `Subject: ${word(noBreaks(o.subject))}`, `Message-ID: ${o.messageId}`,
    ...(o.inReplyTo ? [`In-Reply-To: ${noBreaks(o.inReplyTo)}`] : []), ...(refs.length ? [`References: ${refs.map(noBreaks).join(' ')}`] : []),
    `Date: ${date.toUTCString().replace('GMT', '+0000')}`, 'MIME-Version: 1.0', 'Content-Type: text/plain; charset=UTF-8', 'Content-Transfer-Encoding: base64',
    'Auto-Submitted: no', '', body, '',
  ].join('\r\n');
}
