-- Runs the email worker every minute. Run AFTER deploying functions.
-- Replace YOUR-PROJECT-REF and YOUR-SERVICE-ROLE-KEY (Project Settings → API).
create extension if not exists pg_cron;
create extension if not exists pg_net;

select cron.unschedule('process-inbox') where exists (select 1 from cron.job where jobname = 'process-inbox');
select cron.schedule('process-inbox', '* * * * *', $$
  select net.http_post(
    url := 'https://YOUR-PROJECT-REF.supabase.co/functions/v1/process-inbox',
    headers := '{"Content-Type":"application/json","Authorization":"Bearer YOUR-SERVICE-ROLE-KEY"}'::jsonb,
    body := '{}'::jsonb
  );
$$);
