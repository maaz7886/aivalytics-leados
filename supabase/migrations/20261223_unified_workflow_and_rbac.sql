-- =========================================================================
-- AIValytics LeadOS — Unified Workflow, Dual-Funnel & RBAC Setup (Single SQL)
-- Safe, idempotent migration:
--   1. Grants Admin access in public.leados_access_roster to Naeem only.
--   2. Creates/aligns missing tables & columns (lead_timeline,
--      integration_sync_logs, calls, lead_stage_history, tasks, programs).
--   3. Configures Both Funnels:
--        - Funnel 1 (ai-pm): 10-Day PDF Lead Journey (₹35,000), 5-min SLA,
--          metrics view & get_lead_journey_metrics() RPC.
--        - Funnel 2 (workshop-3day): 3-Day AI Builder Workshop (₹6,999).
--   4. Enforces clean RBAC via public.current_leados_access():
--        - service_role (Meta Webhook, Meta Sync, Google Sheet Sync): full ingest
--        - Admin (e.g. Naeem & existing Admins): full CRUD + CSV/Excel upload + bulk delete
--        - Lead Manager (Yameen): read/update/assign AI-PM & own/unassigned leads
--        - Salesperson (Hari, Khurram, Jay, Maaz Sales): read/update own assigned leads
--        - anon: revoked
-- =========================================================================

BEGIN;

-- -------------------------------------------------------------------------
-- 1. ACCESS ROSTER & CURRENT_LEADOS_ACCESS() (Naeem only — preserves existing rows)
-- -------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.leados_access_roster (
  email text PRIMARY KEY CHECK (email = lower(btrim(email))),
  role text NOT NULL CHECK (role IN ('admin', 'sales')),
  assigned_salesperson text,
  CHECK (role = 'admin' OR nullif(btrim(assigned_salesperson), '') IS NOT NULL)
);

ALTER TABLE public.leados_access_roster ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.leados_access_roster FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.leados_access_roster TO service_role;

INSERT INTO public.leados_access_roster (email, role, assigned_salesperson)
VALUES ('naeemnaikwadi32@gmail.com', 'admin', NULL)
ON CONFLICT (email) DO UPDATE
SET role = 'admin',
    assigned_salesperson = NULL;

CREATE OR REPLACE FUNCTION public.current_leados_access()
RETURNS TABLE (user_role text, salesperson text)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT roster.role, roster.assigned_salesperson
  FROM public.leados_access_roster AS roster
  JOIN auth.users AS account ON roster.email = lower(account.email)
  WHERE account.id = auth.uid() AND account.email_confirmed_at IS NOT NULL
$$;

REVOKE ALL ON FUNCTION public.current_leados_access() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.current_leados_access() TO authenticated;

-- -------------------------------------------------------------------------
-- 2. SCHEMA PARITY FOR AUTOMATION, AUDIT LOGS & BOTH FUNNELS
-- -------------------------------------------------------------------------
ALTER TABLE IF EXISTS public.profiles
  ADD COLUMN IF NOT EXISTS status TEXT DEFAULT 'Active',
  ADD COLUMN IF NOT EXISTS daily_lead_capacity INT DEFAULT 30,
  ADD COLUMN IF NOT EXISTS phone TEXT;

ALTER TABLE IF EXISTS public.leads
  ADD COLUMN IF NOT EXISTS meta_lead_id TEXT,
  ADD COLUMN IF NOT EXISTS campaign_name TEXT,
  ADD COLUMN IF NOT EXISTS adset_name TEXT,
  ADD COLUMN IF NOT EXISTS ad_name TEXT,
  ADD COLUMN IF NOT EXISTS form_id TEXT,
  ADD COLUMN IF NOT EXISTS form_name TEXT,
  ADD COLUMN IF NOT EXISTS answers JSONB DEFAULT '{}'::jsonb,
  ADD COLUMN IF NOT EXISTS form_answers JSONB DEFAULT '{}'::jsonb,
  ADD COLUMN IF NOT EXISTS status TEXT DEFAULT 'New Lead',
  ADD COLUMN IF NOT EXISTS is_qualified BOOLEAN,
  ADD COLUMN IF NOT EXISTS qualification_reason TEXT,
  ADD COLUMN IF NOT EXISTS assigned_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS first_call_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS time_to_first_call_seconds INTEGER,
  ADD COLUMN IF NOT EXISTS journey_entered_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS journey_contact_attempts SMALLINT NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS journey_whatsapp_count SMALLINT NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS journey_followup_count SMALLINT NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS next_step TEXT,
  ADD COLUMN IF NOT EXISTS next_step_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS next_step_type TEXT,
  ADD COLUMN IF NOT EXISTS exit_reason TEXT,
  ADD COLUMN IF NOT EXISTS exit_note TEXT,
  ADD COLUMN IF NOT EXISTS exited_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS bant_need TEXT,
  ADD COLUMN IF NOT EXISTS bant_budget TEXT,
  ADD COLUMN IF NOT EXISTS bant_authority TEXT,
  ADD COLUMN IF NOT EXISTS bant_timeline TEXT,
  ADD COLUMN IF NOT EXISTS bant_result TEXT,
  ADD COLUMN IF NOT EXISTS pitched_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS connected_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS discount_offered BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS discount_offered_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS discount_deadline TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS nurture_revisit_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS close_file_reply TEXT;

