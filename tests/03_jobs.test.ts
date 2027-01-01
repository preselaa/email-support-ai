// Step 3: job list, retries, locks and paging.  Bugs 8, 10, 11, 16, 18, 21.
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { makeDb, presela, type TestDb } from './helpers/db.ts';
import { makeWorld, connectAll, type World } from './helpers/fakes.ts';
import { email } from './helpers/fixtures.ts';
import { tick, runJobs } from '../supabase/functions/_shared/jobs.ts';
import { pollConnection } from '../supabase/functions/_shared/ingest.ts';
import { sendReply, approveAll, skipTicket } from '../supabase/functions/_shared/send.ts';

let db: TestDb, w: World, store: string, conn: string;
const one = async <T = any>(sql: string, p: unknown[] = []) => (await db.q<T>(sql, p))[0];
const count = async (sql: string, p: unknown[] = []) => Number((await one<{ n: number }>(`select count(*)::int as n from (${sql}) x`, p)).n);
const timePasses = () => db.q(`update jobs set run_after = now() - interval '1 second' where status = 'queued'`);

before(async () => { db = await makeDb(); store = await presela(db); });
after(() => db.close());
beforeEach(async () => {
  await db.q('delete from tickets'); await db.q('delete from customers'); await db.q('delete from mail_connections'); await db.q('delete from events'); await db.q('delete from ai_usage'); await db.q('delete from draft_reviews');
  await db.q(`update stores set paused = false, ai_monthly_limit_usd = 20, auto_daily_cap = 50, thread_daily_cap = 2, alert_topic = null`);
  await db.q(`update playbook set mode = 'draft' where store_id = $1`, [store]);
  w = makeWorld(db);
  conn = (await connectAll(w, store))!;
});

test('bug 8 (old code, by reading it): an email saved while paused or without an AI key was never looked at again', () => {
  // Old flow: insert message → `if (s.paused) { status = 'pending'; continue; }` → then `last_sync = now`. No job, no draft, ever.
  // The three tests below are the new behaviour for exactly those cases: crash, pause, missing AI key.
  assert.ok(true);
});

test('bug 8: an email that arrives while the AI is paused is saved, waits, and is drafted after Resume', async () => {
  await db.q('update stores set paused = true');
  w.mail.deliver(email({ fromEmail: 'dana@example.com', subject: 'Does the mat fit a toolbox?' }));
  await tick(w.deps);
  assert.equal(await count(`select 1 from messages where direction = 'in'`), 1, 'saved');
  assert.equal((await one(`select status, wait_reason from jobs`)).wait_reason, 'paused');
  assert.equal(w.ai.calls, 0, 'no AI call while paused');
  await tick(w.deps);                                        // still paused: still waiting, not failed
  assert.equal((await one(`select status, attempts from jobs`)).status, 'waiting');
  await db.q('update stores set paused = false');            // Resume
  await tick(w.deps);
  const t = await one(`select status, ai_draft from tickets`);
  assert.equal(t.status, 'pending');
  assert.match(t.ai_draft, /Happy to help/);
  assert.equal((await one(`select status from jobs`)).status, 'done');
});

test('bug 8: with no AI key the email waits, and is drafted once a key is added', async () => {
  await db.q(`delete from store_credentials where service = 'ai'`);
  w.mail.deliver(email());
  await tick(w.deps);
  assert.equal((await one(`select wait_reason from jobs`)).wait_reason, 'no_ai_key');
  assert.equal(await count(`select 1 from tickets where status = 'open'`), 1);
  await connectAll(w, store, { inbox: null });
  await tick(w.deps);
  assert.equal((await one(`select status from tickets`)).status, 'pending');
});

test('bug 8: a worker that dies mid-email does not lose it', async () => {
  w.mail.deliver(email());
  await pollConnection(w.deps, conn);
  await db.q(`select * from claim_jobs(1)`);                 // a worker takes the job...
  assert.equal((await one(`select status from jobs`)).status, 'running');
  await runJobs(w.deps);                                      // ...another run cannot take it while it is locked
  assert.equal(w.ai.calls, 0);
  await db.q(`update jobs set locked_until = now() - interval '1 second'`);   // ...and then it died: the lock runs out
  await runJobs(w.deps);
  assert.equal((await one(`select status from tickets`)).status, 'pending');
});

