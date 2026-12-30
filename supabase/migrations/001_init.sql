-- Support AI: full multi-store schema.
-- Run in Supabase: SQL Editor → paste → Run (or `supabase db push`).
-- One database serves many stores. Every row belongs to a store (store_id).

create extension if not exists pgcrypto;

-- ===== Stores =====
create table if not exists stores (
  id uuid primary key default gen_random_uuid(),
  slug text unique not null,
  name text not null,
  support_email text not null,
  shopify_domain text,                              -- must be the *.myshopify.com address
  color text not null default '#3b82f6',
  timezone text not null default 'America/Los_Angeles',
  signature text not null default 'Support',
  tone text not null default 'Friendly & short',
  escalate_phone text,
  rep_hourly_rate numeric not null default 17,      -- for money saved
  minutes_per_email numeric not null default 4,
  ai_cost_per_email numeric not null default 0.01,
  paused boolean not null default false,            -- AI stops drafting/sending; emails still get saved
  active boolean not null default true,             -- inactive stores are skipped by the worker
  last_sync timestamptz not null default now(),     -- worker only reads mail that arrives after this
  last_error text,
  created_at timestamptz not null default now()
);

-- API keys live here, NOT in stores. RLS is on with no policies, so the browser can never read them.
-- Only the edge functions (service role) can.
create table if not exists store_secrets (
  store_id uuid primary key references stores(id) on delete cascade,
  atomic_mail_api_key text,
  shopify_client_id text,
  shopify_client_secret text,
  shopify_admin_token text,          -- only for older "legacy custom apps"
  anthropic_api_key text,            -- optional; blank = shared ANTHROPIC_API_KEY secret
  reign_api_url text,
  reign_api_key text,
  updated_at timestamptz not null default now()
);