UPDATE public.leads
SET journey_entered_at = COALESCE(date_captured, created_at, NOW())
WHERE journey_entered_at IS NULL;

CREATE UNIQUE INDEX IF NOT EXISTS idx_leads_meta_lead_id
  ON public.leads (meta_lead_id)
  WHERE meta_lead_id IS NOT NULL AND meta_lead_id != '';
CREATE INDEX IF NOT EXISTS idx_leads_phone ON public.leads (phone);
CREATE INDEX IF NOT EXISTS idx_leads_email ON public.leads (email);
CREATE INDEX IF NOT EXISTS idx_leads_assigned ON public.leads (assigned_salesperson);
CREATE INDEX IF NOT EXISTS idx_leads_crm_stage ON public.leads (crm_stage);
CREATE INDEX IF NOT EXISTS idx_leads_next_step_at ON public.leads (next_step_at);
CREATE INDEX IF NOT EXISTS idx_leads_journey_entered_at ON public.leads (journey_entered_at);
CREATE INDEX IF NOT EXISTS idx_leads_active_journey
  ON public.leads (journey_entered_at, next_step_at)
  WHERE exited_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_leads_form_id ON public.leads (form_id);
CREATE INDEX IF NOT EXISTS idx_leads_is_qualified ON public.leads (is_qualified);

CREATE TABLE IF NOT EXISTS public.calls (
  id TEXT PRIMARY KEY,
  lead_id TEXT REFERENCES public.leads(id) ON DELETE CASCADE,
  salesperson_id UUID REFERENCES public.profiles(id),
  salesperson_name TEXT,
  outcome TEXT NOT NULL,
  notes TEXT,
  next_action TEXT,
  next_action_due TIMESTAMPTZ,
  provider TEXT,
  provider_call_id TEXT,
  duration_seconds INT,
  recording_url TEXT,
  created_at TIMESTAMPTZ DEFAULT NOW()
);

ALTER TABLE IF EXISTS public.calls
  ADD COLUMN IF NOT EXISTS salesperson_id UUID REFERENCES public.profiles(id),
  ADD COLUMN IF NOT EXISTS salesperson_name TEXT,
  ADD COLUMN IF NOT EXISTS notes TEXT,
  ADD COLUMN IF NOT EXISTS next_action TEXT,
  ADD COLUMN IF NOT EXISTS next_action_due TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS provider TEXT,
  ADD COLUMN IF NOT EXISTS provider_call_id TEXT,
  ADD COLUMN IF NOT EXISTS duration_seconds INT,
  ADD COLUMN IF NOT EXISTS recording_url TEXT;

CREATE INDEX IF NOT EXISTS idx_calls_lead_id ON public.calls (lead_id);
CREATE INDEX IF NOT EXISTS idx_calls_salesperson ON public.calls (salesperson_name);
CREATE INDEX IF NOT EXISTS idx_calls_created_at ON public.calls (created_at);

