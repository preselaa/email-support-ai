// The job list. Every saved email has a job. Jobs retry with a growing wait, and a stuck job raises an alert.
// Paused / no AI key / AI limit reached = the job WAITS (it is not failed, and it is picked up again later). Bug 8.
import type { Deps, Any } from './types.ts';
import { draftFor, Wait, monthCost } from './draft.ts';
import { event, alertOwner, errText } from './util.ts';
import { AIError } from './ai.ts';
import { pollConnection } from './ingest.ts';
import { settleStale } from './actions.ts';
import { pickSpotChecks } from './quality.ts';
import { refreshOld } from './refresh.ts';

const BACKOFF_MIN = [1, 5, 15, 60, 180];
const WAIT_TEXT: Record<string, string> = { paused: 'Waiting: AI is paused', no_ai_key: 'Waiting: no AI key is set', ai_limit: 'Waiting: the monthly AI limit was reached' };

/** Puts waiting jobs back in line once their reason is gone (Resume pressed, key added, new month, limit raised). */
export async function wakeWaiting(d: Deps, storeId?: string) {
  const stores = await d.db.q<Any>(`select s.* from stores s where exists (select 1 from jobs j where j.store_id = s.id and j.status = 'waiting') ${storeId ? 'and s.id = $1' : ''}`, storeId ? [storeId] : []);
  for (const s of stores) {
    if (s.paused) continue;
    const hasKey = !!d.env('ANTHROPIC_API_KEY') || (await d.db.q(`select 1 from store_credentials where store_id = $1 and service = 'ai'`, [s.id])).length > 0
      || (await d.db.q(`select 1 from store_secrets where store_id = $1 and anthropic_api_key is not null`, [s.id])).length > 0;
    const under = (await monthCost(d, s.id)) < Number(s.ai_monthly_limit_usd);
    await d.db.q(`update jobs set status = 'queued', wait_reason = null, run_after = now(), updated_at = now()
      where store_id = $1 and status = 'waiting' and (wait_reason = 'paused' or (wait_reason = 'no_ai_key' and $2) or (wait_reason = 'ai_limit' and $3))`, [s.id, hasKey, under]);
  }
}

export const WAIT_NOTE: Record<string, string> = { paused: 'The AI is paused. Press Resume and the reply will be written.', no_ai_key: 'No AI key is set yet. Add one on the Connect page and the reply will be written.', ai_limit: 'The monthly AI limit was reached. Raise it in Settings and the reply will be written.' };

/** Writes the draft for one email right now (Paste mode, "New draft"). Its job is taken first, so the every-minute worker does not write it a second time. */
export async function draftNow(d: Deps, m: { storeId: string; ticketId: string; messageId: string }, opts: { allowAuto?: boolean; instruction?: string } = {}): Promise<{ drafted: boolean; note: string | null }> {
  await d.db.q(`insert into jobs (store_id, kind, ticket_id, message_id, status, attempts, locked_until) values ($1, 'draft', $2, $3, 'running', 1, now() + interval '3 minutes')
    on conflict (kind, message_id) do update set status = 'running', attempts = 1, locked_until = now() + interval '3 minutes', wait_reason = null, last_error = null, alerted = false, updated_at = now()`, [m.storeId, m.ticketId, m.messageId]);
  const set = (status: string, reason: string | null, err: string | null) => d.db.q(`update jobs set status = $2, wait_reason = $3, last_error = $4, locked_until = null, run_after = now() + interval '1 minute', updated_at = now() where message_id = $1`, [m.messageId, status, reason, err]);
  try {
    const r = await draftFor(d, m.ticketId, m.messageId, opts);
    await set('done', null, null);
    return r.status === 'superseded' ? { drafted: false, note: 'This email was already answered, or a newer one came in. Nothing was written.' } : { drafted: true, note: null };
  } catch (e) {
    if (e instanceof Wait) { await set('waiting', e.reason, null); return { drafted: false, note: WAIT_NOTE[e.reason] }; }
    await set('queued', null, errText(e));
    return { drafted: false, note: `The reply could not be written right now (${errText(e)}). The email is saved, and it will be tried again.` };
  }
}

