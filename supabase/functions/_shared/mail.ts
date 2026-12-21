// Atomic Mail through its hosted MCP server (https://docs.atomicmail.ai/mcp-remote).
// Auth is the inbox API key as a bearer token. Mail itself is standard JMAP, sent through the `jmap_request` tool.
// NOTE: the docs don't spell out jmap_request's argument name or the reply shape, so this is defensive.
// If the "Test connection" button shows an error, the message tells you exactly what Atomic Mail returned.
const MCP_URL = Deno.env.get('ATOMIC_MCP_URL') ?? 'https://mcp.atomicmail.ai/mcp';
const USING = ['urn:ietf:params:jmap:core', 'urn:ietf:params:jmap:mail', 'urn:ietf:params:jmap:submission'];

// deno-lint-ignore no-explicit-any
type Any = any;
function tryJson(t: string): Any { try { return JSON.parse(t); } catch { return null; } }

// A reply is either plain JSON or a server-sent-events stream; return every JSON-RPC message in it.
export function parseMessages(text: string): Any[] {
  const t = text.trim();
  if (!t) return [];
  if (t.startsWith('{') || t.startsWith('[')) { const j = tryJson(t); return j ? (Array.isArray(j) ? j : [j]) : []; }
  const out: Any[] = [];
  for (const line of t.split('\n')) if (line.startsWith('data:')) { const j = tryJson(line.slice(5).trim()); if (j) out.push(j); }
  return out;
}

export type InEmail = { id: string; threadId: string; messageId: string | null; references: string[] | null; subject: string; fromEmail: string; fromName: string; receivedAt: string; text: string };

export class AtomicMail {
  private sid: string | null = null;
  private n = 0;
  private ready = false;
  private account: string | null = null;

  constructor(private key: string) {
    if (!key) throw new Error('Atomic Mail is not connected for this store (no API key).');
  }

  private async post(body: unknown, expectId?: number): Promise<Any> {
    const r = await fetch(MCP_URL, {
      method: 'POST',
      headers: { Authorization: `Bearer ${this.key}`, 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', ...(this.sid ? { 'Mcp-Session-Id': this.sid } : {}) },
      body: JSON.stringify(body),
    });
    const sid = r.headers.get('Mcp-Session-Id'); if (sid) this.sid = sid;
    const text = await r.text();
    if (r.status === 401 || r.status === 403) throw new Error(`Atomic Mail rejected the API key (${r.status}). Copy it again from the inbox's Connect dialog. ${text.slice(0, 160)}`);
    if (!r.ok) throw new Error(`Atomic Mail ${r.status}: ${text.slice(0, 300)}`);
    if (expectId === undefined) return null;
    const msg = parseMessages(text).find(m => m.id === expectId);
    if (!msg) throw new Error('Atomic Mail sent an empty reply: ' + text.slice(0, 200));
    if (msg.error) throw new Error('Atomic Mail: ' + (msg.error.message ?? JSON.stringify(msg.error)));
    return msg.result;
  }

  private async init() {
    if (this.ready) return;
    const id = ++this.n;
    await this.post({ jsonrpc: '2.0', id, method: 'initialize', params: { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'support-ai', version: '1.0' } } }, id);
    await this.post({ jsonrpc: '2.0', method: 'notifications/initialized' });
    this.ready = true;
  }

  async tool(name: string, args: Record<string, unknown> = {}): Promise<{ text: string; data: Any }> {
    await this.init();
    const id = ++this.n;
    const res = await this.post({ jsonrpc: '2.0', id, method: 'tools/call', params: { name, arguments: args } }, id);
    const text = (res.content ?? []).map((c: Any) => c.text ?? '').join('\n');
    if (res.isError) throw new Error(`Atomic Mail tool "${name}" failed: ${text.slice(0, 300)}`);
    return { text, data: res.structuredContent ?? tryJson(text) };
  }