CREATE TABLE IF NOT EXISTS public.lead_timeline (
  id TEXT PRIMARY KEY,
  lead_id TEXT REFERENCES public.leads(id) ON DELETE CASCADE,
  event_type TEXT NOT NULL,
  performed_by TEXT,
  performed_by_name TEXT,
  details JSONB DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_timeline_lead_id ON public.lead_timeline (lead_id);
CREATE INDEX IF NOT EXISTS idx_timeline_created_at ON public.lead_timeline (created_at);

CREATE TABLE IF NOT EXISTS public.lead_activities (
  id TEXT PRIMARY KEY,
  lead_id TEXT REFERENCES public.leads(id) ON DELETE CASCADE,
  activity_type TEXT NOT NULL,
  description TEXT,
  created_by UUID REFERENCES public.profiles(id),
  metadata JSONB DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_lead_activities_lead_id ON public.lead_activities (lead_id);

CREATE TABLE IF NOT EXISTS public.lead_stage_history (
  id TEXT PRIMARY KEY,
  lead_id TEXT REFERENCES public.leads(id) ON DELETE CASCADE,
  from_stage TEXT,
  to_stage TEXT,
  changed_by_name TEXT,
  reason TEXT,
  created_at TIMESTAMPTZ DEFAULT NOW()
);

ALTER TABLE IF EXISTS public.lead_stage_history
  ADD COLUMN IF NOT EXISTS from_stage TEXT,
  ADD COLUMN IF NOT EXISTS to_stage TEXT,
  ADD COLUMN IF NOT EXISTS changed_by_name TEXT,
  ADD COLUMN IF NOT EXISTS reason TEXT;

DO $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM information_schema.columns
    WHERE table_schema = 'public'
      AND table_name = 'lead_stage_history'
      AND column_name = 'new_stage'
      AND is_nullable = 'NO'
  ) THEN
    ALTER TABLE public.lead_stage_history ALTER COLUMN new_stage DROP NOT NULL;
  END IF;
END $$;

CREATE TABLE IF NOT EXISTS public.integration_sync_logs (
  id TEXT PRIMARY KEY,
  source TEXT DEFAULT 'Google Sheet',
  leads_count INT DEFAULT 0,
  success_count INT DEFAULT 0,
  error_count INT DEFAULT 0,
  errors JSONB DEFAULT '[]'::jsonb,
  created_at TIMESTAMPTZ DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_sync_logs_created_at ON public.integration_sync_logs (created_at);

CREATE TABLE IF NOT EXISTS public.meta_form_schemas (
  form_id TEXT PRIMARY KEY,
  option_map JSONB NOT NULL DEFAULT '{}'::jsonb,
  questions JSONB NOT NULL DEFAULT '[]'::jsonb,
  cached_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.meta_sync_state (
  id TEXT PRIMARY KEY DEFAULT 'default',
  last_synced_at TIMESTAMPTZ,
  last_sync_summary JSONB DEFAULT '{}'::jsonb,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

INSERT INTO public.meta_sync_state (id)
VALUES ('default')
ON CONFLICT (id) DO NOTHING;

-- -------------------------------------------------------------------------
-- 3. BOTH FUNNELS SETUP (programs + 10-Day PDF Lead Journey Trigger & Metrics)
-- -------------------------------------------------------------------------
ALTER TABLE IF EXISTS public.programs
  ADD COLUMN IF NOT EXISTS duration TEXT DEFAULT '',
  ADD COLUMN IF NOT EXISTS price NUMERIC(10,2) DEFAULT 0,
  ADD COLUMN IF NOT EXISTS structure JSONB DEFAULT '[]'::jsonb,
  ADD COLUMN IF NOT EXISTS eligibility TEXT DEFAULT '',
  ADD COLUMN IF NOT EXISTS placement_support TEXT DEFAULT '',
  ADD COLUMN IF NOT EXISTS outcomes JSONB DEFAULT '[]'::jsonb,
  ADD COLUMN IF NOT EXISTS projects JSONB DEFAULT '[]'::jsonb,
  ADD COLUMN IF NOT EXISTS batch_timing TEXT DEFAULT '',
  ADD COLUMN IF NOT EXISTS faqs JSONB DEFAULT '[]'::jsonb;

-- Align Funnel 1 (AI-Native PM) fee with the ₹35,000 PDF specification
UPDATE public.programs
SET price = 35000.00
WHERE id = 'ai-pm' AND price IS DISTINCT FROM 35000.00;

-- Ensure Funnel 2 (3-Day AI Builder Workshop) exists in programs
INSERT INTO public.programs (
  id, name, duration, price, structure, eligibility, placement_support,
  outcomes, projects, batch_timing, faqs
)
VALUES (
  'workshop-3day',
  '3-Day AI Builder Workshop',
  '3 Days (Weekend)',
  6999.00,
  '[
    {"month": "Day 1 (Friday 7-10 PM)", "title": "AI Foundations & Autonomous Agent Architecture", "topics": ["Prompt Engineering & System Prompts", "LLM Function Calling & Contexts", "Hands-on Agent Framework Setup"]},
    {"month": "Day 2 (Saturday 10 AM-6 PM)", "title": "Building Autonomous Research & Workflow Automation Engines", "topics": ["n8n Autonomous Pipelines", "Web Scraper & Lead Enrichment Agent", "Automated QA & Evaluation Loops"]},
    {"month": "Day 3 (Sunday 10 AM-6 PM)", "title": "Production Multi-Modal Agent, Deployment & Showcase", "topics": ["Multi-Modal Voice & Vision Assistant", "Cloud Deployment & Webhook Integration", "Live Capstone Project Showcase"]}
  ]'::jsonb,
  'Working professionals, engineers, PMs, consultants, and founders wanting immediate practical AI building skills.',
  'Direct production project repository, builder certificate, and AI-PM upgrade credit pathway.',
  '["Build and deploy 3 production-grade autonomous AI agents in 1 weekend", "Orchestrate complex workflows using n8n, Claude, and OpenAI APIs", "Direct in-call closing pathway (₹6,999) or free webinar masterclass fallback"]'::jsonb,
  '["Autonomous Market Research & Lead Enrichment Agent", "Enterprise Sprint Review & Workflow Orchestration Agent", "Multi-Modal Customer Intelligence Bot"]'::jsonb,
  'Friday Evening (7:00-10:00 PM), Saturday (10:00 AM-6:00 PM), Sunday (10:00 AM-6:00 PM IST)',
  '[]'::jsonb
)
ON CONFLICT (id) DO NOTHING;

-- Speed-to-lead (5 min SLA) defaults on every new lead (CSV/Excel, Manual, Meta, Google Sheet)
CREATE OR REPLACE FUNCTION public.set_leads_journey_defaults()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_entered_at timestamptz;
BEGIN
  v_entered_at := COALESCE(NEW.journey_entered_at, NEW.date_captured, NEW.created_at, NOW());

  IF NEW.exited_at IS NULL AND (NEW.journey_entered_at IS NULL OR NEW.next_step IS NULL OR NEW.next_step_at IS NULL) THEN
    UPDATE public.leads
    SET
      journey_entered_at = COALESCE(journey_entered_at, v_entered_at),
      next_step = COALESCE(next_step, 'First call'),
      next_step_at = COALESCE(next_step_at, v_entered_at + interval '5 minutes'),
      next_step_type = COALESCE(next_step_type, 'Call')
    WHERE id = NEW.id;
  END IF;

  RETURN NEW;
EXCEPTION WHEN OTHERS THEN
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS leads_journey_defaults ON public.leads;
CREATE TRIGGER leads_journey_defaults
  AFTER INSERT ON public.leads
  FOR EACH ROW
  EXECUTE FUNCTION public.set_leads_journey_defaults();

-- Security-invoker weekly PDF funnel metrics view & RPC
CREATE OR REPLACE VIEW public.lead_journey_metrics
WITH (security_invoker = true) AS
WITH scoped AS (
  SELECT
    l.*,
    COALESCE(l.journey_entered_at, l.date_captured, l.created_at) AS entered_at,
    CASE
      WHEN l.first_call_at IS NOT NULL AND COALESCE(l.date_captured, l.created_at) IS NOT NULL
        THEN GREATEST(0, EXTRACT(EPOCH FROM (l.first_call_at - COALESCE(l.date_captured, l.created_at))) / 60.0)
      WHEN l.time_to_first_call_seconds IS NOT NULL
        THEN GREATEST(0, l.time_to_first_call_seconds / 60.0)
      ELSE NULL
    END AS speed_to_lead_minutes
  FROM public.leads l
)
SELECT
  COUNT(*)::int AS total_leads,
  ROUND(COALESCE(PERCENTILE_CONT(0.5) WITHIN GROUP (ORDER BY speed_to_lead_minutes), 0)::numeric, 1) AS median_speed_to_lead_mins,
  ROUND(COALESCE(AVG(speed_to_lead_minutes), 0)::numeric, 1) AS avg_speed_to_lead_mins,
  ROUND(
    CASE
      WHEN COUNT(*) > 0
        THEN (COUNT(*) FILTER (WHERE connected_at IS NOT NULL OR crm_stage IN ('Connected', 'Interested', 'Qualified', 'Pitched', 'Follow-Up 1', 'Follow-Up 2', 'Follow-Up 3', 'Converted'))::numeric / COUNT(*)::numeric) * 100
      ELSE 0
    END, 1
  ) AS contact_rate_pct,
  ROUND(
    CASE
      WHEN COUNT(*) FILTER (WHERE connected_at IS NOT NULL OR crm_stage IN ('Connected', 'Interested', 'Qualified', 'Pitched', 'Follow-Up 1', 'Follow-Up 2', 'Follow-Up 3', 'Converted')) > 0
        THEN (COUNT(*) FILTER (WHERE bant_result = 'Fit' OR crm_stage IN ('Qualified', 'Pitched', 'Follow-Up 1', 'Follow-Up 2', 'Follow-Up 3', 'Converted'))::numeric
          / COUNT(*) FILTER (WHERE connected_at IS NOT NULL OR crm_stage IN ('Connected', 'Interested', 'Qualified', 'Pitched', 'Follow-Up 1', 'Follow-Up 2', 'Follow-Up 3', 'Converted'))::numeric) * 100
      ELSE 0
    END, 1
  ) AS qualified_rate_pct,
  ROUND(
    CASE
      WHEN COUNT(*) FILTER (WHERE pitched_at IS NOT NULL OR crm_stage IN ('Pitched', 'Follow-Up 1', 'Follow-Up 2', 'Follow-Up 3', 'Converted')) > 0
        THEN (COUNT(*) FILTER (WHERE crm_stage = 'Converted')::numeric
          / COUNT(*) FILTER (WHERE pitched_at IS NOT NULL OR crm_stage IN ('Pitched', 'Follow-Up 1', 'Follow-Up 2', 'Follow-Up 3', 'Converted'))::numeric) * 100
      ELSE 0
    END, 1
  ) AS close_rate_pct,
  ROUND(
    COALESCE(AVG(EXTRACT(EPOCH FROM (COALESCE(exited_at, NOW()) - entered_at)) / 86400.0), 0)::numeric,
    1
  ) AS avg_days_in_funnel,
  COUNT(*) FILTER (
    WHERE exited_at IS NULL
      AND crm_stage NOT IN ('Converted', 'Unqualified', 'Nurture', 'Lost', 'Not Interested')
      AND (NOW() - entered_at) > interval '10 days'
  )::int AS stuck_over_10_days
FROM scoped;

CREATE OR REPLACE FUNCTION public.get_lead_journey_metrics(
  p_from timestamptz DEFAULT NULL,
  p_to timestamptz DEFAULT NULL,
  p_program text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_stats jsonb;
  v_disq_reasons jsonb;
  v_nurture_reasons jsonb;
BEGIN
  WITH scoped AS (
    SELECT
      l.*,
      COALESCE(l.journey_entered_at, l.date_captured, l.created_at) AS entered_at,
      CASE
        WHEN l.first_call_at IS NOT NULL AND COALESCE(l.date_captured, l.created_at) IS NOT NULL
          THEN GREATEST(0, EXTRACT(EPOCH FROM (l.first_call_at - COALESCE(l.date_captured, l.created_at))) / 60.0)
        WHEN l.time_to_first_call_seconds IS NOT NULL
          THEN GREATEST(0, l.time_to_first_call_seconds / 60.0)
        ELSE NULL
      END AS speed_to_lead_minutes
    FROM public.leads l
    WHERE (p_from IS NULL OR COALESCE(l.journey_entered_at, l.date_captured, l.created_at) >= p_from)
      AND (p_to IS NULL OR COALESCE(l.journey_entered_at, l.date_captured, l.created_at) <= p_to)
      AND (p_program IS NULL OR p_program = 'all' OR l.program_id = p_program)
  )
  SELECT jsonb_build_object(
    'total_leads', COUNT(*)::int,
    'median_speed_to_lead_mins', ROUND(COALESCE(PERCENTILE_CONT(0.5) WITHIN GROUP (ORDER BY speed_to_lead_minutes), 0)::numeric, 1),
    'avg_speed_to_lead_mins', ROUND(COALESCE(AVG(speed_to_lead_minutes), 0)::numeric, 1),
    'contact_rate_pct', ROUND(
      CASE WHEN COUNT(*) > 0
        THEN (COUNT(*) FILTER (WHERE connected_at IS NOT NULL OR crm_stage IN ('Connected', 'Interested', 'Qualified', 'Pitched', 'Follow-Up 1', 'Follow-Up 2', 'Follow-Up 3', 'Converted'))::numeric / COUNT(*)::numeric) * 100
        ELSE 0 END, 1
    ),
    'qualified_rate_pct', ROUND(
      CASE WHEN COUNT(*) FILTER (WHERE connected_at IS NOT NULL OR crm_stage IN ('Connected', 'Interested', 'Qualified', 'Pitched', 'Follow-Up 1', 'Follow-Up 2', 'Follow-Up 3', 'Converted')) > 0
        THEN (COUNT(*) FILTER (WHERE bant_result = 'Fit' OR crm_stage IN ('Qualified', 'Pitched', 'Follow-Up 1', 'Follow-Up 2', 'Follow-Up 3', 'Converted'))::numeric
          / COUNT(*) FILTER (WHERE connected_at IS NOT NULL OR crm_stage IN ('Connected', 'Interested', 'Qualified', 'Pitched', 'Follow-Up 1', 'Follow-Up 2', 'Follow-Up 3', 'Converted'))::numeric) * 100
        ELSE 0 END, 1
    ),
    'close_rate_pct', ROUND(
      CASE WHEN COUNT(*) FILTER (WHERE pitched_at IS NOT NULL OR crm_stage IN ('Pitched', 'Follow-Up 1', 'Follow-Up 2', 'Follow-Up 3', 'Converted')) > 0
        THEN (COUNT(*) FILTER (WHERE crm_stage = 'Converted')::numeric
          / COUNT(*) FILTER (WHERE pitched_at IS NOT NULL OR crm_stage IN ('Pitched', 'Follow-Up 1', 'Follow-Up 2', 'Follow-Up 3', 'Converted'))::numeric) * 100
        ELSE 0 END, 1
    ),
    'avg_days_in_funnel', ROUND(COALESCE(AVG(EXTRACT(EPOCH FROM (COALESCE(exited_at, NOW()) - entered_at)) / 86400.0), 0)::numeric, 1),
    'stuck_over_10_days', COUNT(*) FILTER (
      WHERE exited_at IS NULL
        AND crm_stage NOT IN ('Converted', 'Unqualified', 'Nurture', 'Lost', 'Not Interested')
        AND (NOW() - entered_at) > interval '10 days'
    )::int
  ) INTO v_stats
  FROM scoped;

  SELECT COALESCE(jsonb_agg(r), '[]'::jsonb) INTO v_disq_reasons
  FROM (
    SELECT COALESCE(NULLIF(exit_reason, ''), 'Unspecified') AS reason, COUNT(*)::int AS count
    FROM public.leads l
    WHERE l.crm_stage = 'Unqualified'
      AND (p_from IS NULL OR COALESCE(l.journey_entered_at, l.date_captured, l.created_at) >= p_from)
      AND (p_to IS NULL OR COALESCE(l.journey_entered_at, l.date_captured, l.created_at) <= p_to)
      AND (p_program IS NULL OR p_program = 'all' OR l.program_id = p_program)
    GROUP BY 1 ORDER BY 2 DESC LIMIT 3
  ) r;

  SELECT COALESCE(jsonb_agg(r), '[]'::jsonb) INTO v_nurture_reasons
  FROM (
    SELECT COALESCE(NULLIF(exit_reason, ''), 'Unspecified') AS reason, COUNT(*)::int AS count
    FROM public.leads l
    WHERE l.crm_stage = 'Nurture'
      AND (p_from IS NULL OR COALESCE(l.journey_entered_at, l.date_captured, l.created_at) >= p_from)
      AND (p_to IS NULL OR COALESCE(l.journey_entered_at, l.date_captured, l.created_at) <= p_to)
      AND (p_program IS NULL OR p_program = 'all' OR l.program_id = p_program)
    GROUP BY 1 ORDER BY 2 DESC LIMIT 3
  ) r;

  RETURN v_stats || jsonb_build_object(
    'top_disqualified_reasons', v_disq_reasons,
    'top_nurture_reasons', v_nurture_reasons
  );
END;
$$;

-- Keep automation ingestion RPC strictly callable by service_role
DO $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM pg_proc p
    JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public' AND p.proname = 'ingest_leados_lead'
  ) THEN
    REVOKE ALL ON FUNCTION public.ingest_leados_lead(jsonb) FROM PUBLIC, anon, authenticated;
    GRANT EXECUTE ON FUNCTION public.ingest_leados_lead(jsonb) TO service_role;
  END IF;
END $$;

-- -------------------------------------------------------------------------
-- 4. CLEAN RBAC & RLS ACROSS ALL OPERATIONAL TABLES
-- -------------------------------------------------------------------------
ALTER TABLE public.leads ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.calls ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.tasks ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.programs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.lead_timeline ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.lead_activities ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.lead_stage_history ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.integration_sync_logs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.meta_form_schemas ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.meta_sync_state ENABLE ROW LEVEL SECURITY;

-- Drop any legacy/conflicting policies on these tables so old USING(true) rules cannot leak access
DO $$
DECLARE
  pol record;
BEGIN
  FOR pol IN
    SELECT schemaname, tablename, policyname
    FROM pg_policies
    WHERE schemaname = 'public'
      AND tablename IN (
        'leads',
        'calls',
        'tasks',
        'programs',
        'lead_timeline',
        'lead_activities',
        'lead_stage_history',
        'integration_sync_logs',
        'profiles',
        'meta_form_schemas',
        'meta_sync_state'
      )
  LOOP
    EXECUTE format('DROP POLICY IF EXISTS %I ON %I.%I', pol.policyname, pol.schemaname, pol.tablename);
  END LOOP;
END $$;

-- Lock down anon & PUBLIC across all tables
REVOKE ALL ON TABLE
  public.leads,
  public.calls,
  public.tasks,
  public.programs,
  public.lead_timeline,
  public.lead_activities,
  public.lead_stage_history,
  public.integration_sync_logs,
  public.profiles,
  public.meta_form_schemas,
  public.meta_sync_state
FROM PUBLIC, anon;

REVOKE ALL ON public.lead_journey_metrics FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.get_lead_journey_metrics(timestamptz, timestamptz, text) FROM PUBLIC, anon;

-- Grant service_role full access for Meta Webhook, Meta Sync, and Google Sheet Sync
GRANT ALL ON TABLE
  public.leads,
  public.calls,
  public.tasks,
  public.programs,
  public.lead_timeline,
  public.lead_activities,
  public.lead_stage_history,
  public.integration_sync_logs,
  public.profiles,
  public.meta_form_schemas,
  public.meta_sync_state
TO service_role;

GRANT SELECT ON public.lead_journey_metrics TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.get_lead_journey_metrics(timestamptz, timestamptz, text) TO authenticated, service_role;

-- Grant authenticated table privileges (row-level policies enforce exact RBAC below)
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE
  public.leads,
  public.calls,
  public.tasks,
  public.programs,
  public.lead_timeline,
  public.lead_activities,
  public.lead_stage_history,
  public.profiles
TO authenticated;

GRANT SELECT ON TABLE public.integration_sync_logs TO authenticated;

-- Service role policies (explicit belt-and-suspenders alongside built-in bypass)
CREATE POLICY "Service role all leads" ON public.leads FOR ALL TO service_role USING (true) WITH CHECK (true);
CREATE POLICY "Service role all calls" ON public.calls FOR ALL TO service_role USING (true) WITH CHECK (true);
CREATE POLICY "Service role all tasks" ON public.tasks FOR ALL TO service_role USING (true) WITH CHECK (true);
CREATE POLICY "Service role all programs" ON public.programs FOR ALL TO service_role USING (true) WITH CHECK (true);
CREATE POLICY "Service role all lead_timeline" ON public.lead_timeline FOR ALL TO service_role USING (true) WITH CHECK (true);
CREATE POLICY "Service role all lead_activities" ON public.lead_activities FOR ALL TO service_role USING (true) WITH CHECK (true);
CREATE POLICY "Service role all lead_stage_history" ON public.lead_stage_history FOR ALL TO service_role USING (true) WITH CHECK (true);
CREATE POLICY "Service role all integration_sync_logs" ON public.integration_sync_logs FOR ALL TO service_role USING (true) WITH CHECK (true);
CREATE POLICY "Service role all profiles" ON public.profiles FOR ALL TO service_role USING (true) WITH CHECK (true);
CREATE POLICY "Service role all meta_form_schemas" ON public.meta_form_schemas FOR ALL TO service_role USING (true) WITH CHECK (true);
CREATE POLICY "Service role all meta_sync_state" ON public.meta_sync_state FOR ALL TO service_role USING (true) WITH CHECK (true);

-- -------------------------
-- RBAC: public.leads
-- -------------------------
-- SELECT: Admin sees all; Lead Manager (Yameen) sees own + unassigned + AI-PM; Sales Rep sees own assigned
CREATE POLICY "LeadOS RBAC select leads" ON public.leads
  FOR SELECT TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.current_leados_access() AS access
      WHERE access.user_role = 'admin'
         OR lower(btrim(leads.assigned_salesperson)) = lower(btrim(access.salesperson))
         OR (
           access.user_role = 'sales'
           AND lower(btrim(access.salesperson)) IN ('yameen', 'yamin')
           AND (
             nullif(btrim(leads.assigned_salesperson), '') IS NULL
             OR lower(btrim(leads.assigned_salesperson)) = 'unassigned'
             OR lower(btrim(coalesce(leads.program_id, ''))) = 'ai-pm'
           )
         )
    )
  );

-- INSERT: Admin ONLY (CSV/Excel imports & manual Add Lead; automations use service_role)
CREATE POLICY "LeadOS RBAC insert leads" ON public.leads
  FOR INSERT TO authenticated
  WITH CHECK (
    EXISTS (
      SELECT 1 FROM public.current_leados_access() AS access
      WHERE access.user_role = 'admin'
    )
  );

-- UPDATE: Admin updates any; Yameen can update/assign AI-PM & own/unassigned leads; Sales Rep updates own assigned leads
CREATE POLICY "LeadOS RBAC update leads" ON public.leads
  FOR UPDATE TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.current_leados_access() AS access
      WHERE access.user_role = 'admin'
         OR lower(btrim(leads.assigned_salesperson)) = lower(btrim(access.salesperson))
         OR (
           access.user_role = 'sales'
           AND lower(btrim(access.salesperson)) IN ('yameen', 'yamin')
           AND (
             nullif(btrim(leads.assigned_salesperson), '') IS NULL
             OR lower(btrim(leads.assigned_salesperson)) = 'unassigned'
             OR lower(btrim(coalesce(leads.program_id, ''))) = 'ai-pm'
           )
         )
    )
  )
  WITH CHECK (
    EXISTS (
      SELECT 1 FROM public.current_leados_access() AS access
      WHERE access.user_role = 'admin'
         OR (
           access.user_role = 'sales'
           AND lower(btrim(access.salesperson)) IN ('yameen', 'yamin')
         )
         OR lower(btrim(leads.assigned_salesperson)) = lower(btrim(access.salesperson))
    )
  );

