-- ⚠️ TESTING ONLY: lets the dashboard work WITHOUT logging in (CONFIG.REQUIRE_AUTH = false).
-- Anyone with your site URL + anon key could read customer emails while this is on.
-- Keep the GitHub repo/site private, and run supabase/dev_close_access.sql before real volume.
do $$ declare t text; begin
  foreach t in array array['app_settings','playbook','playbook_examples','customers','tickets','messages','actions','events'] loop
    execute format('drop policy if exists dev_anon on %I', t);
    execute format('create policy dev_anon on %I for all to anon using (true) with check (true)', t);
  end loop;
end $$;
