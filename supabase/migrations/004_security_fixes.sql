-- Support AI: lets logged-in members open their store, and clears the warnings from Supabase's own checks (Dec 30, 2026).
-- Run AFTER 003_settings_in_database.sql. Safe to run twice. Changes no data.
-- Ran 001 or 002 again? Run this one again too: they write the functions fresh, without the fixed search_path.

-- 0. Login fix. New Supabase projects don't let logged-in people read a new table unless it is said here.
--    "stores" was missed in 002, so after login the app showed "permission denied for table stores".
--    The rule from 002 still decides WHICH rows: only stores you are a member of, and only with your second code.
grant select on public.stores to authenticated;

-- 1. Fixed search_path. These four functions always look for their tables in "public", whoever calls them.
--    pg_temp goes last, so a temporary table with the same name can never be picked up instead.
alter function public.claim_jobs(int, uuid)      set search_path = public, pg_temp;   -- the every-minute check takes work with this
alter function public.action_log_locked()        set search_path = public, pg_temp;   -- keeps the action log unchangeable
alter function public.seed_store_playbook()      set search_path = public, pg_temp;   -- gives a new store its playbook
alter function public.touch_updated_at()         set search_path = public, pg_temp;   -- stamps the time on a changed ticket

-- 2. These two can no longer be run without logging in.
--    Logged-in people MUST keep them: the read rule on every table asks both. Without them nobody could see anything after login.
revoke execute on function public.is_member(uuid) from public, anon;
grant  execute on function public.is_member(uuid) to authenticated, service_role;
revoke execute on function public.mfa_ok()        from public, anon;
grant  execute on function public.mfa_ok()        to authenticated, service_role;

-- 3. The same rule as before (you only see your own profile), but the login is looked up once instead of once per row.
alter policy own_profile on public.profiles using (id = (select auth.uid()));

-- Left alone on purpose (see DECISIONS.md, "Supabase's security and performance checks"):
--   * app_config, store_credentials and store_secrets have no rules: that IS the lock. Only the server part can read them.
--   * pg_net stays registered in "public". It can't be moved, only deleted and made again.
