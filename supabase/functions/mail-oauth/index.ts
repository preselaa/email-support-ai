// Google and Microsoft send the browser back here after "Connect Gmail" / "Connect Outlook".
// The signed "state" proves the round trip was started by a store owner inside the app.
import { deps, ready } from '../_shared/runtime.ts';
import { handleOAuthCallback } from '../_shared/api.ts';
import { escHtml } from '../_shared/text.ts';

declare const Deno: { serve(h: (r: Request) => Response | Promise<Response>): void };
Deno.serve(async (req) => {
  if (req.method !== 'GET') return new Response('Use GET.', { status: 405 });
  const q: Record<string, string> = {}; new URL(req.url).searchParams.forEach((v, k) => (q[k] = v));
  await ready().catch(() => {});
  const r = await handleOAuthCallback(deps(), q).catch(() => ({ status: 500, text: 'Something went wrong. Go back to the app and try again.' }));
  if ('redirect' in r) return new Response(null, { status: 302, headers: { Location: r.redirect } });
  return new Response(`<!doctype html><meta charset="utf-8"><title>Support AI</title><body style="font-family:system-ui;padding:40px;max-width:520px;margin:auto"><h2>Support AI</h2><p>${escHtml(r.text)}</p></body>`, { status: r.status, headers: { 'Content-Type': 'text/html; charset=utf-8', 'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'" } });
});