-- DELETE: Admin ONLY (Bulk Delete on /leads)
CREATE POLICY "LeadOS RBAC delete leads" ON public.leads
  FOR DELETE TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.current_leados_access() AS access
      WHERE access.user_role = 'admin'
    )
  );

-- -------------------------
-- RBAC: calls, lead_timeline, lead_activities, lead_stage_history
-- -------------------------
CREATE POLICY "LeadOS RBAC select calls" ON public.calls
  FOR SELECT TO authenticated
  USING (
    EXISTS (SELECT 1 FROM public.current_leados_access() AS a WHERE a.user_role = 'admin')
    OR EXISTS (SELECT 1 FROM public.leads l WHERE l.id = calls.lead_id)
  );

CREATE POLICY "LeadOS RBAC insert calls" ON public.calls
  FOR INSERT TO authenticated
  WITH CHECK (
    EXISTS (SELECT 1 FROM public.current_leados_access() AS a WHERE a.user_role = 'admin')
    OR EXISTS (SELECT 1 FROM public.leads l WHERE l.id = calls.lead_id)
  );

CREATE POLICY "LeadOS RBAC admin delete calls" ON public.calls
  FOR DELETE TO authenticated
  USING (EXISTS (SELECT 1 FROM public.current_leados_access() AS a WHERE a.user_role = 'admin'));

