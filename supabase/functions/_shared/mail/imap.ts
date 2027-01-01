// The general plug: IMAP to read, SMTP to send. Works for Yahoo, AOL, Zoho, Fastmail, GMX, Gmail with an app password, and most others.
// It never deletes, moves or marks anything as read: the inbox is opened read-only, and emails are fetched with PEEK.
import type { MailPlug, InEmail, OutMail, FetchResult, SentEmail, Any } from '../types.ts';
import { parseRaw, buildMime } from './mime.ts';

export type ImapConfig = {
  imapHost: string; imapPort: number; imapSecure?: boolean;
  smtpHost: string; smtpPort: number; smtpSecure?: boolean;
  user: string;
  allowSelfSigned?: boolean;      // tests only
};
export type ImapSecret = { password: string };

// Server names for the big providers, so nobody has to look them up. Sending uses port 465 (Supabase blocks 25 and 587).
export const PRESETS: Record<string, { label: string; imapHost: string; smtpHost: string; smtpPort?: number; help: string; note?: string }> = {
  yahoo: { label: 'Yahoo Mail', imapHost: 'imap.mail.yahoo.com', smtpHost: 'smtp.mail.yahoo.com', help: 'Yahoo → Account security → External connections → Create app password' },
  aol: { label: 'AOL Mail', imapHost: 'imap.aol.com', smtpHost: 'smtp.aol.com', help: 'AOL → Account security → External connections → Create app password' },
  gmail_app: { label: 'Gmail (app password)', imapHost: 'imap.gmail.com', smtpHost: 'smtp.gmail.com', help: 'Google Account → Security → 2-Step Verification → App passwords' },
  zoho: { label: 'Zoho Mail', imapHost: 'imap.zoho.com', smtpHost: 'smtp.zoho.com', help: 'Zoho → My Account → Security → App passwords. IMAP must be switched on in Zoho Mail settings' },
  fastmail: { label: 'Fastmail', imapHost: 'imap.fastmail.com', smtpHost: 'smtp.fastmail.com', help: 'Fastmail → Settings → Privacy & Security → App passwords' },
  gmx: { label: 'GMX', imapHost: 'imap.gmx.com', smtpHost: 'mail.gmx.com', help: 'GMX → Settings → POP3 & IMAP: allow IMAP. Use your normal password or an app password' },
  icloud: { label: 'iCloud Mail', imapHost: 'imap.mail.me.com', smtpHost: 'smtp.mail.me.com', smtpPort: 587, help: 'appleid.apple.com → Sign-In and Security → App-Specific Passwords', note: 'iCloud only sends on port 587, and Supabase blocks that port. So iCloud cannot be connected. Use Paste mode for it.' },
};

/** Server names typed by hand: only real, public mail servers on the normal mail ports. Never an address inside our own network. */
export function safeCustom(custom: Any): Partial<ImapConfig> {
  const host = (v: unknown) => {
    const h = String(v ?? '').trim().toLowerCase().replace(/\.$/, ''); if (!h) return undefined;
    if (!/^(?=.{4,253}$)([a-z0-9]([a-z0-9-]*[a-z0-9])?\.)+[a-z][a-z0-9-]*[a-z0-9]$/.test(h) || /(^|\.)(localhost|local|internal|intranet|lan|home|corp|localdomain|arpa)$/.test(h))
      throw new Error(`"${h.slice(0, 80)}" is not a mail server name. It looks like imap.example.com.`);
    return h;
  };
  return { imapHost: host(custom?.imapHost), smtpHost: host(custom?.smtpHost) };      // ports, login name and security are not up for choice: 993 and 465, always encrypted
}

