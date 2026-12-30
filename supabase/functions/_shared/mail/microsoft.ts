// Outlook, Hotmail and Microsoft 365, through Microsoft sign-in (app passwords no longer work there).
// Permissions asked for: Mail.Read + Mail.Send. Not Mail.ReadWrite: Microsoft itself then refuses any delete, move or mark-as-read.
import type { MailPlug, InEmail, OutMail, FetchResult, Any } from '../types.ts';
import { parseRaw, buildMime, b64 } from './mime.ts';
import { notSent, type OAuthApp, type OAuthSecret } from './google.ts';

export const MS_SCOPES = ['offline_access', 'https://graph.microsoft.com/Mail.Read', 'https://graph.microsoft.com/Mail.Send', 'https://graph.microsoft.com/User.Read'];
const AUTH = 'https://login.microsoftonline.com/common/oauth2/v2.0';
const GRAPH = 'https://graph.microsoft.com/v1.0';

export function microsoftAuthUrl(app: OAuthApp, redirectUri: string, state: string, loginHint?: string): string {
  const q = new URLSearchParams({ client_id: app.clientId, redirect_uri: redirectUri, response_type: 'code', response_mode: 'query', scope: MS_SCOPES.join(' '), prompt: 'select_account', state, ...(loginHint ? { login_hint: loginHint } : {}) });
  return `${AUTH}/authorize?${q}`;
}
export async function microsoftExchange(f: typeof fetch, app: OAuthApp, redirectUri: string, code: string): Promise<{ refreshToken: string; accessToken: string }> {
  const r = await f(`${AUTH}/token`, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ code, client_id: app.clientId, client_secret: app.clientSecret, redirect_uri: redirectUri, grant_type: 'authorization_code', scope: MS_SCOPES.join(' ') }) });
  const j: Any = await r.json().catch(() => ({}));
  if (!r.ok || !j.access_token || !j.refresh_token) throw new Error(`Microsoft did not finish the sign-in (${String(j.error_description ?? j.error ?? r.status).slice(0, 160)}).`);
  return { refreshToken: j.refresh_token, accessToken: j.access_token };
}

export class MicrosoftMail implements MailPlug {
  private access: { token: string; exp: number } | null = null;
  private rotated: OAuthSecret | null = null;
  constructor(private app: OAuthApp, private secret: OAuthSecret, private f: typeof fetch, private now: () => Date = () => new Date()) {}