CREATE POLICY "LeadOS RBAC select lead_timeline" ON public.lead_timeline
  FOR SELECT TO authenticated
  USING (
    EXISTS (SELECT 1 FROM public.current_leados_access() AS a WHERE a.user_role = 'admin')
    OR EXISTS (SELECT 1 FROM public.leads l WHERE l.id = lead_timeline.lead_id)
  );

CREATE POLICY "LeadOS RBAC insert lead_timeline" ON public.lead_timeline
  FOR INSERT TO authenticated
  WITH CHECK (
    EXISTS (SELECT 1 FROM public.current_leados_access() AS a WHERE a.user_role = 'admin')
    OR EXISTS (SELECT 1 FROM public.leads l WHERE l.id = lead_timeline.lead_id)
  );

CREATE POLICY "LeadOS RBAC admin delete lead_timeline" ON public.lead_timeline
  FOR DELETE TO authenticated
  USING (EXISTS (SELECT 1 FROM public.current_leados_access() AS a WHERE a.user_role = 'admin'));

CREATE POLICY "LeadOS RBAC select lead_activities" ON public.lead_activities
  FOR SELECT TO authenticated
  USING (
    EXISTS (SELECT 1 FROM public.current_leados_access() AS a WHERE a.user_role = 'admin')
    OR EXISTS (SELECT 1 FROM public.leads l WHERE l.id = lead_activities.lead_id)
  );