export function imapConfigFor(provider: string, email: string, custom: Partial<ImapConfig> = {}): ImapConfig {
  const p = PRESETS[provider];
  const cfg: ImapConfig = {
    imapHost: custom.imapHost || p?.imapHost || '', imapPort: Number(custom.imapPort) || 993, imapSecure: custom.imapSecure ?? true,
    smtpHost: custom.smtpHost || p?.smtpHost || '', smtpPort: Number(custom.smtpPort) || p?.smtpPort || 465, smtpSecure: custom.smtpSecure,
    user: custom.user || email, allowSelfSigned: custom.allowSelfSigned,
  };
  if (!cfg.imapHost || !cfg.smtpHost) throw new Error('Enter the incoming (IMAP) and outgoing (SMTP) server names from your email company.');
  if (/(outlook|hotmail|live|office365|msn)\./i.test(cfg.imapHost + ' ' + email.split('@')[1])) throw new Error('Outlook, Hotmail and Microsoft 365 no longer accept app passwords. Use the Connect Outlook button instead.');
  return cfg;
}

const friendly = (e: Any, what: string): Error => {
  const out = plain(e, what);
  // The server said no, or was never reached: this email certainly did not go out. Anything else stays "not sure".
  if (Number(e?.responseCode) >= 400 || ['EAUTH', 'EDNS', 'EENVELOPE', 'ECONNREFUSED', 'ENOTFOUND'].includes(e?.code) || e?.notSent) (out as Any).notSent = true;
  return out;
};
const plain = (e: Any, what: string): Error => {
  const msg = String(e?.responseText ?? e?.response ?? e?.message ?? e);
  if (e?.authenticationFailed || /auth|login|credentials|password/i.test(msg)) return new Error(`${what}: the email company did not accept the login. Check the email address, and use an APP PASSWORD (not your normal password).`);
  if (/ENOTFOUND|EAI_AGAIN|getaddrinfo/i.test(msg)) return new Error(`${what}: the server name could not be found. Check the spelling.`);
  if (/ETIMEDOUT|ECONNREFUSED|timeout|ECONNRESET/i.test(msg)) return new Error(`${what}: could not reach the server (${msg.slice(0, 80)}).`);
  return new Error(`${what}: ${msg.slice(0, 200)}`);
};

/** Mail servers (and the platform this runs on) sometimes drop a connection. Reading changes nothing, so it is safe to try again. Sending is never retried here. */
export async function retryRead<T>(run: () => Promise<T>, waitMs = 700): Promise<T> {
  for (let i = 1; ; i++) {
    try { return await run(); } catch (e: Any) {
      const dropped = !e?.authenticationFailed && /ECONNRESET|EPIPE|ETIMEDOUT|socket|connection (not available|closed)|unexpected close/i.test(`${e?.code ?? ''} ${e?.message ?? ''}`);
      if (!dropped || i >= 3) throw e;
      await new Promise((r) => setTimeout(r, waitMs * i));
    }
  }
}

export class ImapSmtp implements MailPlug {
  constructor(private cfg: ImapConfig, private secret: ImapSecret) {}

  private async withInbox<T>(fn: (c: Any) => Promise<T>): Promise<T> {
    try { return await retryRead(() => this.openInbox(fn)); } catch (e) { throw friendly(e, 'Reading mail'); }
  }

  private async openInbox<T>(fn: (c: Any) => Promise<T>): Promise<T> {
    const { ImapFlow } = await import('imapflow');
    const c: Any = new ImapFlow({
      host: this.cfg.imapHost, port: this.cfg.imapPort, secure: this.cfg.imapSecure ?? true, auth: { user: this.cfg.user, pass: this.secret.password },
      logger: false, disableAutoIdle: true, socketTimeout: 45_000, greetingTimeout: 15_000, connectionTimeout: 15_000,
      ...(this.cfg.allowSelfSigned ? { tls: { rejectUnauthorized: false } } : {}),
    });
    c.on('error', () => {});
    try {
      await c.connect();
      await c.mailboxOpen('INBOX', { readOnly: true });      // read-only: nothing can be changed, even by mistake
      return await fn(c);
    } finally { await c.logout().catch(() => c.close?.()); }
  }