test('bug 21: a busy AI is retried, a cut-off answer is retried with more room, and odd answers never break anything', async () => {
  w.ai.busy = 2; w.ai.cutOff = 1;
  w.mail.deliver(email());
  await tick(w.deps);
  assert.equal(w.ai.calls, 4);
  assert.equal(w.ai.lastBody.max_tokens, 16000, 'second try after a cut-off asks for more room');
  assert.equal(w.ai.lastBody.output_config.format.type, 'json_schema', 'fixed answer format');
  assert.equal(w.ai.lastBody.tool_choice, undefined, 'current models refuse a forced tool call');
  assert.equal((await one(`select status from tickets`)).status, 'pending');
});

test('bug 21 + 8: if the AI stays down, the job retries later, then gets stuck with an alert and shows under Needs You', async () => {
  await db.q(`update stores set alert_topic = 'presela-test-topic'`);
  w.ai.busy = 999;
  w.mail.deliver(email({ subject: 'Where is my order?' }));
  for (let i = 0; i < 6; i++) { await tick(w.deps); await timePasses(); }
  const j = await one(`select status, attempts, last_error from jobs`);
  assert.equal(j.status, 'stuck'); assert.equal(j.attempts, 5);
  const t = await one(`select status, category, escalate_reason from tickets`);
  assert.equal(t.status, 'escalated');
  assert.equal(t.category, 'tracking', 'backup keyword rule still sorted it');
  assert.equal(w.alerts.length, 1);
  assert.doesNotMatch(w.alerts[0], /dana|@/, 'alerts never contain customer details');
});

test('bug 10: 260 new emails at once are all read, page by page, and the position is remembered', async () => {
  await db.q('update stores set paused = true');             // only testing the reading here
  for (let i = 0; i < 260; i++) w.mail.deliver(email({ fromEmail: `c${i}@example.com`, subject: `Question ${i}` }));
  const r = await pollConnection(w.deps, conn);
  assert.equal(r.saved, 260);
  assert.ok(w.mail.fetchCalls >= 6, 'read in pages of 50');
  assert.equal((await one(`select cursor from mail_connections`)).cursor.pos, 260);
  await pollConnection(w.deps, conn);
  assert.equal(await count(`select 1 from messages`), 260, 'nothing saved twice');
  assert.equal(await count(`select 1 from jobs`), 260, 'every email has a job');
});

test('bug 10: a dropped connection half-way keeps what was read, and the next run carries on from there', async () => {
  await db.q('update stores set paused = true');
  for (let i = 0; i < 120; i++) w.mail.deliver(email({ fromEmail: `c${i}@example.com` }));
  const orig = w.mail.fetchNew.bind(w.mail); let n = 0;
  w.mail.fetchNew = (c, l) => (++n === 2 ? Promise.reject(new Error('IMAP connection dropped')) : orig(c, l));
  const first = await pollConnection(w.deps, conn);
  assert.equal(first.saved, 50); assert.match(first.error!, /dropped/);
  assert.equal((await one(`select status from mail_connections`)).status, 'error');
  const second = await pollConnection(w.deps, conn);
  assert.equal(second.saved, 70);
  assert.equal((await one(`select status, last_error from mail_connections`)).status, 'active');
});

test('bug 11: two runs at the same moment answer each email once', async () => {
  await db.q(`update playbook set mode = 'auto' where store_id = $1 and id = 'product_q'`, [store]);
  for (let i = 0; i < 50; i++) await db.q(`insert into draft_reviews (store_id, category, outcome) values ($1, 'product_q', 'unchanged')`, [store]);
  for (let i = 0; i < 12; i++) w.mail.deliver(email({ fromEmail: `c${i}@example.com`, text: 'Does it come in blue?' }));
  await Promise.all([tick(w.deps), tick(w.deps), tick(w.deps)]);
  assert.equal(w.mail.sent.length, 12);
  assert.equal(new Set(w.mail.sent.map((m) => m.to.email)).size, 12);
  assert.equal(await count(`select 1 from messages where direction = 'out'`), 12);
});

