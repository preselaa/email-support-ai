-- The order and membership beside a thread are looked up again by themselves. Doing that must not move the thread to the top of the inbox.
alter table tickets add column if not exists facts_at timestamptz;
create or replace function touch_updated_at() returns trigger language plpgsql set search_path = public, pg_temp as $$
declare quiet text[] := array['facts','facts_at','order_verified','order_number','shopify_order_id','product','amount','tracking_url','updated_at'];
begin
  if new.facts_at is distinct from old.facts_at and (to_jsonb(new) - quiet) = (to_jsonb(old) - quiet) then new.updated_at = old.updated_at;
  else new.updated_at = now(); end if;
  return new;
end $$;