-- ===== Playbook =====
-- Templates are copied to every new store automatically, then edited per store.
create table if not exists playbook_templates (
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

insert into playbook_templates (id, sort, name, icon, color, mode, action_type, action_label, rule, example) values
('tracking',1,'Where is my order','truck','#3b82f6','draft',null,null,
 'Look up the order and tracking. Give the status, tracking link and ETA. Use this store''s shipping times.',
 E'Hi {first_name},\n\nGreat news, your order #{order} is on its way! It''s currently {status}.\n\nTrack it here: {tracking_url}\n\n{signature}'),
('cancel_vip',2,'Cancel membership','crown','#a855f7','draft','cancel_vip','Cancel membership',
 'They asked to cancel. Cancel, confirm, say there will be no further recurring charges. No retention questions, no "why are you leaving", and do not bring up refunds they did not ask for. (Turn this type off if the store has no membership.)',
 E'Hi {first_name},\n\nOf course. I''ve cancelled your membership as requested, and there will be no further recurring charges.\n\nSorry to see you go, and if you ever need anything else, just reply here.\n\n{signature}'),
('unknown_charge',3,'What is this charge','credit-card','#f59e0b','draft',null,null,
 'They only asked what a charge is. EXPLAIN it, do not cancel and do not refund (they did not ask). Say what the charge is (the membership, the amount, the date) using only what the order data shows. Mention the 10-day trial and the membership emails only if the data confirms them. End by offering to cancel right away if they want that.',
 E'Hi {first_name},\n\nThank you for reaching out. I understand why an unexpected charge would be concerning.\n\nI''ve reviewed your account and the {amount} charge on {date} is for your membership, which was joined with your original order. {trial_line}\n\nIf you''d rather not continue, just tell me and I''ll cancel it right away so there are no further charges.\n\n{signature}'),
('never_signed_up',4,'"I never signed up"','user-x','#f59e0b','draft',null,null,
 'Calm, no defensiveness, no accusing them. State only what the records verify: when the membership was added and what was sent. Never claim an email, trial or sign-up that the data does not show. Do not cancel or refund unless they ask. Offer to cancel immediately. If the records do NOT show a clear sign-up, say so honestly and escalate to the owner.',
 E'Hi {first_name},\n\nThank you for reaching out, and I understand your concern. I''ve reviewed your account to clarify what happened.\n\n{verified_details}\n\nIf you don''t want to remain a member, I can cancel it right now so there are no further charges.\n\n{signature}'),
('multi_refund',5,'Refund my previous charges','banknote','#06b6d4','draft','refund_last_charge','Cancel membership + refund last charge',
 'They want several past charges back. Cancel the membership, then as a goodwill gesture refund only the most recent charge and explain earlier billing cycles have passed. Do not just say no. If they email again and push, escalate to the owner with a suggested larger or partial goodwill refund. Never argue the same defence a third time.',
 E'Hi {first_name},\n\nThank you for reaching out. I''ve reviewed your account and these payments relate to your membership.\n\nYour membership is now cancelled, so there will be no further charges. The earlier billing cycles have already passed, but as a gesture of goodwill I''m refunding your most recent payment of {amount}. It should appear in 3–5 business days, depending on your bank.\n\n{signature}'),
('refund',6,'Refund / return','rotate-ccw','#06b6d4','draft','refund','Refund order in Shopify',
 'Follow this store''s refund policy. Be kind and quick.',
 E'Hi {first_name},\n\nNo problem. I''ve refunded {amount} to your original payment method. It should show in 5–10 business days.\n\n{signature}'),
('damaged',7,'Damaged / wrong item','package-x','#ef4444','draft','replacement','Send free replacement',
 'Apologize, ask for a photo, offer a free replacement or full refund.',
 E'Hi {first_name},\n\nSo sorry about that! Could you send a quick photo? Then we''ll send a free replacement or a full refund, your choice.\n\n{signature}'),
('product_q',8,'Product question','help-circle','#22c55e','draft',null,null,
 'Answer from the product page and FAQ only. Never make up specs.',
 E'Hi {first_name},\n\nGreat question! {answer}\n\n{signature}'),
('chargeback',9,'Chargeback / bank / fraud threat','shield-alert','#ef4444','human','refund','Cancel + refund to stop dispute',
 'They say they will contact their bank, file a chargeback or call it fraud, or they have emailed three or more times. Always goes to the owner. Suggested reply: cancel the membership and refund immediately as a goodwill gesture, short and professional. No long re-explaining, no admitting fraud, no begging.',
 E'Hi {first_name},\n\nThank you for reaching out. I''ve reviewed your account and understand you''d like this resolved right away.\n\nI''ve cancelled your membership so there will be no further charges, and as a gesture of goodwill I''ve processed a refund to your original payment method. Please allow 3–5 business days for it to appear.\n\n{signature}'),
('address',10,'Change address','map-pin','#3b82f6','draft','update_address','Update shipping address in Shopify',
 'If not shipped, update the address. If shipped, explain and give tracking.',
 E'Hi {first_name},\n\nDone! I''ve updated your shipping address.\n\n{signature}')
on conflict (id) do nothing;

create table if not exists playbook (
  store_id uuid not null references stores(id) on delete cascade,
  id text not null,
  sort int not null default 0,
  name text not null,
  icon text not null default 'tag',
  color text not null default '#3b82f6',
  mode text not null default 'draft' check (mode in ('auto','draft','human')),
  rule text not null default '',
  example text not null default '',
  action_type text check (action_type in ('cancel_vip','refund','refund_last_charge','replacement','update_address')),
  action_label text,
  primary key (store_id, id)
);

create or replace function seed_store_playbook() returns trigger language plpgsql as $$
begin
  insert into playbook (store_id, id, sort, name, icon, color, mode, rule, example, action_type, action_label)
  select new.id, id, sort, name, icon, color, mode, rule, replace(example, '{signature}', new.signature), action_type, action_label
  from playbook_templates;
  return new;
end $$;
drop trigger if exists stores_seed_playbook on stores;
create trigger stores_seed_playbook after insert on stores for each row execute function seed_store_playbook();

-- Your approved replies become examples the AI copies
create table if not exists playbook_examples (
  id uuid primary key default gen_random_uuid(),
  store_id uuid not null references stores(id) on delete cascade,
  category text,
  customer_text text not null,
  reply_text text not null,
  created_at timestamptz not null default now(),
  foreign key (store_id, category) references playbook(store_id, id) on delete cascade
);

-- ===== Customers, tickets (threads), messages =====
create table if not exists customers (
  id uuid primary key default gen_random_uuid(),
  store_id uuid not null references stores(id) on delete cascade,
  email text not null,
  name text,
  shopify_customer_id text,
  created_at timestamptz not null default now(),
  unique (store_id, email)
);

create table if not exists tickets (
  id uuid primary key default gen_random_uuid(),
  store_id uuid not null references stores(id) on delete cascade,
  customer_id uuid references customers(id) on delete cascade,
  jmap_thread_id text,
  subject text,
  category text,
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
  updated_at timestamptz not null default now(),
  unique (store_id, jmap_thread_id),
  foreign key (store_id, category) references playbook(store_id, id)
);
create index if not exists tickets_created_idx on tickets (store_id, created_at desc);
create index if not exists tickets_status_idx on tickets (store_id, status);
create index if not exists tickets_customer_idx on tickets (customer_id);

create table if not exists messages (
  id uuid primary key default gen_random_uuid(),
  store_id uuid not null references stores(id) on delete cascade,
  ticket_id uuid references tickets(id) on delete cascade,
  direction text not null check (direction in ('in','out')),
  sent_by text not null check (sent_by in ('customer','ai','human')),
  from_email text,
  subject text,
  body text not null,
  jmap_email_id text,
  message_id_header text,
  created_at timestamptz not null default now(),
  unique (store_id, jmap_email_id)
);
create index if not exists messages_ticket_idx on messages (ticket_id, created_at);
create index if not exists messages_store_idx on messages (store_id, created_at);

-- Every action you click (refund, cancel, etc.) is logged
create table if not exists actions (
  id uuid primary key default gen_random_uuid(),
  store_id uuid not null references stores(id) on delete cascade,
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
  store_id uuid not null references stores(id) on delete cascade,
  ticket_id uuid references tickets(id) on delete cascade,
  type text not null check (type in ('received','ai','lookup','sent','escalated','draft')),
  title text not null,
  sub text,
  created_at timestamptz not null default now()
);
create index if not exists events_created_idx on events (store_id, created_at desc);

-- Team profiles (filled when someone signs up)
create table if not exists profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  email text,
  role text not null default 'agent' check (role in ('owner','agent')),
  created_at timestamptz not null default now()
);
-- Everything marked "first time only" is skipped once 002_safe_launch.sql has run, because 002 replaces it with something safer.
-- So this file can be run again by mistake (or by an automatic deploy) without opening anything.
do $first$ begin if to_regclass('public.store_members') is null then      -- first time only
  execute $x$