test('bug 11: clicking Send twice sends once', async () => {
  w.mail.deliver(email());
  await tick(w.deps);
  const t = await one(`select id from tickets`);
  const [a, b] = await Promise.allSettled([sendReply(w.deps, { ticketId: t.id, sentBy: 'human', userId: null }), sendReply(w.deps, { ticketId: t.id, sentBy: 'human', userId: null })]);
  assert.equal(w.mail.sent.length, 1);
  assert.ok(a.status === 'fulfilled' || b.status === 'fulfilled');
  const again = await sendReply(w.deps, { ticketId: t.id, sentBy: 'human', userId: null });
  assert.equal(again.already, true);
  assert.equal(w.mail.sent.length, 1);
});

test('step 3: 500 emails with crashes everywhere. None lost, none answered twice', async () => {
  await db.q(`update stores set auto_daily_cap = 1000`);
  await db.q(`update playbook set mode = 'auto' where store_id = $1 and id = 'product_q'`, [store]);
  for (let i = 0; i < 50; i++) await db.q(`insert into draft_reviews (store_id, category, outcome) values ($1, 'product_q', 'unchanged')`, [store]);
  for (let i = 0; i < 500; i++) w.mail.deliver(email({ fromEmail: `buyer${i}@example.com`, subject: `Question ${i}`, text: 'Does the mat fit a toolbox drawer?' }));

  // seeded "bad luck" so the run is the same every time
  let seed = 42; const rnd = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
  const realFetchNew = w.mail.fetchNew.bind(w.mail); const realSend = w.mail.send.bind(w.mail); const realQ = db.q.bind(db);
  let chaos = true, crashes = { inbox: 0, ai: 0, send: 0, db: 0, worker: 0 };
  w.mail.fetchNew = (c, l) => { if (chaos && rnd() < 0.25) { crashes.inbox++; return Promise.reject(new Error('IMAP connection dropped')); } return realFetchNew(c, l); };
  w.mail.send = (m) => { if (chaos && rnd() < 0.08) { crashes.send++; return Promise.reject(new Error('SMTP 451 try again later')); } return realSend(m); };
  const aiHandle = w.ai.handle.bind(w.ai);
  w.ai.handle = (u, i) => { if (chaos && rnd() < 0.15) { crashes.ai++; w.ai.busy = 4; } return aiHandle(u, i); };
  // the database connection "dies" at random moments in the middle of handling an email
  w.deps.db = { ...db, q: (sql: string, p?: unknown[]) => { if (chaos && /^\s*update tickets set category/.test(sql) && rnd() < 0.05) { crashes.db++; return Promise.reject(new Error('connection terminated unexpectedly')); } return realQ(sql, p); }, tx: db.tx } as typeof db;

  for (let round = 0; round < 60; round++) {
    if (round < 8) {
      // a worker picks up a few emails and then dies before finishing them
      await pollConnection(w.deps, conn);
      const r = await realQ(`select id from jobs where status = 'queued' order by seq limit 3`);
      for (const j of r as { id: string }[]) { crashes.worker++; await realQ(`update jobs set status = 'running', attempts = attempts + 1, locked_until = now() - interval '1 second' where id = $1`, [j.id]); }
    }
    await Promise.all([tick(w.deps, undefined, 600_000), tick(w.deps, undefined, 600_000)]);
    await timePasses();
    if (round === 45) chaos = false;                         // things calm down; everything left must now drain
    if (!chaos && (await count(`select 1 from jobs where status in ('queued','running','waiting')`)) === 0 && (await one(`select cursor from mail_connections`)).cursor?.pos === 500) break;
  }
  assert.ok(Object.values(crashes).every((n) => n > 0), 'every kind of failure really happened: ' + JSON.stringify(crashes));

  // none lost: all 500 emails are saved, each exactly once
  assert.equal(await count(`select 1 from messages where direction = 'in'`), 500);
  assert.equal(await count(`select distinct from_email from messages where direction = 'in'`), 500);
  // none answered twice
  const perCustomer = new Map<string, number>(); for (const m of w.mail.sent) perCustomer.set(m.to.email, (perCustomer.get(m.to.email) ?? 0) + 1);
  assert.equal([...perCustomer.values()].filter((n) => n > 1).length, 0, 'no customer got two replies');
  assert.equal(await count(`select ticket_id from messages where direction = 'out' group by ticket_id having count(*) > 1`), 0);
  // every email is either answered, or sitting where the owner will see it. Nothing is in limbo.
  const answered = await count(`select 1 from tickets where status = 'resolved'`);
  const needsYou = await count(`select 1 from tickets where status in ('pending','escalated')`);
  assert.equal(answered + needsYou, 500, `answered ${answered} + needs you ${needsYou}`);
  assert.equal(await count(`select 1 from tickets where status = 'open'`), 0);
  assert.equal(answered, w.mail.sent.length);
  assert.ok(answered >= 400, `most went out on their own (${answered})`);
  console.log(`      500 emails: ${answered} answered once, ${needsYou} waiting for the owner, crashes: ${JSON.stringify(crashes)}`);
});

