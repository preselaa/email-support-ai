-- Support AI: settings kept in the database, so nobody has to make up or type secrets by hand.
-- Run AFTER 002_safe_launch.sql. Safe to run twice.
--
--   * Two long random secrets are made HERE, inside Supabase Vault (encrypted). They are never shown to anyone.
--       support_ai_keys_encryption_key  locks every saved key (Shopify, Reign, AI, inbox passwords)
--       support_ai_worker_secret        lets the every-minute schedule call the email worker
--   * The owner's login email and the dashboard's address are plain settings in app_config.
--
-- NEVER delete support_ai_keys_encryption_key from the Vault. Every saved key would have to be entered again.
-- (A function secret with the same job, KEYS_ENCRYPTION_KEY, still works and wins if it is set.)

alter table app_config add column if not exists owner_email text;   -- this login becomes owner of stores that have no owner
alter table app_config add column if not exists app_url text;       -- where the dashboard lives
alter table app_config drop constraint if exists app_config_owner_email_lower;
alter table app_config add constraint app_config_owner_email_lower check (owner_email = lower(owner_email));

do $$ begin
  if not exists (select 1 from vault.secrets where name = 'support_ai_keys_encryption_key') then
    perform vault.create_secret(replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', ''), 'support_ai_keys_encryption_key', 'Support AI: locks all saved keys. Never delete.');
  end if;
  if not exists (select 1 from vault.secrets where name = 'support_ai_worker_secret') then
    perform vault.create_secret(replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', ''), 'support_ai_worker_secret', 'Support AI: lets the schedule call the email worker.');
  end if;
exception when undefined_table or invalid_schema_name or undefined_function then
  raise notice 'Supabase Vault is not available here. Set KEYS_ENCRYPTION_KEY and WORKER_SECRET as function secrets instead.';
end $$;
