-- Manual Supabase Cron Setup for WhatsApp Tick (Every 5 Minutes)
-- Store WHATSAPP_TICK_SECRET in Supabase Vault first:
--   SELECT vault.create_secret('<YOUR_WHATSAPP_TICK_SECRET>', 'whatsapp_tick_secret');
-- Do NOT run automatically during Phase 3 setup; run manually when deploying to production.

CREATE EXTENSION IF NOT EXISTS pg_cron;
CREATE EXTENSION IF NOT EXISTS pg_net;

SELECT cron.unschedule('leados-whatsapp-tick-5m')
WHERE EXISTS (
  SELECT 1 FROM cron.job WHERE jobname = 'leados-whatsapp-tick-5m'
);

SELECT cron.schedule(
  'leados-whatsapp-tick-5m',
  '*/5 * * * *',
  $$
  SELECT net.http_post(
    url := 'https://aivalytics-leados.vercel.app/api/whatsapp-tick',
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'Authorization', 'Bearer ' || (
        SELECT decrypted_secret
        FROM vault.decrypted_secrets
        WHERE name = 'whatsapp_tick_secret'
        LIMIT 1
      )
    ),
    body := '{}'::jsonb
  );
  $$
);