test('bug 4: "Approve all" really sends, and lists every one that failed or was held back', async () => {
  for (let i = 0; i < 4; i++) w.mail.deliver(email({ fromEmail: `c${i}@example.com` }));
  await tick(w.deps);
  const ids = (await db.q<{ id: string }>(`select id from tickets order by created_at, id`)).map((t) => t.id);
  await db.q(`update tickets set draft_flags = '[{"code":"amount","level":"warn","text":"The amount $39.99 is not in the order."}]'::jsonb where id = $1`, [ids[3]]);
  w.mail.failSend = 1;                                       // the first send fails
  const r = await approveAll(w.deps, store, null);
  assert.equal(r.total, 4); assert.equal(r.sent, 2);
  assert.equal(r.failed.length, 1); assert.match(r.failed[0].why, /not sent/);
  assert.equal(r.held.length, 1); assert.match(r.held[0].why, /\$39\.99/);
  assert.equal(w.mail.sent.length, 2, 'two emails really left');
  assert.equal(await count(`select 1 from tickets where status = 'resolved'`), 2);
  assert.equal(await count(`select 1 from tickets where status = 'pending'`), 2, 'the failed and the held ones are still waiting');
});

test('bug 18: AI on its own, approved, edited by you and skipped are counted separately', async () => {
  for (let i = 0; i < 3; i++) w.mail.deliver(email({ fromEmail: `c${i}@example.com` }));
  await tick(w.deps);
  const ids = (await db.q<{ id: string }>(`select id from tickets order by created_at, id`)).map((t) => t.id);
  await sendReply(w.deps, { ticketId: ids[0], sentBy: 'human', userId: null });                                   // approved as written
  await sendReply(w.deps, { ticketId: ids[1], sentBy: 'human', userId: null, text: 'Hi, it does fit. Thanks!' });   // edited
  await skipTicket(w.deps, ids[2]);
  const s = await one(`select * from support_stats where store_id = $1`, [store]);
  assert.equal(s.ai_auto_today, 0); assert.equal(s.ai_approved_today, 1); assert.equal(s.you_today, 1); assert.equal(s.skipped_today, 1);
  assert.deepEqual((await db.q(`select outcome from draft_reviews order by outcome`)).map((r) => r.outcome), ['edited', 'skipped', 'unchanged']);
  assert.equal(await count(`select 1 from playbook_examples`), 2, 'the edited reply and the first approved ones become examples for next time');
});

test('AI cost is real math and the monthly limit stops spending, without losing email', async () => {
  w.mail.deliver(email());
  await tick(w.deps);
  const u = await one(`select input_tokens, output_tokens, cost_usd from ai_usage`);
  assert.equal(Number(u.cost_usd), (1200 * 2 + 150 * 10) / 1e6);           // $2 in, $10 out per million tokens
  await db.q(`update stores set ai_monthly_limit_usd = 0.001`);
  w.mail.deliver(email({ fromEmail: 'late@example.com' }));
  const before = w.ai.calls;
  await tick(w.deps);
  assert.equal(w.ai.calls, before, 'no more AI calls once over the limit');
  assert.equal((await one(`select wait_reason from jobs where status = 'waiting'`)).wait_reason, 'ai_limit');
  await db.q(`update stores set ai_monthly_limit_usd = 20`);
  await tick(w.deps);
  assert.equal(await count(`select 1 from tickets where status = 'pending'`), 2);
});