create or replace function handle_new_user() returns trigger language plpgsql security definer set search_path = public as $$
begin insert into profiles (id, email) values (new.id, new.email) on conflict do nothing; return new; end $$;
drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created after insert on auth.users for each row execute function handle_new_user();
  $x$;
end if; end $first$;

create or replace function touch_updated_at() returns trigger language plpgsql as $$ begin new.updated_at = now(); return new; end $$;
drop trigger if exists tickets_touch on tickets;
create trigger tickets_touch before update on tickets for each row execute function touch_updated_at();

-- ===== Stats (real numbers, plain math, no AI), one row per store =====
do $first$ begin if to_regclass('public.store_members') is null then      -- first time only
  execute $x$
create or replace view support_stats with (security_invoker = true) as
select s.id as store_id,
  td.emails_today, td.resolved_today, td.customers_today, td.avg_response_sec,
  (select count(*) from tickets t where t.store_id = s.id and t.status = 'pending')::int as pending,
  (select count(*) from tickets t where t.store_id = s.id and t.status = 'escalated')::int as escalated,
  o.replies_30d,
  round(o.replies_30d * s.minutes_per_email / 60.0, 1) as hours_saved_30d,
  round(o.replies_30d * s.ai_cost_per_email, 2) as ai_cost_30d,
  round(o.replies_30d * s.minutes_per_email / 60.0 * s.rep_hourly_rate - o.replies_30d * s.ai_cost_per_email, 2) as money_saved_30d,
  (select count(*) from actions a where a.store_id = s.id and a.type in ('refund','refund_last_charge') and a.created_at >= now() - interval '30 days')::int as refunds_30d,
  (select count(*) from actions a where a.store_id = s.id and a.type = 'cancel_vip' and a.created_at >= now() - interval '30 days')::int as vip_cancels_30d
