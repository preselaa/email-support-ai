// Turning emails into clean, safe text.

const ENT: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', '#39': "'", rsquo: '’', lsquo: '‘', rdquo: '”', ldquo: '“', hellip: '…', mdash: '—', ndash: '–', copy: '©', reg: '®', trade: '™', zwnj: '', zwj: '' };

export function decodeEntities(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z][a-z0-9]*);/gi, (m, e: string) => {
    const k = e.toLowerCase();
    if (k[0] === '#') { const n = k[1] === 'x' ? parseInt(k.slice(2), 16) : parseInt(k.slice(1), 10); return Number.isFinite(n) && n > 0 && n < 0x10ffff ? String.fromCodePoint(n) : ''; }
    return k in ENT ? ENT[k] : m;
  });
}

/** Web-style email → plain text. Nothing from the HTML is ever run or shown as code. */
export function htmlToText(html: string): string {
  let s = html;
  s = s.replace(/<!--[\s\S]*?-->/g, '');
  s = s.replace(/<(script|style|head|title|svg|noscript|template)\b[\s\S]*?<\/\1\s*>/gi, '');
  // quoted history that mail apps wrap in a block
  s = s.replace(/<blockquote\b[\s\S]*$/i, '');
  s = s.replace(/<div[^>]+class\s*=\s*["']?(gmail_quote|yahoo_quoted|moz-cite-prefix)[\s\S]*$/i, '');
  s = s.replace(/<a\b[^>]*href\s*=\s*["']?([^"'\s>]+)[^>]*>([\s\S]*?)<\/a\s*>/gi, (_m, href: string, label: string) => {
    const t = label.replace(/<[^>]+>/g, '').trim();
    const h = decodeEntities(href);
    if (!/^https?:/i.test(h)) return t;
    return !t || t === h || h.includes(t) ? h : `${t} (${h})`;
  });
  s = s.replace(/<br\s*\/?>/gi, '\n').replace(/<\/p\s*>/gi, '\n\n').replace(/<\/(div|tr|h[1-6]|li|table|section|article)\s*>/gi, '\n').replace(/<li\b[^>]*>/gi, '- ').replace(/<\/t[dh]\s*>/gi, ' ');
  s = s.replace(/<[^>]+>/g, '');
  s = decodeEntities(s);
  return tidy(s);
}

export function tidy(s: string): string {
  return s.replace(/\r\n?/g, '\n').replace(/[\u200b\u200c\u200d\ufeff]/g, '').replace(/[ \t\u00a0]+/g, ' ').replace(/ ?\n ?/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
}

const QUOTE_STARTS: RegExp[] = [
  /^On\b[^\n]{0,300}(?:\n[^\n]{0,200}){0,3}?\bwrote:\s*$/mi,          // "On Mon, Dec 20 ... <a@b.com>\nwrote:" even when wrapped
  /^Le\b[^\n]{0,300}(?:\n[^\n]{0,200}){0,2}?\ba écrit\s*:\s*$/mi,
  /^El\b[^\n]{0,300}(?:\n[^\n]{0,200}){0,2}?\bescribió:\s*$/mi,
  /^Am\b[^\n]{0,300}(?:\n[^\n]{0,200}){0,2}?\bschrieb[^\n]*:\s*$/mi,
  /^-{2,} ?(Original|Forwarded) Message ?-{2,}\s*$/mi,
  /^_{10,}\s*$/m,
  /^From: [^\n]+\n(?:[^\n]*\n){0,3}?(Sent|Date): [^\n]+/mi,
  /^Sent from my (iPhone|iPad|Android|Galaxy)[^\n]*\n+(On|From)\b/mi,
];

/** Removes the quoted reply history ("On ... wrote:" and "> " lines), also when the mail app wrapped the line. */
export function stripQuoted(input: string): string {
  let t = input.replace(/\r\n?/g, '\n');
  let cut = -1;
  for (const re of QUOTE_STARTS) { const m = re.exec(t); if (m && m.index > 0 && (cut < 0 || m.index < cut)) cut = m.index; }
  if (cut > 0) t = t.slice(0, cut);
  t = t.split('\n').filter((l) => !/^\s*>/.test(l)).join('\n');
  const out = tidy(t);
  return out || tidy(input.split('\n').filter((l) => !/^\s*>/.test(l)).join('\n'));   // never return nothing if there was something
}

/** Clean text for the thread, from whichever part the email has. */
export function cleanBody(text: string | null | undefined, html: string | null | undefined): { text: string; original: string } {
  const hasText = !!text && text.trim().length > 0;
  const looksHtml = hasText && /<(html|body|div|p|br|table|span)\b[^>]*>/i.test(text!);
  if (hasText && !looksHtml) return { text: stripQuoted(text!), original: text! };
  const src = looksHtml ? text! : (html ?? '');
  return { text: stripQuoted(htmlToText(src)), original: src };
}

/** Names and subjects come from strangers. Keep them short and free of control characters. */
export function cleanLine(s: string | null | undefined, max = 200): string {
  // deno-lint-ignore no-control-regex
  return String(s ?? '').replace(/[\u0000-\u001f\u007f\u2028\u2029]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
}

export function normEmail(s: string | null | undefined): string {
  const m = String(s ?? '').trim().toLowerCase().match(/[a-z0-9._%+\-']+@[a-z0-9.\-]+\.[a-z]{2,}/);
  return m ? m[0] : '';
}

/** For HTML output made on the server (the OAuth "you can close this tab" page). The dashboard has its own copy. */
export function escHtml(s: unknown): string {
  return String(s ?? '').replace(/[&<>"'`]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;', '`': '&#96;' }[c]!));
}

export const firstName = (name: string, email: string) => (cleanLine(name).split(' ')[0] || email.split('@')[0] || 'there');