CREATE POLICY "LeadOS RBAC insert lead_activities" ON public.lead_activities
  FOR INSERT TO authenticated
  WITH CHECK (
    EXISTS (SELECT 1 FROM public.current_leados_access() AS a WHERE a.user_role = 'admin')
    OR EXISTS (SELECT 1 FROM public.leads l WHERE l.id = lead_activities.lead_id)
  );

CREATE POLICY "LeadOS RBAC admin delete lead_activities" ON public.lead_activities
  FOR DELETE TO authenticated
  USING (EXISTS (SELECT 1 FROM public.current_leados_access() AS a WHERE a.user_role = 'admin'));

CREATE POLICY "LeadOS RBAC select lead_stage_history" ON public.lead_stage_history
  FOR SELECT TO authenticated
  USING (
    EXISTS (SELECT 1 FROM public.current_leados_access() AS a WHERE a.user_role = 'admin')
    OR EXISTS (SELECT 1 FROM public.leads l WHERE l.id = lead_stage_history.lead_id)
  );

CREATE POLICY "LeadOS RBAC insert lead_stage_history" ON public.lead_stage_history
  FOR INSERT TO authenticated
  WITH CHECK (
    EXISTS (SELECT 1 FROM public.current_leados_access() AS a WHERE a.user_role = 'admin')
    OR EXISTS (SELECT 1 FROM public.leads l WHERE l.id = lead_stage_history.lead_id)
  );