  private async smtp(): Promise<Any> {
    const nodemailer: Any = await import('nodemailer');
    const secure = this.cfg.smtpSecure ?? this.cfg.smtpPort === 465;
    return (nodemailer.default ?? nodemailer).createTransport({
      host: this.cfg.smtpHost, port: this.cfg.smtpPort, secure, auth: { user: this.cfg.user, pass: this.secret.password },
      connectionTimeout: 15_000, greetingTimeout: 15_000, socketTimeout: 45_000,
      ...(this.cfg.allowSelfSigned ? { tls: { rejectUnauthorized: false } } : {}),
    });
  }

  async test(): Promise<string> {
    const n = await this.withInbox(async (c) => Number(c.mailbox.exists ?? 0));
    const t = await this.smtp();
    try { await t.verify(); } catch (e) { throw friendly(e, 'Sending mail'); } finally { t.close(); }
    return `Connected. Reading and sending both work. (${n} emails in the inbox, none were touched.)`;
  }

  async startCursor(since: Date | null): Promise<Any> {
    return this.withInbox(async (c) => {
      const uidValidity = String(c.mailbox.uidValidity), next = Number(c.mailbox.uidNext ?? 1);
      if (!since) return { uidValidity, lastUid: next - 1 };
      const uids: number[] = (await c.search({ since }, { uid: true })) || [];
      return { uidValidity, lastUid: uids.length ? Math.min(...uids) - 1 : next - 1 };
    });
  }

  async fetchNew(cursor: Any, limit: number): Promise<FetchResult> {
    return this.withInbox(async (c) => {
      const uidValidity = String(c.mailbox.uidValidity);
      let last = Number(cursor?.lastUid ?? 0);
      const at = new Date().toISOString();
      let since: Date | null = null, all: number[];
      if (cursor?.uidValidity && cursor.uidValidity !== uidValidity) {
        // The mailbox was rebuilt by the provider: old positions mean nothing. Read what arrived since the last check. (Already saved emails are skipped by their Message-ID.)
        since = new Date((cursor.at ? Date.parse(cursor.at) : Date.now()) - 10 * 60_000); last = 0;
        all = (await c.search({ since }, { uid: true })) || [];
      } else all = ((await c.search({ uid: `${last + 1}:*` }, { uid: true })) || []).filter((u: number) => u > last);
      all.sort((a: number, b: number) => a - b);
      if (since && !all.length) last = Number(c.mailbox.uidNext ?? 1) - 1;
      const take = all.slice(0, limit);
      const emails: InEmail[] = [];
      if (take.length) {
        for await (const msg of c.fetch(take, { uid: true, source: true, internalDate: true }, { uid: true })) {
          const got = msg.internalDate ? new Date(msg.internalDate) : new Date();
          if (since && got < since) continue;       // IMAP searches by whole day, so the start of that day comes along too
          emails.push(await parseRaw(new Uint8Array(msg.source), `imap:${uidValidity}:${msg.uid}`, null, got));
        }
      }
      emails.sort((a, b) => Number(a.providerId.split(':')[2]) - Number(b.providerId.split(':')[2]));
      return { emails, cursor: { uidValidity, lastUid: take.length ? take[take.length - 1] : last, at }, more: all.length > take.length };
    });
  }

