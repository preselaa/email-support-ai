-- Runs the email worker every minute. Run this ONCE, after deploying the functions (SETUP.md, step 5).
-- The worker's secret is kept in Supabase Vault (encrypted), NOT written into the schedule.
-- (The old version of this file put the setup password in plain text inside the schedule. That is fixed here.)
--
-- Before running: replace the two placeholders below.
--   YOUR-PROJECT-REF  = the first part of your Supabase address (https://YOUR-PROJECT-REF.supabase.co)
--   YOUR-WORKER-SECRET = the same long random text you set as the WORKER_SECRET function secret
create extension if not exists pg_cron;
create extension if not exists pg_net;

-- 1. store the two values in the Vault (safe to run again: it updates them)
do $$
declare ref text := 'YOUR-PROJECT-REF'; secret text := 'YOUR-WORKER-SECRET';
begin
  if ref like 'YOUR-%' or secret like 'YOUR-%' then raise exception 'Replace YOUR-PROJECT-REF and YOUR-WORKER-SECRET at the top of this script first.'; end if;
  if length(secret) < 24 then raise exception 'The worker secret must be at least 24 characters.'; end if;
  if exists (select 1 from vault.secrets where name = 'support_ai_worker_secret') then
    perform vault.update_secret((select id from vault.secrets where name = 'support_ai_worker_secret'), secret);
  else perform vault.create_secret(secret, 'support_ai_worker_secret'); end if;
  if exists (select 1 from vault.secrets where name = 'support_ai_project_ref') then
    perform vault.update_secret((select id from vault.secrets where name = 'support_ai_project_ref'), ref);
  else perform vault.create_secret(ref, 'support_ai_project_ref'); end if;
end $$;

-- 2. the schedule itself contains no secret: it reads them from the Vault each time it runs
select cron.unschedule('process-inbox') where exists (select 1 from cron.job where jobname = 'process-inbox');
select cron.schedule('process-inbox', '* * * * *', $$
  select net.http_post(
    url := 'https://' || (select decrypted_secret from vault.decrypted_secrets where name = 'support_ai_project_ref') || '.supabase.co/functions/v1/process-inbox',
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-worker-secret', (select decrypted_secret from vault.decrypted_secrets where name = 'support_ai_worker_secret')),
    body := '{}'::jsonb,
    timeout_milliseconds := 55000
  );
$$);

-- To stop the worker:  select cron.unschedule('process-inbox');
