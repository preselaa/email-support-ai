-- Support AI: teach the AI in plain words, the weekly spot check, and customer ratings (Jan 1, 2027).
-- Run AFTER 004_security_fixes.sql. Safe to run twice. Deletes nothing.

-- 1. Lessons: what the owner told the AI, in the owner's own words. No category = counts for every email.
create table if not exists lessons (
  id uuid primary key default gen_random_uuid(),
  store_id uuid not null references stores(id) on delete cascade,
  category text,
  text text not null check (length(text) between 3 and 1000),
  created_by uuid,
  created_at timestamptz not null default now(),
  foreign key (store_id, category) references playbook(store_id, id) on delete cascade
);
create index if not exists lessons_store_idx on lessons (store_id, created_at);

-- 2. Weekly spot check: a few sent replies, picked at random, for the owner to look at again.
create table if not exists spot_checks (
  id uuid primary key default gen_random_uuid(),
  store_id uuid not null references stores(id) on delete cascade,
  ticket_id uuid not null references tickets(id) on delete cascade,
  message_id uuid not null unique references messages(id) on delete cascade,
  week date not null,
  verdict text check (verdict in ('good','bad')),
  checked_at timestamptz,
  created_at timestamptz not null default now()
);
create index if not exists spot_checks_store_idx on spot_checks (store_id, week desc);

-- 3. Customer ratings (off until the owner switches them on), and "the owner had to tell the AI what to do".
alter table stores add column if not exists csat_on boolean not null default false;
alter table tickets add column if not exists csat text check (csat in ('good','bad'));
alter table tickets add column if not exists csat_at timestamptz;
alter table tickets add column if not exists coached boolean not null default false;

-- 4. Same lock as every other table: members may read, only the server part may write.
do $$ declare t text; begin
  foreach t in array array['lessons','spot_checks'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('drop policy if exists member_read on public.%I', t);
    execute format('create policy member_read on public.%I for select to authenticated using (is_member(store_id) and mfa_ok())', t);
    execute format('revoke all on public.%I from anon', t);
    execute format('revoke insert, update, delete, truncate on public.%I from authenticated', t);
    execute format('grant select on public.%I to authenticated', t);
  end loop;
end $$;

create or replace view quality with (security_invoker = true) as
select s.id as store_id,
  (select count(*) from tickets t where t.store_id = s.id and t.csat = 'good' and t.csat_at >= now() - interval '30 days')::int as csat_good_30d,
  (select count(*) from tickets t where t.store_id = s.id and t.csat = 'bad' and t.csat_at >= now() - interval '30 days')::int as csat_bad_30d,
  (select count(*) from spot_checks c where c.store_id = s.id and c.verdict = 'good' and c.checked_at >= now() - interval '30 days')::int as spot_good_30d,
  (select count(*) from spot_checks c where c.store_id = s.id and c.verdict = 'bad' and c.checked_at >= now() - interval '30 days')::int as spot_bad_30d
from stores s;
revoke all on quality from anon;
grant select on quality to authenticated;