/** Emails that got stuck go back in line (a new AI key was saved, or the owner pressed "Try all again"). */
export async function retryStuck(d: Deps, storeId: string): Promise<number> {
  const rows = await d.db.q<Any>(`update jobs set status = 'queued', attempts = 0, alerted = false, last_error = null, run_after = now(), updated_at = now() where store_id = $1 and status = 'stuck' returning ticket_id`, [storeId]);
  return rows.length;
}

export async function runJobs(d: Deps, o: { storeId?: string; max?: number; budgetMs?: number } = {}): Promise<{ done: number; waiting: number; retry: number; stuck: number }> {
  const out = { done: 0, waiting: 0, retry: 0, stuck: 0 };
  const started = d.now().getTime();
  await wakeWaiting(d, o.storeId);
  for (let n = 0; n < (o.max ?? 200); n++) {
    if (d.now().getTime() - started > (o.budgetMs ?? 45_000)) break;
    const [job] = await d.db.q<Any>('select * from claim_jobs(1, $1)', [o.storeId ?? null]);     // one at a time: a slow email never holds others hostage
    if (!job) break;
    try {
      await draftFor(d, job.ticket_id, job.message_id);
      await d.db.q(`update jobs set status = 'done', locked_until = null, last_error = null, updated_at = now() where id = $1`, [job.id]);
      out.done++;
    } catch (e) {
      if (e instanceof Wait) {
        await d.db.q(`update jobs set status = 'waiting', wait_reason = $2, attempts = greatest(attempts - 1, 0), locked_until = null, updated_at = now() where id = $1`, [job.id, e.reason]);
        const first = (await d.db.q(`select 1 from events where ticket_id = $1 and type = 'draft' and title = $2`, [job.ticket_id, WAIT_TEXT[e.reason]])).length === 0;
        if (first) await event(d, job.store_id, job.ticket_id, 'draft', WAIT_TEXT[e.reason], 'The email is saved. It will be drafted as soon as this is fixed.');
        if (e.reason === 'ai_limit') {
          const [s] = await d.db.q<Any>('select * from stores where id = $1', [job.store_id]);
          const told = (await d.db.q(`select 1 from events where store_id = $1 and type = 'alert' and title like 'The monthly AI limit%' and created_at >= date_trunc('month', now())`, [job.store_id])).length > 0;
          if (!told) await alertOwner(d, s, `The monthly AI limit ($${s.ai_monthly_limit_usd}) was reached. New emails are saved and waiting. Raise the limit in Settings.`);
        }
        out.waiting++;
        continue;
      }
      const msg = errText(e);
      const final = job.attempts >= job.max_attempts || (e instanceof AIError && !e.retryable);
      if (final) {
        await d.db.q(`update jobs set status = 'stuck', last_error = $2, locked_until = null, updated_at = now() where id = $1`, [job.id, msg]);
        out.stuck++;
      } else {
        const wait = BACKOFF_MIN[Math.min(job.attempts - 1, BACKOFF_MIN.length - 1)];
        await d.db.q(`update jobs set status = 'queued', last_error = $2, locked_until = null, run_after = now() + ($3 || ' minutes')::interval, updated_at = now() where id = $1`, [job.id, msg, String(wait)]);
        out.retry++;
      }
    }
  }
  await surfaceStuck(d, o.storeId);
  return out;
}