CREATE POLICY "LeadOS RBAC admin delete lead_stage_history" ON public.lead_stage_history
  FOR DELETE TO authenticated
  USING (EXISTS (SELECT 1 FROM public.current_leados_access() AS a WHERE a.user_role = 'admin'));

-- -------------------------
-- RBAC: tasks
-- -------------------------
CREATE POLICY "LeadOS RBAC select tasks" ON public.tasks
  FOR SELECT TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.current_leados_access() AS a
      WHERE a.user_role = 'admin'
         OR lower(btrim(tasks.assigned_to)) = lower(btrim(a.salesperson))
    )
    OR (tasks.lead_id IS NOT NULL AND EXISTS (SELECT 1 FROM public.leads l WHERE l.id = tasks.lead_id))
  );

CREATE POLICY "LeadOS RBAC insert tasks" ON public.tasks
  FOR INSERT TO authenticated
  WITH CHECK (
    EXISTS (
      SELECT 1 FROM public.current_leados_access() AS a
      WHERE a.user_role = 'admin'
         OR lower(btrim(tasks.assigned_to)) = lower(btrim(a.salesperson))
    )
    OR (tasks.lead_id IS NOT NULL AND EXISTS (SELECT 1 FROM public.leads l WHERE l.id = tasks.lead_id))
  );

