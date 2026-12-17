-- base-sync every 5 minutes (stock and prices to Base.com, Allegro orders in). It does nothing until an admin switches the
-- connection on (base_settings.enabled) and BASE_API_TOKEN is set in the Supabase secrets. Skipped in test databases.
do $$ begin
  if exists (select 1 from pg_available_extensions where name = 'pg_cron') and exists (select 1 from pg_available_extensions where name = 'pg_net') then
    create extension if not exists pg_cron with schema pg_catalog;
    create extension if not exists pg_net with schema extensions;
    perform cron.schedule('base-sync', '*/5 * * * *',
      $job$ select net.http_post(url := 'https://hvbcmilcjragrcezwzlo.supabase.co/functions/v1/base-sync', headers := '{"Content-Type":"application/json"}'::jsonb, body := '{}'::jsonb, timeout_milliseconds := 60000) $job$);
  end if;
exception when others then
  raise notice 'Could not schedule base-sync automatically: %', sqlerrm;
end $$;