/** A stuck job must never sit unseen: its email moves to Needs You, with one alert. Also covers jobs whose worker died too many times. */
export async function surfaceStuck(d: Deps, storeId?: string) {
  const stuck = await d.db.q<Any>(`update jobs set alerted = true, updated_at = now() where status = 'stuck' and not alerted ${storeId ? 'and store_id = $1' : ''} returning id, store_id, ticket_id, last_error`, storeId ? [storeId] : []);
  for (const job of stuck) {
    await d.db.q(`update tickets set status = 'escalated', escalate_reason = $2 where id = $1 and status = 'open'`, [job.ticket_id, 'The AI could not write a draft for this email. It needs you.']);
    await event(d, job.store_id, job.ticket_id, 'error', 'Stuck: could not draft this email', job.last_error ?? '');
    const [s] = await d.db.q<Any>('select * from stores where id = $1', [job.store_id]);
    await alertOwner(d, s, 'An email is stuck and needs you. Open Needs You.', job.ticket_id);
  }
}

/** One full round: read every inbox, then work the job list. Called every minute, and by "Check now". */
export async function tick(d: Deps, storeId?: string, budgetMs = 50_000) {
  const started = d.now().getTime();
  const conns = await d.db.q<Any>(`select c.id, c.email, s.name from mail_connections c join stores s on s.id = c.store_id
    where c.status <> 'disconnected' and s.active ${storeId ? 'and c.store_id = $1' : ''} order by c.last_checked_at nulls first`, storeId ? [storeId] : []);
  const inboxes = [];
  for (const c of conns) {
    if (d.now().getTime() - started > budgetMs * 0.6) break;
    // one broken inbox must not stop the others
    inboxes.push({ inbox: c.email, store: c.name, ...(await pollConnection(d, c.id, budgetMs * 0.4).catch((e) => ({ error: errText(e) }))) });
  }
  const jobs = await runJobs(d, { storeId, budgetMs: Math.max(5_000, budgetMs - (d.now().getTime() - started)) });
  await cleanup(d);
  if (d.now().getTime() - started < budgetMs * 0.7) await refreshOld(d, storeId).catch((e) => console.error('lookup:', errText(e)));
  await pickSpotChecks(d, storeId).catch(() => {});        // the weekly check must never stop the email work
  return { inboxes, jobs };
}

/** Marks half-finished sends and actions as "not sure", and deletes emails older than each store's keep-time (if one is set). */
export async function cleanup(d: Deps) {
  await settleStale(d);
  await d.db.q(`update outbox set status = 'unknown', error = 'The app stopped while sending. It is not known whether this went out.' where status = 'sending' and created_at < now() - interval '5 minutes'`);
  const stores = await d.db.q<Any>('select id, retention_days from stores where retention_days is not null and retention_days > 0');
  for (const s of stores) {
    // never while something about the thread is still open: a to-do, a "not sure" refund, a "not sure" reply
    const old = (await d.db.q<Any>(`select t.id from tickets t where t.store_id = $1 and t.status in ('resolved','skipped') and t.updated_at < now() - ($2 || ' days')::interval
      and not exists (select 1 from actions a where a.ticket_id = t.id and a.status in ('todo','running','unknown')) and not exists (select 1 from outbox o where o.ticket_id = t.id and o.status in ('sending','unknown')) limit 200`, [s.id, String(s.retention_days)])).map((t) => t.id);
    if (!old.length) continue;
    const ids = JSON.stringify(old), pick = `select jsonb_array_elements_text($1::text::jsonb)::uuid`;
    const files = await d.db.q<Any>(`select a.storage_path from attachments a join messages m on m.id = a.message_id where m.ticket_id in (${pick}) and a.storage_path is not null`, [ids]);
    try { if (files.length) await d.files.remove(files.map((x) => x.storage_path)); } catch { continue; }      // photos first. If that fails, try both again next round
    await d.db.q(`delete from tickets where id in (${pick})`, [ids]);
    // and the name and address of customers with nothing left here
    await d.db.q(`delete from customers c where c.store_id = $1 and not exists (select 1 from tickets t where t.customer_id = c.id) and not exists (select 1 from actions a where a.customer_id = c.id) and not exists (select 1 from playbook_examples p where p.customer_id = c.id)`, [s.id]);
  }
}