CREATE POLICY "LeadOS RBAC update tasks" ON public.tasks
  FOR UPDATE TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.current_leados_access() AS a
      WHERE a.user_role = 'admin'
         OR lower(btrim(tasks.assigned_to)) = lower(btrim(a.salesperson))
    )
    OR (tasks.lead_id IS NOT NULL AND EXISTS (SELECT 1 FROM public.leads l WHERE l.id = tasks.lead_id))
  )
  WITH CHECK (
    EXISTS (
      SELECT 1 FROM public.current_leados_access() AS a
      WHERE a.user_role = 'admin'
         OR lower(btrim(tasks.assigned_to)) = lower(btrim(a.salesperson))
    )
    OR (tasks.lead_id IS NOT NULL AND EXISTS (SELECT 1 FROM public.leads l WHERE l.id = tasks.lead_id))
  );

CREATE POLICY "LeadOS RBAC delete tasks" ON public.tasks
  FOR DELETE TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.current_leados_access() AS a
      WHERE a.user_role = 'admin'
         OR lower(btrim(tasks.assigned_to)) = lower(btrim(a.salesperson))
    )
  );

-- -------------------------
-- RBAC: programs, integration_sync_logs, profiles
-- -------------------------
CREATE POLICY "LeadOS RBAC select programs" ON public.programs
  FOR SELECT TO authenticated
  USING (EXISTS (SELECT 1 FROM public.current_leados_access()));

CREATE POLICY "LeadOS RBAC write programs" ON public.programs
  FOR ALL TO authenticated
  USING (EXISTS (SELECT 1 FROM public.current_leados_access() AS a WHERE a.user_role = 'admin'))
  WITH CHECK (EXISTS (SELECT 1 FROM public.current_leados_access() AS a WHERE a.user_role = 'admin'));

CREATE POLICY "LeadOS RBAC select integration_sync_logs" ON public.integration_sync_logs
  FOR SELECT TO authenticated
  USING (EXISTS (SELECT 1 FROM public.current_leados_access() AS a WHERE a.user_role = 'admin'));

CREATE POLICY "LeadOS RBAC select profiles" ON public.profiles
  FOR SELECT TO authenticated
  USING (
    id = auth.uid()
    OR EXISTS (SELECT 1 FROM public.current_leados_access() AS a WHERE a.user_role = 'admin')
  );

CREATE POLICY "LeadOS RBAC write profiles" ON public.profiles
  FOR ALL TO authenticated
  USING (EXISTS (SELECT 1 FROM public.current_leados_access() AS a WHERE a.user_role = 'admin'))
  WITH CHECK (EXISTS (SELECT 1 FROM public.current_leados_access() AS a WHERE a.user_role = 'admin'));

-- -------------------------------------------------------------------------
-- 5. SUPABASE REALTIME REPLICATION (leads, tasks, programs)
-- -------------------------------------------------------------------------
ALTER TABLE public.leads REPLICA IDENTITY FULL;
ALTER TABLE public.tasks REPLICA IDENTITY FULL;
ALTER TABLE public.programs REPLICA IDENTITY FULL;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_publication WHERE pubname = 'supabase_realtime') THEN
    IF NOT EXISTS (
      SELECT 1 FROM pg_publication_tables WHERE pubname = 'supabase_realtime' AND schemaname = 'public' AND tablename = 'leads'
    ) THEN
      ALTER PUBLICATION supabase_realtime ADD TABLE public.leads;
    END IF;
    IF NOT EXISTS (
      SELECT 1 FROM pg_publication_tables WHERE pubname = 'supabase_realtime' AND schemaname = 'public' AND tablename = 'tasks'
    ) THEN
      ALTER PUBLICATION supabase_realtime ADD TABLE public.tasks;
    END IF;
    IF NOT EXISTS (
      SELECT 1 FROM pg_publication_tables WHERE pubname = 'supabase_realtime' AND schemaname = 'public' AND tablename = 'programs'
    ) THEN
      ALTER PUBLICATION supabase_realtime ADD TABLE public.programs;
    END IF;
  END IF;
END $$;

COMMIT;
