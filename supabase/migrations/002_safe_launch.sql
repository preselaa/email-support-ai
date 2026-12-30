-- Support AI: safe-launch upgrade. Run AFTER 001_init.sql (SQL Editor → paste → Run). Safe to run twice.
-- What it does:
--   * Invite-only access. Each person only sees the stores they were invited to. Nobody gets in without login.
--   * A job list so no email is ever lost (crash, pause, missing AI key).
--   * One shared mail layer (Gmail, Outlook, IMAP/SMTP, Atomic), with general field names.
--   * Actions tracked per order (not per email), with a log that cannot be edited.
--   * Real numbers only for analytics.

-- ===================================================================================
-- 1. Access: store members + invites
-- ===================================================================================
create table if not exists app_config (
  id boolean primary key default true check (id),
  require_mfa boolean not null default true          -- second code (authenticator app) needed to read anything
);
insert into app_config (id) values (true) on conflict do nothing;

create table if not exists store_members (
  store_id uuid not null references stores(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  role text not null default 'agent' check (role in ('owner','agent')),   -- only owners can refund, cancel, change keys
  created_at timestamptz not null default now(),
  primary key (store_id, user_id)
);

create table if not exists invites (
  id uuid primary key default gen_random_uuid(),
  store_id uuid not null references stores(id) on delete cascade,
  email text not null check (email = lower(email)),
  role text not null default 'agent' check (role in ('owner','agent')),
  invited_by uuid,
  created_at timestamptz not null default now(),
  accepted_at timestamptz,
  unique (store_id, email)
);

create or replace function is_member(sid uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from store_members m where m.store_id = sid and m.user_id = auth.uid());
$$;

create or replace function mfa_ok() returns boolean
language sql stable security definer set search_path = public as $$
  select (select not require_mfa from app_config) or coalesce(auth.jwt() ->> 'aal', '') = 'aal2';
$$;

-- New sign-ups get NO access. The old trigger made every sign-up a team member.
drop trigger if exists on_auth_user_created on auth.users;
drop function if exists handle_new_user();

-- ===================================================================================
-- 2. Stores: new settings
-- ===================================================================================
alter table stores add column if not exists ai_monthly_limit_usd numeric not null default 20;
alter table stores add column if not exists auto_daily_cap int not null default 50;        -- max auto-sent emails per day
alter table stores add column if not exists thread_daily_cap int not null default 2;       -- max auto replies per thread per day
alter table stores add column if not exists retention_days int;                            -- null = keep emails forever
alter table stores add column if not exists membership_name text not null default 'VIP membership';
alter table stores add column if not exists alert_topic text;                              -- phone alerts (ntfy topic). null = off
alter table stores add column if not exists paused_at timestamptz;

-- ===================================================================================
-- 3. Mail connections (one shared layer, four plugs)
-- ===================================================================================
create table if not exists mail_connections (
  id uuid primary key default gen_random_uuid(),
  store_id uuid not null references stores(id) on delete cascade,
  provider text not null check (provider in ('imap','google','microsoft','atomic')),
  email text not null check (email = lower(email)),
  status text not null default 'active' check (status in ('active','error','disconnected')),
  config jsonb not null default '{}'::jsonb,      -- server names and ports. Nothing secret
  secret_enc text,                                -- encrypted: app password or sign-in token. Never sent to the browser
  cursor jsonb,                                   -- where reading stopped
  start_at timestamptz not null default now(),    -- only mail that arrives after this is read
  last_checked_at timestamptz,
  last_ok_at timestamptz,
  last_error text,
  poll_locked_until timestamptz,
  created_at timestamptz not null default now(),
  unique (store_id, email)
);

-- Encrypted API keys per store and service. Replaces the plain-text columns in store_secrets.
create table if not exists store_credentials (
  store_id uuid not null references stores(id) on delete cascade,
  service text not null check (service in ('shopify','reign','ai')),
  secret_enc text not null,
  meta jsonb not null default '{}'::jsonb,        -- nothing secret: e.g. {"mode":"test","scopes":["read"]}
  updated_at timestamptz not null default now(),
  primary key (store_id, service)
);

-- ===================================================================================
-- 4. Threads and messages: general names, more detail
-- ===================================================================================
do $$ begin
  if exists (select 1 from information_schema.columns where table_schema='public' and table_name='tickets' and column_name='jmap_thread_id') then
    alter table tickets rename column jmap_thread_id to provider_thread_id;
  end if;
  if exists (select 1 from information_schema.columns where table_schema='public' and table_name='messages' and column_name='jmap_email_id') then
    alter table messages rename column jmap_email_id to provider_message_id;
  end if;
end $$;

alter table tickets drop constraint if exists tickets_status_check;
alter table tickets add constraint tickets_status_check check (status in ('open','pending','escalated','resolved','skipped'));
alter table tickets add column if not exists connection_id uuid references mail_connections(id) on delete set null;
alter table tickets add column if not exists source text not null default 'mail' check (source in ('mail','paste'));
alter table tickets add column if not exists reply_to_email text;        -- where the answer goes (Reply-To beats From)
alter table tickets add column if not exists order_verified boolean not null default false;  -- sender's email matches the order
alter table tickets add column if not exists facts jsonb;                -- the order + membership facts shown beside the thread
alter table tickets add column if not exists draft_original text;        -- what the AI wrote, before any edit
alter table tickets add column if not exists draft_flags jsonb not null default '[]'::jsonb; -- what the code check found
alter table tickets add column if not exists draft_for_message uuid;
alter table tickets add column if not exists urgent boolean not null default false;
alter table tickets add column if not exists escalate_reason text;
alter table tickets add column if not exists skip_reason text;
alter table tickets add column if not exists resolution text check (resolution in ('ai_auto','ai_approved','you_edited','you_wrote','skipped'));
alter table tickets add column if not exists resolved_at timestamptz;
alter table tickets add column if not exists last_inbound_at timestamptz;
create index if not exists tickets_updated_idx on tickets (store_id, updated_at desc);

alter table messages add column if not exists reply_to text;
alter table messages add column if not exists from_name text;
alter table messages add column if not exists body_original text;        -- the email exactly as it arrived (web code and all)
alter table messages add column if not exists in_reply_to text;
alter table messages add column if not exists auto_kind text;            -- why it was skipped: auto_reply, bounce, no_reply...
alter table messages add column if not exists unchanged boolean;         -- sent exactly as the AI wrote it
create index if not exists messages_msgid_idx on messages (store_id, message_id_header);

alter table customers add column if not exists reign_customer_id text;
alter table playbook_examples add column if not exists customer_id uuid references customers(id) on delete cascade;
alter table playbook add column if not exists custom boolean not null default false;
alter table playbook add column if not exists auto_enabled_at timestamptz;

create table if not exists attachments (
  id uuid primary key default gen_random_uuid(),
  store_id uuid not null references stores(id) on delete cascade,
  message_id uuid not null references messages(id) on delete cascade,
  filename text not null,
  content_type text not null,
  size_bytes int not null,
  is_image boolean not null default false,
  storage_path text,                                -- null = too big or not allowed, only the name is kept
  created_at timestamptz not null default now()
);
create index if not exists attachments_message_idx on attachments (message_id);

-- ===================================================================================
-- 5. Job list: every saved email gets a job. Jobs retry. Nothing is silently dropped.
-- ===================================================================================
create table if not exists jobs (
  id uuid primary key default gen_random_uuid(),
  seq int generated always as identity,
  store_id uuid not null references stores(id) on delete cascade,
  kind text not null default 'draft' check (kind in ('draft')),
  ticket_id uuid not null references tickets(id) on delete cascade,
  message_id uuid not null references messages(id) on delete cascade,
  status text not null default 'queued' check (status in ('queued','running','waiting','done','stuck')),
  wait_reason text,                                 -- paused, no_ai_key, ai_limit
  attempts int not null default 0,
  max_attempts int not null default 5,
  run_after timestamptz not null default now(),
  locked_until timestamptz,
  last_error text,
  alerted boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (kind, message_id)
);
create index if not exists jobs_ready_idx on jobs (status, run_after);
create index if not exists jobs_store_idx on jobs (store_id, status);

-- Takes up to n jobs that are ready. Two workers can never take the same job.
create or replace function claim_jobs(n int, only_store uuid default null) returns setof jobs
language plpgsql as $$
begin
  -- a job whose worker died (lock ran out) with no tries left is stuck, not lost
  update jobs set status = 'stuck', last_error = coalesce(last_error, 'The worker stopped while handling this email.'), updated_at = now()
   where status = 'running' and locked_until < now() and attempts >= max_attempts
     and (only_store is null or store_id = only_store);
  return query
  update jobs j set status = 'running', attempts = j.attempts + 1, locked_until = now() + interval '3 minutes', updated_at = now()
   where j.id in (
     select id from jobs
      where ((status = 'queued' and run_after <= now()) or (status = 'running' and locked_until < now()))
        and (only_store is null or store_id = only_store)
      order by seq
      for update skip locked
      limit n)
  returning j.*;
end $$;

-- ===================================================================================
-- 6. Sending: one row per reply, with a one-time key so a reply can never go out twice
-- ===================================================================================
create table if not exists outbox (
  id uuid primary key default gen_random_uuid(),
  store_id uuid not null references stores(id) on delete cascade,
  ticket_id uuid not null references tickets(id) on delete cascade,
  send_key text not null unique,
  to_email text not null,
  subject text not null,
  body text not null,
  message_id_header text not null,
  status text not null default 'sending' check (status in ('sending','sent','failed','unknown')),
  sent_by text not null check (sent_by in ('ai','human')),
  provider_message_id text,
  error text,
  created_by uuid,
  created_at timestamptz not null default now(),
  sent_at timestamptz
);
create index if not exists outbox_ticket_idx on outbox (ticket_id);

-- ===================================================================================
-- 7. Actions per order + a log nobody can edit
-- ===================================================================================
alter table actions drop constraint if exists actions_status_check;
-- old "manual" rows were marked done the moment they were clicked. Put them back on the to-do list.
update actions set status = 'todo' where status = 'manual';
alter table actions add constraint actions_status_check check (status in ('todo','running','done','done_manual','failed','unknown'));
alter table actions alter column status set default 'todo';
alter table actions add column if not exists target_key text;           -- e.g. refund:ord_abc or cancel:sub_abc. One live action per target
alter table actions add column if not exists customer_id uuid references customers(id) on delete cascade;
alter table actions add column if not exists amount_cents int;
alter table actions add column if not exists currency text;
alter table actions add column if not exists idempotency_key uuid not null default gen_random_uuid();
alter table actions add column if not exists provider_ref text;         -- the proof: Reign refund id, etc.
alter table actions add column if not exists note text;
alter table actions add column if not exists confirmed_at timestamptz;
alter table actions add column if not exists updated_at timestamptz not null default now();
-- one action in progress per order or membership: a second click finds the first one instead of starting another
-- old to-dos belong to a customer too, so they show beside the right thread
update actions a set customer_id = t.customer_id from tickets t where a.ticket_id = t.id and a.customer_id is null;
-- deleting old emails must never delete the memory of a refund: the action stays, without its thread
alter table actions drop constraint if exists actions_ticket_id_fkey;
alter table actions add constraint actions_ticket_id_fkey foreign key (ticket_id) references tickets(id) on delete set null;
create index if not exists actions_customer_idx on actions (store_id, customer_id);
drop index if exists actions_one_live_per_target;
create unique index actions_one_live_per_target on actions (store_id, target_key)
  where target_key is not null and status in ('todo','running','unknown');

create table if not exists action_log (
  id uuid primary key default gen_random_uuid(),
  store_id uuid not null,
  action_id uuid,
  ticket_id uuid,
  event text not null,                              -- requested, sent_to_reign, confirmed, failed, unknown, ticked_off...
  detail jsonb not null default '{}'::jsonb,
  actor uuid,
  created_at timestamptz not null default now()
);
create index if not exists action_log_store_idx on action_log (store_id, created_at desc);
create or replace function action_log_locked() returns trigger language plpgsql as $$
begin raise exception 'The action log cannot be changed or deleted.'; end $$;
drop trigger if exists action_log_no_change on action_log;
create trigger action_log_no_change before update or delete on action_log for each row execute function action_log_locked();
drop trigger if exists action_log_no_truncate on action_log;
create trigger action_log_no_truncate before truncate on action_log for each statement execute function action_log_locked();

-- ===================================================================================
-- 8. AI cost, draft reviews (for auto-send), playbook history (for undo)
-- ===================================================================================
create table if not exists ai_usage (
  id uuid primary key default gen_random_uuid(),
  store_id uuid not null references stores(id) on delete cascade,
  ticket_id uuid references tickets(id) on delete set null,
  model text not null,
  input_tokens int not null default 0,
  output_tokens int not null default 0,
  cost_usd numeric not null default 0,
  created_at timestamptz not null default now()
);
create index if not exists ai_usage_store_idx on ai_usage (store_id, created_at);

create table if not exists draft_reviews (
  id uuid primary key default gen_random_uuid(),
  store_id uuid not null references stores(id) on delete cascade,
  ticket_id uuid references tickets(id) on delete set null,
  category text not null,
  outcome text not null check (outcome in ('unchanged','edited','skipped')),
  created_at timestamptz not null default now()
);
create index if not exists draft_reviews_idx on draft_reviews (store_id, category, created_at desc);

create table if not exists playbook_history (
  id uuid primary key default gen_random_uuid(),
  store_id uuid not null references stores(id) on delete cascade,
  playbook_id text not null,
  snapshot jsonb,                                   -- the row before the change. null = it did not exist yet
  changed_by uuid,
  created_at timestamptz not null default now()
);
create index if not exists playbook_history_idx on playbook_history (store_id, created_at desc);

alter table events drop constraint if exists events_type_check;
alter table events add constraint events_type_check check (type in ('received','ai','lookup','sent','escalated','draft','skipped','action','error','alert'));

-- ===================================================================================
-- 9. Real numbers (plain math, no AI)
-- ===================================================================================
drop view if exists support_stats;
create view support_stats with (security_invoker = true) as
select s.id as store_id,
  td.emails_today, td.customers_today,
  (select count(*) from tickets t where t.store_id = s.id and t.status = 'pending')::int as pending,
  (select count(*) from tickets t where t.store_id = s.id and t.status = 'escalated')::int as escalated,
  (select count(*) from tickets t where t.store_id = s.id and t.status = 'open')::int as processing,
  o.ai_auto_today, o.ai_approved_today, o.you_today, rt.skipped_today, rt.avg_response_sec,
  o.replies_30d,
  round(o.replies_30d * s.minutes_per_email / 60.0, 1) as hours_saved_30d,
  c.ai_cost_30d,
  round(o.replies_30d * s.minutes_per_email / 60.0 * s.rep_hourly_rate - c.ai_cost_30d, 2) as money_saved_30d,
  c.ai_cost_today, c.ai_cost_month,
  (select count(*) from actions a where a.store_id = s.id and a.type in ('refund','refund_last_charge') and a.status in ('done','done_manual') and coalesce(a.detail->>'sandbox', 'false') <> 'true' and a.confirmed_at >= now() - interval '30 days')::int as refunds_30d,
  (select coalesce(sum(a.amount_cents), 0) from actions a where a.store_id = s.id and a.type in ('refund','refund_last_charge') and a.status in ('done','done_manual') and coalesce(a.detail->>'sandbox', 'false') <> 'true' and a.confirmed_at >= now() - interval '30 days')::int as refund_cents_30d,
  (select count(*) from actions a where a.store_id = s.id and a.type = 'cancel_vip' and a.status in ('done','done_manual') and coalesce(a.detail->>'sandbox', 'false') <> 'true' and a.confirmed_at >= now() - interval '30 days')::int as vip_cancels_30d
from stores s
cross join lateral (select (date_trunc('day', now() at time zone s.timezone) at time zone s.timezone) as day_start) d
cross join lateral (
  select count(*)::int as emails_today, count(distinct t.customer_id)::int as customers_today
  from messages m join tickets t on t.id = m.ticket_id where m.store_id = s.id and m.direction = 'in' and m.auto_kind is null and m.created_at >= d.day_start
) td
cross join lateral (
  select (count(*) filter (where t.resolution = 'skipped'))::int as skipped_today,
         coalesce(avg(t.first_response_sec) filter (where t.resolution <> 'skipped'), 0)::int as avg_response_sec
  from tickets t where t.store_id = s.id and t.resolved_at >= d.day_start
) rt
cross join lateral (
  -- counted from the replies themselves, so a customer writing back does not take an earlier reply out of the numbers
  select count(*)::int as replies_30d,
         (count(*) filter (where m.sent_by = 'ai' and m.created_at >= d.day_start))::int as ai_auto_today,
         (count(*) filter (where m.sent_by = 'human' and m.unchanged and m.created_at >= d.day_start))::int as ai_approved_today,
         (count(*) filter (where m.sent_by = 'human' and m.unchanged is not true and m.created_at >= d.day_start))::int as you_today
  from messages m where m.store_id = s.id and m.direction = 'out' and m.created_at >= now() - interval '30 days'
) o
cross join lateral (
  select coalesce(round(sum(u.cost_usd) filter (where u.created_at >= now() - interval '30 days'), 2), 0) as ai_cost_30d,
         coalesce(round(sum(u.cost_usd) filter (where u.created_at >= d.day_start), 4), 0) as ai_cost_today,
         coalesce(round(sum(u.cost_usd) filter (where u.created_at >= date_trunc('month', now())), 2), 0) as ai_cost_month
  from ai_usage u where u.store_id = s.id
) c;

-- replies per day: sent by AI on its own / AI draft you approved / written or edited by you
drop view if exists daily_volume;
create view daily_volume with (security_invoker = true) as
select s.id as store_id, d::date as day,
  (count(m.id) filter (where m.sent_by = 'ai'))::int as automated,
  (count(m.id) filter (where m.sent_by = 'human' and m.unchanged))::int as approved,
  (count(m.id) filter (where m.sent_by = 'human' and m.unchanged is not true))::int as manual
from stores s
cross join lateral generate_series((now() at time zone s.timezone)::date - 13, (now() at time zone s.timezone)::date, interval '1 day') as d
left join messages m on m.store_id = s.id and m.direction = 'out' and (m.created_at at time zone s.timezone)::date = d::date
group by s.id, d
order by s.id, d;

-- one row per store and email type, last 30 days
create or replace view analytics_by_type with (security_invoker = true) as
select t.store_id, t.category,
  count(*)::int as emails,
  (count(*) filter (where t.resolution = 'ai_auto'))::int as ai_auto,
  (count(*) filter (where t.resolution = 'ai_approved'))::int as ai_approved,
  (count(*) filter (where t.resolution in ('you_edited','you_wrote')))::int as you,
  (count(*) filter (where t.resolution = 'skipped'))::int as skipped,
  coalesce(avg(t.first_response_sec) filter (where t.resolution is not null and t.resolution <> 'skipped'), 0)::int as avg_response_sec
from tickets t
where t.created_at >= now() - interval '30 days' and t.status <> 'skipped' and t.category is not null
group by t.store_id, t.category;

create or replace view analytics_by_product with (security_invoker = true) as
select t.store_id, t.product, count(*)::int as emails
from tickets t
where t.created_at >= now() - interval '30 days' and t.status <> 'skipped' and t.product is not null and t.product <> ''
group by t.store_id, t.product;

-- how ready each email type is for auto-send: last 50 reviewed drafts and how many went out unchanged
create or replace view auto_readiness with (security_invoker = true) as
select p.store_id, p.id as category,
  coalesce(r.reviewed, 0)::int as reviewed,
  coalesce(r.unchanged, 0)::int as unchanged
from playbook p
left join lateral (
  select count(*) as reviewed, count(*) filter (where x.outcome = 'unchanged') as unchanged
  from (select outcome from draft_reviews dr where dr.store_id = p.store_id and dr.category = p.id and dr.outcome <> 'skipped' order by dr.created_at desc limit 50) x
) r on true;

create or replace view health with (security_invoker = true) as
select s.id as store_id,
  (select max(c.last_ok_at) from mail_connections c where c.store_id = s.id and c.status <> 'disconnected') as last_mail_check,
  (select count(*) from mail_connections c where c.store_id = s.id and c.status = 'error')::int as mail_errors,
  (select count(*) from jobs j where j.store_id = s.id and j.status = 'stuck')::int as stuck_jobs,
  (select count(*) from jobs j where j.store_id = s.id and j.status = 'waiting')::int as waiting_jobs,
  (select count(*) from jobs j where j.store_id = s.id and j.status in ('queued','running'))::int as queued_jobs,
  (select count(*) from outbox o where o.store_id = s.id and o.status = 'unknown')::int as unsure_sends,
  (select count(*) from actions a where a.store_id = s.id and a.status = 'unknown')::int as unsure_actions,
  (select count(*) from events e where e.store_id = s.id and e.type = 'error' and e.created_at >= now() - interval '24 hours')::int as errors_24h
from stores s;

-- ===================================================================================
-- 10. Security: read-only for invited members with their second code. Everything else is closed.
--     All changes go through the edge functions, which check who is asking.
-- ===================================================================================
do $$ declare t text; p record; begin
  -- remove EVERY old rule on the app's tables (the wide-open team rule, the no-login testing rule, and any added by hand)
  for p in select tablename, policyname from pg_policies where schemaname = 'public' and policyname not in ('member_read', 'own_profile')
    and tablename in ('stores','store_secrets','store_credentials','store_members','invites','app_config','mail_connections','playbook_templates','playbook','playbook_examples','customers','tickets','messages','attachments','jobs','outbox','actions','action_log','ai_usage','draft_reviews','playbook_history','events','profiles') loop
    execute format('drop policy %I on %I', p.policyname, p.tablename);
  end loop;
  foreach t in array array['stores','playbook_templates','playbook','playbook_examples','customers','tickets','messages','actions','events','profiles'] loop
    execute format('drop policy if exists team_all on %I', t);
    execute format('drop policy if exists dev_anon on %I', t);
  end loop;
  -- every table that has a store_id: members of that store may read it
  foreach t in array array['playbook','playbook_examples','customers','tickets','messages','actions','events','attachments','jobs','outbox','action_log','ai_usage','draft_reviews','playbook_history','store_members','invites'] loop
    execute format('alter table %I enable row level security', t);
    execute format('drop policy if exists member_read on %I', t);
    execute format('create policy member_read on %I for select to authenticated using (is_member(store_id) and mfa_ok())', t);
    execute format('revoke all on %I from anon', t);
    execute format('revoke insert, update, delete, truncate on %I from authenticated', t);
    execute format('grant select on %I to authenticated', t);
  end loop;
end $$;

alter table stores enable row level security;
drop policy if exists member_read on stores;
create policy member_read on stores for select to authenticated using (is_member(id) and mfa_ok());
revoke all on stores from anon;
revoke insert, update, delete, truncate on stores from authenticated;

-- connections: members may read everything EXCEPT the encrypted secret and the cursor
alter table mail_connections enable row level security;
drop policy if exists member_read on mail_connections;
create policy member_read on mail_connections for select to authenticated using (is_member(store_id) and mfa_ok());
revoke all on mail_connections from anon, authenticated;
grant select (id, store_id, provider, email, status, config, start_at, last_checked_at, last_ok_at, last_error, created_at) on mail_connections to authenticated;

-- keys: RLS on, no policies, no privileges. The browser can never read them.
alter table store_credentials enable row level security;
revoke all on store_credentials from anon, authenticated;
alter table store_secrets enable row level security;
revoke all on store_secrets from anon, authenticated;
alter table app_config enable row level security;
revoke all on app_config from anon, authenticated;

alter table playbook_templates enable row level security;
drop policy if exists member_read on playbook_templates;
create policy member_read on playbook_templates for select to authenticated using (true);
revoke all on playbook_templates from anon;
revoke insert, update, delete, truncate on playbook_templates from authenticated;

alter table profiles enable row level security;
drop policy if exists own_profile on profiles;
create policy own_profile on profiles for select to authenticated using (id = auth.uid());
revoke all on profiles from anon;
revoke insert, update, delete, truncate on profiles from authenticated;

revoke all on support_stats, daily_volume, analytics_by_type, analytics_by_product, auto_readiness, health from anon;
grant select on support_stats, daily_volume, analytics_by_type, analytics_by_product, auto_readiness, health to authenticated;
revoke execute on function claim_jobs(int, uuid) from anon, authenticated, public;

-- The live feed only sends rows the reader is allowed to see (it follows the rules above).
do $$ begin
  alter publication supabase_realtime add table events;
exception when duplicate_object then null; when undefined_object then null; end $$;

-- ===================================================================================
-- 11. Private storage for photos customers send. Only the edge functions can read or write it.
-- ===================================================================================
do $$ begin
  insert into storage.buckets (id, name, public, file_size_limit) values ('support-attachments', 'support-attachments', false, 10485760) on conflict (id) do update set public = false;
exception when undefined_table then null; when invalid_schema_name then null; end $$;
