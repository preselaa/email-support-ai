// Three ways the owner keeps the AI good: lessons in plain words, a weekly spot check, and customer ratings.
import type { Deps, Any } from './types.ts';
import { bad, event, alertOwner, HttpError } from './util.ts';
import { readState, signState } from './crypto.ts';

// ----- lessons -----
export const MAX_LESSONS = 60;
export async function addLesson(d: Pick<Deps, 'db'>, storeId: string, raw: unknown, category: string | null, userId: string | null): Promise<Any> {
  const text = String(raw ?? '').replace(/\s+/g, ' ').trim();
  if (text.length < 3) throw bad('Write what the AI should do.');
  if (text.length > 1000) throw bad('Keep it under 1,000 letters. Short rules work best.');
  if (category && !(await d.db.q('select 1 from playbook where store_id = $1 and id = $2', [storeId, category])).length) category = null;
  const [same] = await d.db.q<Any>('select * from lessons where store_id = $1 and lower(text) = lower($2) and category is not distinct from $3', [storeId, text, category]);
  if (same) return same;
  const [n] = await d.db.q<Any>('select count(*)::int as n from lessons where store_id = $1', [storeId]);
  if (n.n >= MAX_LESSONS) throw bad(`There are already ${MAX_LESSONS} lessons. Delete an old one on the Playbook page first.`);
  return (await d.db.q<Any>('insert into lessons (store_id, category, text, created_by) values ($1, $2, $3, $4) returning *', [storeId, category, text, userId]))[0];
}

// ----- weekly spot check -----
export const SPOT_COUNT = 5;
/** Once a week: picks up to 5 replies from the last 7 days. Ones the AI sent on its own come first. */
export async function pickSpotChecks(d: Pick<Deps, 'db'>, storeId?: string) {
  const due = await d.db.q<Any>(`select s.id from stores s where s.active ${storeId ? 'and s.id = $1' : ''} and not exists (select 1 from spot_checks c where c.store_id = s.id and c.week = date_trunc('week', now())::date)
    and exists (select 1 from messages m where m.store_id = s.id and m.direction = 'out' and m.created_at >= now() - interval '7 days' and (m.sent_by = 'ai' or m.unchanged))`, storeId ? [storeId] : []);
  for (const s of due) await d.db.tx(async (db) => {
    await db.q('select id from stores where id = $1 for update', [s.id]);          // two workers at once must not pick twice
    await db.q(`insert into spot_checks (store_id, ticket_id, message_id, week) select m.store_id, m.ticket_id, m.id, date_trunc('week', now())::date from messages m
      where m.store_id = $1 and m.ticket_id is not null and m.direction = 'out' and m.created_at >= now() - interval '7 days' and (m.sent_by = 'ai' or m.unchanged)
        and not exists (select 1 from spot_checks c where c.store_id = $1 and c.week = date_trunc('week', now())::date)
      order by (m.sent_by = 'ai') desc, random() limit ${SPOT_COUNT} on conflict (message_id) do nothing`, [s.id]);
  });
}

export async function answerSpotCheck(d: Deps, storeId: string, id: string, verdict: string, note: unknown, userId: string | null) {
  if (!['good', 'bad'].includes(verdict)) throw bad('Pick good or bad.');
  const [c] = await d.db.q<Any>('update spot_checks set verdict = $3, checked_at = now() where id = $1 and store_id = $2 returning *', [id, storeId, verdict]);
  if (!c) throw new HttpError(404, 'That check was not found.');
  const [t] = await d.db.q<Any>('select category from tickets where id = $1', [c.ticket_id]);
  let stopped: string | null = null;
  if (verdict === 'bad') {
    if (String(note ?? '').trim()) await addLesson(d, storeId, note, t?.category ?? null, userId);
    // one bad reply is enough: that type waits for the owner again
    const [pb] = t?.category ? await d.db.q<Any>(`update playbook set mode = 'draft', auto_enabled_at = null where store_id = $1 and id = $2 and mode = 'auto' returning name`, [storeId, t.category]) : [];
    if (pb) { stopped = pb.name; await event(d, storeId, c.ticket_id, 'alert', `Auto-send switched off for "${pb.name}"`, 'You marked one of its replies as bad in the weekly check.'); }
  }
  return { verdict, stopped };
}

// ----- customer ratings -----
/** The line under a reply. The link only holds a signed thread number, never an email address. */
export async function ratingLine(d: Deps, store: Any, ticketId: string): Promise<string> {
  const app = d.env('APP_URL'), key = d.env('KEYS_ENCRYPTION_KEY') ?? '';
  if (!store.csat_on || !app || key.length < 32) return '';
  return `\n\n--\nHow did we do? Rate this reply: ${new URL('rate.html', app).href}#${await signState(key, { kind: 'rate', t: ticketId }, 30 * 86400, d.now())}`;
}
/** Anyone with a real link may rate that one thread. No login, and nothing about the thread is given back. */
export async function saveRating(d: Deps, token: unknown, verdict: unknown) {
  const p = await readState(d.env('KEYS_ENCRYPTION_KEY') ?? '', String(token ?? ''), d.now());
  if (!p || p.kind !== 'rate' || (d.env('KEYS_ENCRYPTION_KEY') ?? '').length < 32) throw bad('This link is too old or not complete.');
  if (verdict !== 'good' && verdict !== 'bad') throw bad('Pick good or bad.');
  const [was] = await d.db.q<Any>('select t.csat, t.store_id from tickets t where t.id = $1', [p.t]);
  if (!was) throw bad('This link is too old or not complete.');
  if (was.csat === verdict) return;
  await d.db.q('update tickets set csat = $2, csat_at = now() where id = $1', [p.t, verdict]);
  if (verdict === 'bad') { const [s] = await d.db.q<Any>('select * from stores where id = $1', [was.store_id]); await alertOwner(d, s, 'A customer was not happy with a reply. Have a look.', p.t); }
  else await event(d, was.store_id, p.t, 'action', 'A customer rated a reply: good');
}