from stores s
cross join lateral (
  select count(*)::int as emails_today,
         (count(*) filter (where t.status = 'resolved'))::int as resolved_today,
         count(distinct t.customer_id)::int as customers_today,
         coalesce(avg(t.first_response_sec), 0)::int as avg_response_sec
  from tickets t
  where t.store_id = s.id and t.created_at >= (date_trunc('day', now() at time zone s.timezone) at time zone s.timezone)
) td
cross join lateral (
  select count(*)::int as replies_30d from messages m
  where m.store_id = s.id and m.direction = 'out' and m.created_at >= now() - interval '30 days'
) o;

create or replace view daily_volume with (security_invoker = true) as
select s.id as store_id, d::date as day,
  (count(m.id) filter (where m.sent_by = 'ai'))::int as automated,
  (count(m.id) filter (where m.sent_by = 'human'))::int as manual
from stores s
cross join lateral generate_series((now() at time zone s.timezone)::date - 13, (now() at time zone s.timezone)::date, interval '1 day') as d
left join messages m on m.store_id = s.id and m.direction = 'out' and (m.created_at at time zone s.timezone)::date = d::date
group by s.id, d
order by s.id, d;
  $x$;
end if; end $first$;

-- ===== Security =====
-- Logged-in team members can do everything (later we can limit people to certain stores).
-- The edge functions use the service role key and bypass RLS.
do $$ declare t text; begin
  if to_regclass('public.store_members') is not null then return; end if;      -- first time only
  foreach t in array array['stores','playbook_templates','playbook','playbook_examples','customers','tickets','messages','actions','events','profiles'] loop
    execute format('alter table %I enable row level security', t);
    execute format('drop policy if exists team_all on %I', t);
    execute format('create policy team_all on %I for all to authenticated using (true) with check (true)', t);
  end loop;
end $$;

-- Secrets: RLS on, NO policies, and no table privileges for the browser roles.
alter table store_secrets enable row level security;
revoke all on store_secrets from anon, authenticated;

-- Realtime for the live feed
do $$ begin
  alter publication supabase_realtime add table events;
exception when duplicate_object then null; when undefined_object then null; end $$;

-- ===== First store (edit or delete in the dashboard later) =====
do $$ declare sid uuid; begin
  insert into stores (slug, name, support_email, shopify_domain, signature)
  values ('presela', 'Presela', 'support@presela.com', 'jz0znt-h1.myshopify.com', 'Presela Support')
  on conflict (slug) do nothing returning id into sid;
  if sid is not null then
    update playbook set rule = 'Look up the order and tracking. Give the status, tracking link and ETA. Ships within 24 hours, delivery 3–5 business days.' where store_id = sid and id = 'tracking';
    update playbook set rule = '30-day money back guarantee. Be kind and quick.' where store_id = sid and id = 'refund';
    update playbook set name = 'Cancel VIP', action_label = 'Cancel VIP membership in Reign' where store_id = sid and id = 'cancel_vip';
  end if;
end $$;
