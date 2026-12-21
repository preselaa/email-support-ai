-- Presela Support AI: full schema
-- Run in Supabase: SQL Editor → paste → Run (or `supabase db push`).

create extension if not exists pgcrypto;

-- ===== Settings (one row) =====
create table if not exists app_settings (
  id int primary key default 1 check (id = 1),
  paused boolean not null default false,          -- AI stops drafting/sending; emails still get saved
  rep_hourly_rate numeric not null default 17,    -- for money saved
  minutes_per_email numeric not null default 4,   -- how long a human takes per reply
  ai_cost_per_email numeric not null default 0.01,
  signature text not null default 'Presela Support',
  tone text not null default 'Friendly & short',
  escalate_phone text,
  support_email text not null default 'support@presela.com',
  last_sync timestamptz not null default now() - interval '1 day',
  updated_at timestamptz not null default now()
);
insert into app_settings (id) values (1) on conflict do nothing;

-- ===== Playbook: one row per email type =====
create table if not exists playbook (
  id text primary key,
  sort int not null default 0,
  name text not null,
  icon text not null default 'tag',
  color text not null default '#3b82f6',
  mode text not null default 'draft' check (mode in ('auto','draft','human')),
  rule text not null default '',
  example text not null default '',
  action_type text check (action_type in ('cancel_vip','refund','refund_last_charge','replacement','update_address')),
  action_label text
);

insert into playbook (id, sort, name, icon, color, mode, action_type, action_label, rule, example) values
('tracking',1,'Where is my order','truck','#3b82f6','draft',null,null,
 'Look up the order and tracking. Give the status, tracking link and ETA. Ships within 24 hours, delivery 3–5 business days.',
 E'Hi {first_name},\n\nGreat news, your order #{order} is on its way! It''s currently {status}.\n\nTrack it here: {tracking_url}\n\nPresela Support'),
('cancel_vip',2,'Cancel VIP','crown','#a855f7','draft','cancel_vip','Cancel VIP membership in Reign',
 'Confirm the cancel. No retention offers. Say no more charges will happen. Never stall.',
 E'Hi {first_name},\n\nYour VIP membership has been cancelled. You won''t be charged again.\n\nPresela Support'),
('unknown_charge',3,'What is this charge','credit-card','#f59e0b','draft','refund_last_charge','Cancel VIP + refund last charge',
 'Explain the charge (order or VIP membership) with date and amount. Offer to cancel VIP.',
 E'Hi {first_name},\n\nThat charge is for your VIP membership. I''ve cancelled it and refunded the last charge.\n\nPresela Support'),
('refund',4,'Refund / return','rotate-ccw','#06b6d4','draft','refund','Refund order in Shopify',
 '30-day money back guarantee. Be kind and quick.',
 E'Hi {first_name},\n\nNo problem. I''ve refunded {amount} to your original payment method. It should show in 5–10 business days.\n\nPresela Support'),
('damaged',5,'Damaged / wrong item','package-x','#ef4444','draft','replacement','Send free replacement',
 'Apologize, ask for a photo, offer a free replacement or full refund.',
 E'Hi {first_name},\n\nSo sorry about that! Could you send a quick photo? Then we''ll send a free replacement or a full refund, your choice.\n\nPresela Support'),
('product_q',6,'Product question','help-circle','#22c55e','draft',null,null,
 'Answer from the product page and FAQ only. Never make up specs.',
 E'Hi {first_name},\n\nGreat question! {answer}\n\nPresela Support'),
('chargeback',7,'Chargeback threat','shield-alert','#ef4444','human','refund','Full refund to stop dispute',
 'Always goes to a human. Offer an immediate refund so they don''t go to the bank.',
 E'Hi {first_name},\n\nI''m sorry for the trouble. I''ve issued a full refund of {amount} so you don''t need to contact your bank.\n\nPresela Support'),
('address',8,'Change address','map-pin','#3b82f6','draft','update_address','Update shipping address in Shopify',
 'If not shipped, update the address. If shipped, explain and give tracking.',
 E'Hi {first_name},\n\nDone! I''ve updated your shipping address.\n\nPresela Support')
on conflict (id) do nothing;

-- Your approved replies become examples the AI copies
create table if not exists playbook_examples (
  id uuid primary key default gen_random_uuid(),
  category text references playbook(id) on delete cascade,
  customer_text text not null,
  reply_text text not null,
  created_at timestamptz not null default now()
);

-- ===== Customers, tickets (threads), messages =====
create table if not exists customers (
  id uuid primary key default gen_random_uuid(),
  email text unique not null,
  name text,
  shopify_customer_id text,
  created_at timestamptz not null default now()
);

