// Atomic Mail speaks JMAP (RFC 8620/8621). Standard calls only.
const SESSION_URL = Deno.env.get('ATOMIC_JMAP_SESSION_URL') ?? '';
const KEY = Deno.env.get('ATOMIC_MAIL_API_KEY') ?? '';
const USING = ['urn:ietf:params:jmap:core', 'urn:ietf:params:jmap:mail', 'urn:ietf:params:jmap:submission'];

type Session = { apiUrl: string; accountId: string };
let session: Session | null = null;

export async function getSession(): Promise<Session> {
  if (session) return session;
  if (!SESSION_URL || !KEY) throw new Error('Set ATOMIC_JMAP_SESSION_URL and ATOMIC_MAIL_API_KEY secrets');
  const r = await fetch(SESSION_URL, { headers: { Authorization: `Bearer ${KEY}` } });
  if (!r.ok) throw new Error(`JMAP session ${r.status}: ${await r.text()}`);
  const s = await r.json();
  session = { apiUrl: s.apiUrl, accountId: s.primaryAccounts['urn:ietf:params:jmap:mail'] };
  return session;
}

// deno-lint-ignore no-explicit-any
export async function call(methodCalls: any[]): Promise<any[]> {
  const { apiUrl } = await getSession();
  const r = await fetch(apiUrl, { method: 'POST', headers: { Authorization: `Bearer ${KEY}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ using: USING, methodCalls }) });
  if (!r.ok) throw new Error(`JMAP ${r.status}: ${await r.text()}`);
  const res = (await r.json()).methodResponses;
  for (const [name, body] of res) if (name === 'error') throw new Error('JMAP error: ' + JSON.stringify(body));
  return res;
}

export type InEmail = { id: string; threadId: string; messageId: string | null; references: string[] | null; subject: string; fromEmail: string; fromName: string; receivedAt: string; text: string };

export async function fetchNewEmails(sinceISO: string): Promise<InEmail[]> {
  const { accountId } = await getSession();
  const mb = await call([['Mailbox/query', { accountId, filter: { role: 'inbox' } }, 'mb']]);
  const inboxId = mb[0][1].ids[0];
  const res = await call([
    ['Email/query', { accountId, filter: { inMailbox: inboxId, after: sinceISO }, sort: [{ property: 'receivedAt', isAscending: true }], limit: 100 }, 'q'],
    ['Email/get', { accountId, '#ids': { resultOf: 'q', name: 'Email/query', path: '/ids' }, properties: ['id', 'threadId', 'messageId', 'references', 'subject', 'from', 'receivedAt', 'textBody', 'bodyValues'], fetchTextBodyValues: true }, 'g'],
  ]);
  // deno-lint-ignore no-explicit-any
  return res[1][1].list.map((e: any) => ({
    id: e.id, threadId: e.threadId, messageId: e.messageId?.[0] ?? null, references: e.references ?? null,
    subject: e.subject ?? '', fromEmail: (e.from?.[0]?.email ?? '').toLowerCase(), fromName: e.from?.[0]?.name ?? '', receivedAt: e.receivedAt,
    // deno-lint-ignore no-explicit-any
    text: stripQuoted((e.textBody ?? []).map((p: any) => e.bodyValues?.[p.partId]?.value ?? '').join('\n')),
  }));
}

// Remove "On ... wrote:" quoted history so the thread stays clean
export function stripQuoted(t: string) {
  const cut = t.search(/\n(On .+wrote:|-{2,} ?Original Message|From: .+\nSent: )/i);
  return (cut > 0 ? t.slice(0, cut) : t).split('\n').filter(l => !l.startsWith('>')).join('\n').trim();
}

export async function sendEmail(o: { to: string; toName?: string; subject: string; text: string; inReplyTo?: string | null; references?: string[] | null; fromEmail: string }) {
  const { accountId } = await getSession();
  const pre = await call([['Identity/get', { accountId }, 'i'], ['Mailbox/query', { accountId, filter: { role: 'sent' } }, 's']]);
  // deno-lint-ignore no-explicit-any
  const ids = pre[0][1].list as any[];
  const identity = ids.find(x => x.email?.toLowerCase() === o.fromEmail.toLowerCase()) ?? ids[0];
  const sentId = pre[1][1].ids[0];
  const res = await call([
    ['Email/set', { accountId, create: { d: {
      from: [{ email: identity.email, name: 'Presela Support' }], to: [{ email: o.to, name: o.toName ?? '' }],
      subject: o.subject.startsWith('Re:') ? o.subject : 'Re: ' + o.subject,
      inReplyTo: o.inReplyTo ? [o.inReplyTo] : null, references: o.references ?? (o.inReplyTo ? [o.inReplyTo] : null),
      keywords: { $seen: true }, ...(sentId ? { mailboxIds: { [sentId]: true } } : {}),
      bodyValues: { b: { value: o.text } }, textBody: [{ partId: 'b', type: 'text/plain' }],
    } } }, 'e'],
    ['EmailSubmission/set', { accountId, create: { s: { identityId: identity.id, emailId: '#d' } } }, 'sub'],
  ]);
  const created = res[0][1].created?.d;
  if (!created) throw new Error('Email not created: ' + JSON.stringify(res[0][1].notCreated));
  return created.id as string;
}
