// Gmail and Google Workspace, through Google sign-in.
// Permissions asked for: read mail + send mail. NOT "modify": Google itself then refuses any delete, move or mark-as-read.
import type { MailPlug, InEmail, OutMail, FetchResult, Any } from '../types.ts';
import { parseRaw, buildMime, b64url, unb64url } from './mime.ts';

export const GOOGLE_SCOPES = ['https://www.googleapis.com/auth/gmail.readonly', 'https://www.googleapis.com/auth/gmail.send'];
const API = 'https://gmail.googleapis.com/gmail/v1/users/me';
export type OAuthApp = { clientId: string; clientSecret: string };
export type OAuthSecret = { refreshToken: string };

export function googleAuthUrl(app: OAuthApp, redirectUri: string, state: string, loginHint?: string): string {
  const q = new URLSearchParams({ client_id: app.clientId, redirect_uri: redirectUri, response_type: 'code', scope: GOOGLE_SCOPES.join(' '), access_type: 'offline', prompt: 'consent', include_granted_scopes: 'false', state, ...(loginHint ? { login_hint: loginHint } : {}) });
  return 'https://accounts.google.com/o/oauth2/v2/auth?' + q;
}
export async function googleExchange(f: typeof fetch, app: OAuthApp, redirectUri: string, code: string): Promise<{ refreshToken: string; accessToken: string }> {
  const r = await f('https://oauth2.googleapis.com/token', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ code, client_id: app.clientId, client_secret: app.clientSecret, redirect_uri: redirectUri, grant_type: 'authorization_code' }) });
  const j: Any = await r.json().catch(() => ({}));
  if (!r.ok || !j.access_token) throw new Error(`Google did not finish the sign-in (${j.error_description ?? j.error ?? r.status}).`);
  if (!j.refresh_token) throw new Error('Google did not give a long-lasting sign-in. Remove this app at myaccount.google.com/permissions and connect again.');
  return { refreshToken: j.refresh_token, accessToken: j.access_token };
}

/** An error from before anything was handed over: the email certainly did not go out. */
export const notSent = (msg: string) => Object.assign(new Error(msg), { notSent: true });

export class GoogleMail implements MailPlug {
  private access: { token: string; exp: number } | null = null;
  private rotated: OAuthSecret | null = null;
  constructor(private app: OAuthApp, private secret: OAuthSecret, private f: typeof fetch, private now: () => Date = () => new Date()) {}