create table if not exists tickets (
  id uuid primary key default gen_random_uuid(),
  customer_id uuid references customers(id) on delete cascade,
  jmap_thread_id text unique,
  subject text,
  category text references playbook(id),
  status text not null default 'open' check (status in ('open','pending','escalated','resolved')),
  sentiment text default 'neutral',
  confidence numeric,
  order_number text,
  shopify_order_id text,
  product text,
  amount numeric,
  tracking_url text,
  ai_draft text,
  suggested_action text,
  action_done boolean not null default false,
  first_response_sec int,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists tickets_created_idx on tickets (created_at desc);
create index if not exists tickets_status_idx on tickets (status);
create index if not exists tickets_customer_idx on tickets (customer_id);

create table if not exists messages (
  id uuid primary key default gen_random_uuid(),
  ticket_id uuid references tickets(id) on delete cascade,
  direction text not null check (direction in ('in','out')),
  sent_by text not null check (sent_by in ('customer','ai','human')),
  from_email text,
  subject text,
  body text not null,
  jmap_email_id text unique,
  message_id_header text,
  created_at timestamptz not null default now()
);
create index if not exists messages_ticket_idx on messages (ticket_id, created_at);

-- Every action you click (refund, cancel, etc.) is logged
create table if not exists actions (
  id uuid primary key default gen_random_uuid(),
  ticket_id uuid references tickets(id) on delete cascade,
  type text not null,
  status text not null default 'done' check (status in ('done','failed','manual')),
  detail jsonb,
  done_by uuid references auth.users(id),
  created_at timestamptz not null default now()
);

-- Live feed
create table if not exists events (
  id bigint generated always as identity primary key,
  ticket_id uuid references tickets(id) on delete cascade,
  type text not null check (type in ('received','ai','lookup','sent','escalated','draft')),
  title text not null,
  sub text,
  created_at timestamptz not null default now()
);
create index if not exists events_created_idx on events (created_at desc);

-- Team profiles (filled when someone signs up)
create table if not exists profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  email text,
  role text not null default 'agent' check (role in ('owner','agent')),
  created_at timestamptz not null default now()
);
create or replace function handle_new_user() returns trigger language plpgsql security definer set search_path = public as $$
begin insert into profiles (id, email) values (new.id, new.email) on conflict do nothing; return new; end $$;
drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created after insert on auth.users for each row execute function handle_new_user();

create or replace function touch_updated_at() returns trigger language plpgsql as $$ begin new.updated_at = now(); return new; end $$;
drop trigger if exists tickets_touch on tickets;
create trigger tickets_touch before update on tickets for each row execute function touch_updated_at();

-- ===== Stats (real numbers, plain math, no AI) =====
create or replace view support_stats with (security_invoker = true) as
with s as (select * from app_settings where id = 1),
today as (select * from tickets where created_at >= date_trunc('day', now() at time zone 'America/Los_Angeles') at time zone 'America/Los_Angeles'),
out30 as (select count(*)::int n from messages where direction = 'out' and created_at >= now() - interval '30 days')
select
  (select count(*) from today)::int as emails_today,
  (select count(*) from today where status = 'resolved')::int as resolved_today,
  (select count(*) from tickets where status = 'pending')::int as pending,
  (select count(*) from tickets where status = 'escalated')::int as escalated,
  (select count(distinct customer_id) from today)::int as customers_today,
  coalesce((select avg(first_response_sec) from today), 0)::int as avg_response_sec,
  out30.n as replies_30d,
  round(out30.n * s.minutes_per_email / 60.0, 1) as hours_saved_30d,
  round(out30.n * s.ai_cost_per_email, 2) as ai_cost_30d,
  round(out30.n * s.minutes_per_email / 60.0 * s.rep_hourly_rate - out30.n * s.ai_cost_per_email, 2) as money_saved_30d,
  (select count(*) from actions where type in ('refund','refund_last_charge') and created_at >= now() - interval '30 days')::int as refunds_30d,
  (select count(*) from actions where type = 'cancel_vip' and created_at >= now() - interval '30 days')::int as vip_cancels_30d
from s, out30;

create or replace view daily_volume with (security_invoker = true) as
select d::date as day,
  count(m.id) filter (where m.sent_by = 'ai')::int as automated,
  count(m.id) filter (where m.sent_by = 'human')::int as manual
from generate_series((now() at time zone 'America/Los_Angeles')::date - 13, (now() at time zone 'America/Los_Angeles')::date, interval '1 day') d
left join messages m on m.direction = 'out' and (m.created_at at time zone 'America/Los_Angeles')::date = d::date
group by d order by d;

-- ===== Security =====
-- Logged-in team members can do everything. The worker uses the service role key and bypasses RLS.
do $$ declare t text; begin
  foreach t in array array['app_settings','playbook','playbook_examples','customers','tickets','messages','actions','events','profiles'] loop
    execute format('alter table %I enable row level security', t);
    execute format('drop policy if exists team_all on %I', t);
    execute format('create policy team_all on %I for all to authenticated using (true) with check (true)', t);
  end loop;
end $$;

-- Realtime for the live feed
do $$ begin
  alter publication supabase_realtime add table events;
exception when duplicate_object then null; when undefined_object then null; end $$;
