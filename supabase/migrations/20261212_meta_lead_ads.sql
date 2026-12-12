BEGIN;

-- Migration: Direct Meta Lead Ads (Graph API v23.0) -> LeadOS Engine
-- Adds deduplication key (meta_lead_id), campaign/form metadata, translated answers JSONB,
-- qualification flags, and persistent form schema / sync state tables.

-- 1. Extend public.leads for Meta Lead Ads ingestion & qualification
ALTER TABLE public.leads
  ADD COLUMN IF NOT EXISTS meta_lead_id TEXT,
  ADD COLUMN IF NOT EXISTS campaign_name TEXT,
  ADD COLUMN IF NOT EXISTS adset_name TEXT,
  ADD COLUMN IF NOT EXISTS ad_name TEXT,
  ADD COLUMN IF NOT EXISTS form_id TEXT,
  ADD COLUMN IF NOT EXISTS answers JSONB DEFAULT '{}'::jsonb,
  ADD COLUMN IF NOT EXISTS status TEXT DEFAULT 'New Lead',
  ADD COLUMN IF NOT EXISTS is_qualified BOOLEAN,
  ADD COLUMN IF NOT EXISTS qualification_reason TEXT;

-- Unique constraint/index on meta_lead_id so webhook retries and backfill syncs never duplicate leads
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'leads_meta_lead_id_key'
      AND conrelid = 'public.leads'::regclass
  ) THEN
    ALTER TABLE public.leads ADD CONSTRAINT leads_meta_lead_id_key UNIQUE (meta_lead_id);
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_leads_form_id ON public.leads (form_id);
CREATE INDEX IF NOT EXISTS idx_leads_is_qualified ON public.leads (is_qualified);

-- 2. Persistent cache for Meta Form question/option schemas (6-hour TTL)
CREATE TABLE IF NOT EXISTS public.meta_form_schemas (
  form_id TEXT PRIMARY KEY,
  option_map JSONB NOT NULL DEFAULT '{}'::jsonb,
  questions JSONB NOT NULL DEFAULT '[]'::jsonb,
  cached_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 3. Persistent last-synced state for Meta Lead Ads backfill & cron sync
CREATE TABLE IF NOT EXISTS public.meta_sync_state (
  id TEXT PRIMARY KEY DEFAULT 'default',
  last_synced_at TIMESTAMPTZ,
  last_sync_summary JSONB DEFAULT '{}'::jsonb,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

INSERT INTO public.meta_sync_state (id)
VALUES ('default')
ON CONFLICT (id) DO NOTHING;

-- Only server-side ingestion may access form metadata and raw sync state.
ALTER TABLE public.meta_form_schemas ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.meta_sync_state ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Allow read meta_sync_state" ON public.meta_sync_state;
REVOKE ALL ON TABLE public.meta_form_schemas, public.meta_sync_state FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE ON TABLE public.meta_form_schemas, public.meta_sync_state TO service_role;

COMMIT;
