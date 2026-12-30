// One shared mail layer with four plugs. The rest of the app never cares which one is in use.
import type { Deps, MailPlug, Any } from '../types.ts';
import { ImapSmtp, type ImapConfig } from './imap.ts';
import { GoogleMail } from './google.ts';
import { MicrosoftMail } from './microsoft.ts';
import { AtomicMail } from './atomic.ts';
import { HttpError } from '../util.ts';

export const oauthApp = (d: Pick<Deps, 'env'>, provider: 'google' | 'microsoft') => {
  const p = provider === 'google' ? 'GOOGLE' : 'MICROSOFT';
  const clientId = d.env(`${p}_CLIENT_ID`) ?? '', clientSecret = d.env(`${p}_CLIENT_SECRET`) ?? '';
  if (!clientId || !clientSecret) throw new HttpError(400, `${provider === 'google' ? 'Google' : 'Microsoft'} sign-in is not set up yet. Do the one-time setup in SETUP.md (${provider === 'google' ? 'step 7' : 'step 8'}), then try again.`);
  return { clientId, clientSecret };
};

/** Builds the plug for a saved connection row + its decrypted secret. */
export function plugFor(d: Pick<Deps, 'env' | 'fetch' | 'now'>, conn: { provider: string; config: Any }, secret: Any): MailPlug {
  switch (conn.provider) {
    case 'imap': return new ImapSmtp(conn.config as ImapConfig, secret);
    case 'google': return new GoogleMail(oauthApp(d, 'google'), secret, d.fetch, d.now);
    case 'microsoft': return new MicrosoftMail(oauthApp(d, 'microsoft'), secret, d.fetch, d.now);
    case 'atomic': return new AtomicMail(secret?.key ?? '', d.fetch, d.env('ATOMIC_MCP_URL') ?? undefined);
    default: throw new Error(`Unknown mail provider "${conn.provider}".`);
  }
}