  /** What the owner sent from their own mail app. The first time, the last few hundred emails are read too, to learn from. */
  async fetchSent(cursor: Any, limit: number): Promise<{ emails: SentEmail[]; cursor: Any }> {
    return this.withInbox(async (c) => {
      const boxes: Any[] = await c.list();
      const find = (use: string, name: RegExp) => (boxes.find((b) => b.specialUse === use) ?? boxes.find((b) => name.test(b.path)))?.path as string | undefined;
      const sent = find('\\Sent', /^(inbox[./])?sent( items| messages| mail)?$/i);
      if (!sent) return { emails: [], cursor };
      await c.mailboxOpen(sent, { readOnly: true });
      const uidValidity = String(c.mailbox.uidValidity);
      const last = cursor?.uidValidity === uidValidity ? Number(cursor.lastUid) : Math.max(0, Number(c.mailbox.uidNext ?? 1) - 1 - 500);
      const take: number[] = (((await c.search({ uid: `${last + 1}:*` }, { uid: true })) || []) as number[]).filter((u) => u > last).sort((a, b) => a - b).slice(0, limit);
      const emails: SentEmail[] = [];
      if (take.length) for await (const msg of c.fetch(take, { uid: true, source: true, internalDate: true }, { uid: true }))
        emails.push({ ...(await parseRaw(new Uint8Array(msg.source), `imap:${uidValidity}:${msg.uid}`, null, msg.internalDate ? new Date(msg.internalDate) : new Date())), answered: null });
      // the emails these answer
      for (const box of ['INBOX', find('\\Archive', /^(inbox[./])?archive$/i)]) {
        const want = emails.filter((e) => e.inReplyTo && !e.answered);
        if (!box || !want.length) continue;
        await c.mailboxOpen(box, { readOnly: true });
        for (const e of want) {
          const [uid]: number[] = (await c.search({ header: { 'message-id': e.inReplyTo } }, { uid: true })) || [];
          if (uid) for await (const msg of c.fetch([uid], { uid: true, source: true }, { uid: true })) e.answered = await parseRaw(new Uint8Array(msg.source), `imap:q:${msg.uid}`);
        }
      }
      return { emails, cursor: { uidValidity, lastUid: take.length ? take[take.length - 1] : last } };
    });
  }

  async saveSent(mail: OutMail, at: Date): Promise<void> {
    await this.withInbox(async (c) => {
      const boxes: Any[] = await c.list();
      const sent = (boxes.find((b) => b.specialUse === '\\Sent') ?? boxes.find((b) => /^(inbox[./])?sent( items| messages| mail)?$/i.test(b.path)))?.path as string | undefined;
      if (!sent) return;
      await c.mailboxOpen(sent, { readOnly: true });
      const there: number[] = (await c.search({ header: { 'message-id': mail.messageId } }, { uid: true })) || [];
      if (!there.length) await c.append(sent, buildMime(mail, at), ['\\Seen'], at);
    });
  }

  async fetchThread(ref: { providerThreadId: string | null; messageId: string | null }): Promise<InEmail[]> {
    if (!ref.messageId) return [];
    return this.withInbox(async (c) => {
      const uidValidity = String(c.mailbox.uidValidity);
      const a: number[] = (await c.search({ header: { 'message-id': ref.messageId } }, { uid: true })) || [];
      const b: number[] = (await c.search({ header: { references: ref.messageId } }, { uid: true })) || [];
      const uids = [...new Set([...a, ...b])].sort((x, y) => x - y).slice(0, 50);
      const out: InEmail[] = [];
      if (uids.length) for await (const msg of c.fetch(uids, { uid: true, source: true }, { uid: true })) out.push(await parseRaw(new Uint8Array(msg.source), `imap:${uidValidity}:${msg.uid}`));
      return out;
    });
  }

  async send(mail: OutMail): Promise<{ providerMessageId: string | null }> {
    const t = await this.smtp();
    try {
      const info = await t.sendMail({ envelope: { from: mail.from.email, to: [mail.to.email] }, raw: buildMime(mail) });
      if (info.rejected?.length) throw Object.assign(new Error(`The address ${mail.to.email} was rejected by the mail server.`), { notSent: true });
      return { providerMessageId: mail.messageId };
    } catch (e) { throw friendly(e, 'Sending mail'); }
    finally { t.close(); }
  }

  async disconnect(): Promise<void> { /* nothing is kept open, and nothing to revoke: delete the app password at the email company */ }
}