  async accountId(): Promise<string> {
    if (this.account) return this.account;
    const r = await this.tool('list_agents');
    const m = JSON.stringify(r.data ?? r.text).match(/accountId\\?"\s*:\s*\\?"([^"\\]+)/);
    if (!m) throw new Error('Could not find the inbox accountId in: ' + r.text.slice(0, 300));
    return (this.account = m[1]);
  }

  async jmap(methodCalls: Any[]): Promise<Any[]> {
    let r;
    try { r = await this.tool('jmap_request', { ops: methodCalls }); }
    catch (e) { if (!/ops|argument|invalid|required|unknown/i.test(String(e))) throw e; r = await this.tool('jmap_request', { methodCalls }); }
    const resp = r.data?.methodResponses ?? (Array.isArray(r.data) ? r.data : null);
    if (!resp) throw new Error('Unexpected reply to jmap_request: ' + r.text.slice(0, 300));
    for (const [name, body] of resp) if (name === 'error') throw new Error('JMAP error: ' + JSON.stringify(body));
    return resp;
  }

  async ping(): Promise<string> {
    const accountId = await this.accountId();
    const res = await this.jmap([['Mailbox/query', { accountId, filter: { role: 'inbox' } }, 'm']]);
    if (!res[0][1].ids?.length) throw new Error('Connected, but the inbox folder was not found.');
    return 'Connected. Inbox found.';
  }

  async fetchNew(sinceISO: string): Promise<InEmail[]> {
    const accountId = await this.accountId();
    const mb = await this.jmap([['Mailbox/query', { accountId, filter: { role: 'inbox' } }, 'mb']]);
    const inboxId = mb[0][1].ids[0];
    const res = await this.jmap([
      ['Email/query', { accountId, filter: { inMailbox: inboxId, after: sinceISO }, sort: [{ property: 'receivedAt', isAscending: true }], limit: 100 }, 'q'],
      ['Email/get', { accountId, '#ids': { resultOf: 'q', name: 'Email/query', path: '/ids' }, properties: ['id', 'threadId', 'messageId', 'references', 'subject', 'from', 'receivedAt', 'textBody', 'bodyValues'], fetchTextBodyValues: true }, 'g'],
    ]);
    return (res[1][1].list as Any[]).map((e) => ({
      id: e.id, threadId: e.threadId, messageId: e.messageId?.[0] ?? null, references: e.references ?? null,
      subject: e.subject ?? '', fromEmail: (e.from?.[0]?.email ?? '').toLowerCase(), fromName: e.from?.[0]?.name ?? '', receivedAt: e.receivedAt,
      text: stripQuoted((e.textBody ?? []).map((p: Any) => e.bodyValues?.[p.partId]?.value ?? '').join('\n')),
    }));
  }

  async send(o: { to: string; toName?: string; subject: string; text: string; inReplyTo?: string | null; references?: string[] | null; fromEmail: string; fromName: string }): Promise<string> {
    const accountId = await this.accountId();
    const pre = await this.jmap([['Identity/get', { accountId }, 'i'], ['Mailbox/query', { accountId, filter: { role: 'sent' } }, 's']]);
    const ids = pre[0][1].list as Any[];
    // Use the inbox's own identity (hardcoding a From address gets rejected on custom domains).
    const identity = ids.find(x => x.email?.toLowerCase() === o.fromEmail.toLowerCase()) ?? ids[0];
    const sentId = pre[1][1].ids?.[0];
    const res = await this.jmap([
      ['Email/set', { accountId, create: { d: {
        from: [{ email: identity.email, name: o.fromName }], to: [{ email: o.to, name: o.toName ?? '' }],
        subject: /^re:/i.test(o.subject) ? o.subject : 'Re: ' + o.subject,
        inReplyTo: o.inReplyTo ? [o.inReplyTo] : null, references: o.references ?? (o.inReplyTo ? [o.inReplyTo] : null),
        keywords: { $seen: true }, ...(sentId ? { mailboxIds: { [sentId]: true } } : {}),
        bodyValues: { b: { value: o.text } }, textBody: [{ partId: 'b', type: 'text/plain' }],
      } } }, 'e'],
      ['EmailSubmission/set', { accountId, onSuccessUpdateEmail: { '#s': { 'keywords/$sent': true } }, create: { s: { identityId: identity.id, emailId: '#d' } } }, 'sub'],
    ]);
    const created = res[0][1].created?.d;
    if (!created) throw new Error('Email not created: ' + JSON.stringify(res[0][1].notCreated));
    const sub = res[1][1];
    if (sub.notCreated?.s) throw new Error('Email not sent: ' + JSON.stringify(sub.notCreated.s));
    return created.id as string;
  }
}

// Remove "On ... wrote:" quoted history so the thread stays clean
export function stripQuoted(t: string) {
  const cut = t.search(/\n(On .+wrote:|-{2,} ?Original Message|From: .+\nSent: )/i);
  return (cut > 0 ? t.slice(0, cut) : t).split('\n').filter(l => !l.startsWith('>')).join('\n').trim();
}
