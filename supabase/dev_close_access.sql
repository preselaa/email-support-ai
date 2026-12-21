-- Turns off no-login access. Run this, then set REQUIRE_AUTH: true in js/config.js.
do $$ declare t text; begin
  foreach t in array array['stores','playbook_templates','playbook','playbook_examples','customers','tickets','messages','actions','events'] loop
    execute format('drop policy if exists dev_anon on %I', t);
  end loop;
end $$;
