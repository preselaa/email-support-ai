// The OLD logic, copied word for word from the code before this fix (commit e272dea).
// Tests use it to show each bug was real, next to the new code that fixes it.

// process-inbox/index.ts: order number guess
export const oldOrderGuess = (subject: string, text: string): string | null => (subject + ' ' + text).match(/#?\b(\d{4,6})\b/)?.[1] ?? null;

// _shared/mail.ts: quoted history
export function oldStripQuoted(t: string) {
  const cut = t.search(/\n(On .+wrote:|-{2,} ?Original Message|From: .+\nSent: )/i);
  return (cut > 0 ? t.slice(0, cut) : t).split('\n').filter((l) => !l.startsWith('>')).join('\n').trim();
}

// js/app.js: the dashboard's escaper (missed the single quote) and the feed line that skipped it entirely
export const oldEsc = (s: unknown) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]!));
export const oldFeedItem = (f: { title: string; sub: string }) => `<div class="feed-title">${f.title}</div><div class="feed-sub">${oldEsc(f.sub)}</div>`;

// js/app.js: automation rate with no emails
export const oldAutoRate = (days: { automated: number; manual: number }[]) => { const a = days.reduce((x, d) => x + d.automated, 0), m = days.reduce((x, d) => x + d.manual, 0); return (a / (a + m) * 100).toFixed(1) + '%'; };