  private async token(): Promise<string> {
    if (this.access && this.access.exp > this.now().getTime() + 60_000) return this.access.token;
    const r = await this.f(`${AUTH}/token`, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ client_id: this.app.clientId, client_secret: this.app.clientSecret, refresh_token: this.secret.refreshToken, grant_type: 'refresh_token', scope: MS_SCOPES.join(' ') }) });
    const j: Any = await r.json().catch(() => ({}));
    if (!r.ok || !j.access_token) {
      if (j.error === 'invalid_grant') throw notSent('Microsoft sign-in has expired or was removed. Click Connect Outlook again.');
      throw notSent(`Microsoft sign-in refresh failed (${j.error ?? r.status}).`);
    }
    // Microsoft hands out a NEW long-lasting token on every refresh. It must be saved, or the sign-in dies.
    if (j.refresh_token && j.refresh_token !== this.secret.refreshToken) { this.secret = { refreshToken: j.refresh_token }; this.rotated = this.secret; }
    this.access = { token: j.access_token, exp: this.now().getTime() + (j.expires_in ?? 3600) * 1000 };
    return this.access.token;
  }
  newSecret() { const s = this.rotated; this.rotated = null; return s; }

  private async get(url: string): Promise<Any> {
    const r = await this.f(url.startsWith('http') ? url : GRAPH + url, { headers: { Authorization: `Bearer ${await this.token()}`, Prefer: 'IdType="ImmutableId"' } });
    const j = await r.json().catch(() => null);
    if (!r.ok) throw new Error(`Outlook ${r.status}: ${String(j?.error?.message ?? '').slice(0, 160)}`);
    return j;
  }
  private async raw(id: string): Promise<Uint8Array | null> {
    const r = await this.f(`${GRAPH}/me/messages/${encodeURIComponent(id)}/$value`, { headers: { Authorization: `Bearer ${await this.token()}`, Prefer: 'IdType="ImmutableId"' } });
    if (r.status === 404) return null;
    if (!r.ok) throw new Error(`Outlook ${r.status} while reading an email.`);
    return new Uint8Array(await r.arrayBuffer());
  }

  async profile(): Promise<{ email: string }> { const j = await this.get('/me?$select=mail,userPrincipalName'); return { email: String(j?.mail ?? j?.userPrincipalName ?? '').toLowerCase() }; }
  async test(): Promise<string> { const p = await this.profile(); return `Connected to ${p.email}. The app can read and send, and cannot delete or change emails.`; }

  async startCursor(since: Date | null): Promise<Any> { return { since: (since ?? this.now()).toISOString(), link: null, seen: [] }; }

  async fetchNew(cursor: Any, limit: number): Promise<FetchResult> {
    const since: string = cursor?.since ?? this.now().toISOString();
    const url = cursor?.link ?? `/me/mailFolders/inbox/messages?$filter=${encodeURIComponent(`receivedDateTime ge ${since}`)}&$orderby=${encodeURIComponent('receivedDateTime asc')}&$top=${limit}&$select=id,conversationId,receivedDateTime,isDraft`;
    const j = await this.get(url);
    const seen = new Set<string>(cursor?.seen ?? []);
    const emails: InEmail[] = [];
    let last: string = cursor?.pending?.last ?? since, atLast: string[] = cursor?.pending?.atLast ?? [...seen];
    for (const m of (j?.value ?? []) as Any[]) {
      if (m.receivedDateTime > last) { last = m.receivedDateTime; atLast = []; }
      if (m.receivedDateTime === last) atLast.push(m.id);
      if (m.isDraft || seen.has(m.id)) continue;
      const bytes = await this.raw(m.id);
      if (bytes) emails.push(await parseRaw(bytes, `ms:${m.id}`, m.conversationId ?? null, new Date(m.receivedDateTime)));
    }
    const nextLink: string | null = j?.['@odata.nextLink'] ?? null;
    // "since" only moves forward once a full round is done, and the ids at that exact second are remembered so they are not read twice.
    return { emails, cursor: nextLink ? { since, link: nextLink, seen: [...seen], pending: { last, atLast } } : { since: last, link: null, seen: atLast }, more: !!nextLink };
  }

  async fetchThread(ref: { providerThreadId: string | null }): Promise<InEmail[]> {
    if (!ref.providerThreadId) return [];
    const j = await this.get(`/me/messages?$filter=${encodeURIComponent(`conversationId eq '${ref.providerThreadId.replace(/'/g, "''")}'`)}&$select=id,conversationId,receivedDateTime&$top=50`);
    const out: InEmail[] = [];
    for (const m of (j?.value ?? []) as Any[]) { const b = await this.raw(m.id); if (b) out.push(await parseRaw(b, `ms:${m.id}`, m.conversationId, new Date(m.receivedDateTime))); }
    return out.sort((a, b) => a.date.getTime() - b.date.getTime());
  }

  async send(mail: OutMail): Promise<{ providerMessageId: string | null }> {
    const r = await this.f(`${GRAPH}/me/sendMail`, { method: 'POST', headers: { Authorization: `Bearer ${await this.token()}`, 'Content-Type': 'text/plain' }, body: b64(new TextEncoder().encode(buildMime(mail, this.now()))) });
    if (r.status !== 202 && !r.ok) { const j: Any = await r.json().catch(() => null); throw Object.assign(new Error(`Outlook would not send (${r.status}): ${String(j?.error?.message ?? '').slice(0, 160)}`), { notSent: r.status < 500 }); }
    return { providerMessageId: mail.messageId };
  }

  async disconnect(): Promise<void> { /* Microsoft has no "sign this app out" call. The saved sign-in is deleted on our side; remove the app at account.microsoft.com → Privacy → Apps to finish. */ }
}