  private async token(): Promise<string> {
    if (this.access && this.access.exp > this.now().getTime() + 60_000) return this.access.token;
    const r = await this.f('https://oauth2.googleapis.com/token', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ client_id: this.app.clientId, client_secret: this.app.clientSecret, refresh_token: this.secret.refreshToken, grant_type: 'refresh_token' }) });
    const j: Any = await r.json().catch(() => ({}));
    if (!r.ok || !j.access_token) {
      if (j.error === 'invalid_grant') throw notSent('Google sign-in has expired or was removed. Click Connect Gmail again. (If this happens every 7 days, the Google app is still in "Testing": see SETUP.md.)');
      throw notSent(`Google sign-in refresh failed (${j.error ?? r.status}).`);
    }
    if (j.refresh_token && j.refresh_token !== this.secret.refreshToken) { this.secret = { refreshToken: j.refresh_token }; this.rotated = this.secret; }
    this.access = { token: j.access_token, exp: this.now().getTime() + (j.expires_in ?? 3600) * 1000 };
    return this.access.token;
  }
  newSecret() { const s = this.rotated; this.rotated = null; return s; }

  private async api(path: string, init: RequestInit = {}): Promise<{ status: number; json: Any }> {
    const r = await this.f(path.startsWith('http') ? path : API + path, { ...init, headers: { Authorization: `Bearer ${await this.token()}`, ...(init.body ? { 'Content-Type': 'application/json' } : {}), ...(init.headers ?? {}) } });
    const j = await r.json().catch(() => null);
    if (!r.ok && r.status !== 404) throw Object.assign(new Error(`Gmail ${r.status}: ${String(j?.error?.message ?? '').slice(0, 160)}`), { notSent: r.status < 500 });
    return { status: r.status, json: j };
  }

  async profile(): Promise<{ email: string; historyId: string }> {
    const { json } = await this.api('/profile');
    return { email: String(json?.emailAddress ?? '').toLowerCase(), historyId: String(json?.historyId ?? '') };
  }
  async test(): Promise<string> { const p = await this.profile(); return `Connected to ${p.email}. The app can read and send, and cannot delete or change emails.`; }

  async startCursor(since: Date | null): Promise<Any> {
    const p = await this.profile();
    return { historyId: p.historyId, at: (since ?? this.now()).toISOString(), backfill: since ? { after: Math.floor(since.getTime() / 1000), pageToken: null } : null };
  }

  private async getRaw(id: string): Promise<InEmail | null> {
    const { status, json } = await this.api(`/messages/${id}?format=raw`);
    if (status === 404 || !json?.raw) return null;
    const labels: string[] = json.labelIds ?? [];
    if (!labels.includes('INBOX') || labels.includes('DRAFT') || labels.includes('SPAM') || labels.includes('TRASH')) return null;
    return parseRaw(unb64url(json.raw), `gmail:${json.id}`, json.threadId ?? null, json.internalDate ? new Date(Number(json.internalDate)) : this.now());
  }

  async fetchNew(cursor: Any, limit: number): Promise<FetchResult> {
    let ids: string[] = []; let next: Any; let more = false;
    if (cursor?.backfill) {
      const q = new URLSearchParams({ q: `in:inbox after:${cursor.backfill.after}`, maxResults: String(limit) });
      if (cursor.backfill.pageToken) q.set('pageToken', cursor.backfill.pageToken);
      const { json } = await this.api('/messages?' + q);
      ids = (json?.messages ?? []).map((m: Any) => m.id);
      more = !!json?.nextPageToken;
      next = { historyId: cursor.historyId, at: cursor.at, backfill: more ? { after: cursor.backfill.after, pageToken: json.nextPageToken } : null };
      if (!more) more = true;       // backfill finished: the next round reads anything that arrived meanwhile
    } else {
      const q = new URLSearchParams({ startHistoryId: String(cursor?.historyId ?? ''), historyTypes: 'messageAdded', labelId: 'INBOX', maxResults: String(limit) });
      if (cursor?.pageToken) q.set('pageToken', cursor.pageToken);
      const { status, json } = await this.api('/history?' + q);
      if (status === 404) {
        // Google forgot this position (too old). Re-read since the last good check; emails already saved are skipped by their id.
        const p = await this.profile(), from = cursor?.at ? Date.parse(cursor.at) - 3600_000 : this.now().getTime() - 2 * 86400_000;
        return { emails: [], cursor: { historyId: p.historyId, at: cursor?.at, backfill: { after: Math.floor(from / 1000), pageToken: null } }, more: true };
      }
      ids = [...new Set<string>((json?.history ?? []).flatMap((h: Any) => (h.messagesAdded ?? []).map((x: Any) => x.message?.id)).filter(Boolean))];
      more = !!json?.nextPageToken;
      next = more ? { historyId: cursor.historyId, at: cursor.at, pageToken: json.nextPageToken, backfill: null } : { historyId: String(json?.historyId ?? cursor.historyId), at: this.now().toISOString(), backfill: null };
    }
    const emails: InEmail[] = [];
    for (const id of ids) { const e = await this.getRaw(id); if (e) emails.push(e); }
    emails.sort((a, b) => a.date.getTime() - b.date.getTime());
    return { emails, cursor: next, more };
  }

  async fetchThread(ref: { providerThreadId: string | null }): Promise<InEmail[]> {
    if (!ref.providerThreadId) return [];
    const { status, json } = await this.api(`/threads/${ref.providerThreadId}?format=minimal`);
    if (status === 404) return [];
    const out: InEmail[] = [];
    for (const m of json?.messages ?? []) {
      const r = await this.api(`/messages/${m.id}?format=raw`);
      if (r.json?.raw) out.push(await parseRaw(unb64url(r.json.raw), `gmail:${m.id}`, json.id));
    }
    return out;
  }

  async send(mail: OutMail): Promise<{ providerMessageId: string | null }> {
    const body: Any = { raw: b64url(new TextEncoder().encode(buildMime(mail, this.now()))) };
    if (mail.providerThreadId) body.threadId = mail.providerThreadId;
    const { status, json } = await this.api('/messages/send', { method: 'POST', body: JSON.stringify(body) });
    if (status === 404 && body.threadId) {       // the thread is gone on Google's side: send as a normal reply instead
      delete body.threadId;
      const again = await this.api('/messages/send', { method: 'POST', body: JSON.stringify(body) });
      return { providerMessageId: again.json?.id ? `gmail:${again.json.id}` : null };
    }
    return { providerMessageId: json?.id ? `gmail:${json.id}` : null };
  }

  async disconnect(): Promise<void> {
    await this.f('https://oauth2.googleapis.com/revoke', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ token: this.secret.refreshToken }) }).catch(() => {});
  }
}
