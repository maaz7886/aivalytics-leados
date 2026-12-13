-- Migration: Lead Journey — AI-Native PM Sales Funnel
-- Idempotent, additive-only migration. Does NOT modify ingest_leados_lead,
-- existing RLS policies, or existing crm_stage values.

BEGIN;

-- 1. Add Lead Journey columns to public.leads
ALTER TABLE public.leads
  ADD COLUMN IF NOT EXISTS first_call_at timestamptz,
  ADD COLUMN IF NOT EXISTS time_to_first_call_seconds integer,
  ADD COLUMN IF NOT EXISTS journey_entered_at timestamptz,
  ADD COLUMN IF NOT EXISTS journey_contact_attempts smallint NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS journey_whatsapp_count smallint NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS journey_followup_count smallint NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS next_step text,
  ADD COLUMN IF NOT EXISTS next_step_at timestamptz,
  ADD COLUMN IF NOT EXISTS next_step_type text,
  ADD COLUMN IF NOT EXISTS exit_reason text,
  ADD COLUMN IF NOT EXISTS exit_note text,
  ADD COLUMN IF NOT EXISTS exited_at timestamptz,
  ADD COLUMN IF NOT EXISTS bant_need text,
  ADD COLUMN IF NOT EXISTS bant_budget text,
  ADD COLUMN IF NOT EXISTS bant_authority text,
  ADD COLUMN IF NOT EXISTS bant_timeline text,
  ADD COLUMN IF NOT EXISTS bant_result text,
  ADD COLUMN IF NOT EXISTS pitched_at timestamptz,
  ADD COLUMN IF NOT EXISTS connected_at timestamptz,
  ADD COLUMN IF NOT EXISTS discount_offered boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS discount_offered_at timestamptz,
  ADD COLUMN IF NOT EXISTS discount_deadline timestamptz,
  ADD COLUMN IF NOT EXISTS nurture_revisit_at timestamptz,
  ADD COLUMN IF NOT EXISTS close_file_reply text;

-- Backfill journey_entered_at safely where null
UPDATE public.leads
SET journey_entered_at = COALESCE(date_captured, created_at, NOW())
WHERE journey_entered_at IS NULL;

-- 2. Indexes for funnel queries, overdue checks, and active-lead scans
CREATE INDEX IF NOT EXISTS idx_leads_crm_stage ON public.leads (crm_stage);
CREATE INDEX IF NOT EXISTS idx_leads_next_step_at ON public.leads (next_step_at);
CREATE INDEX IF NOT EXISTS idx_leads_journey_entered_at ON public.leads (journey_entered_at);
CREATE INDEX IF NOT EXISTS idx_leads_active_journey
  ON public.leads (journey_entered_at, next_step_at)
  WHERE exited_at IS NULL;

-- 3. Trigger function to initialize Lead Journey defaults on new inserts
-- Wrapped in EXCEPTION handler so live lead ingestion can NEVER fail.
CREATE OR REPLACE FUNCTION public.set_leads_journey_defaults()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  v_entered_at timestamptz;
BEGIN
  v_entered_at := COALESCE(NEW.journey_entered_at, NEW.date_captured, NEW.created_at, NOW());

  UPDATE public.leads
  SET
    journey_entered_at = COALESCE(journey_entered_at, v_entered_at),
    next_step = COALESCE(next_step, 'First call'),
    next_step_at = COALESCE(next_step_at, v_entered_at + interval '5 minutes'),
    next_step_type = COALESCE(next_step_type, 'Call')
  WHERE id = NEW.id
    AND (journey_entered_at IS NULL OR next_step IS NULL OR next_step_at IS NULL);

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

-- 4. Security-invoker Lead Journey Metrics View (respects caller RLS & leados_access_roster)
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

-- 5. Security-invoker RPC with date range & program filter
CREATE OR REPLACE FUNCTION public.get_lead_journey_metrics(
  p_from timestamptz DEFAULT NULL,
  p_to timestamptz DEFAULT NULL,
  p_program text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY INVOKER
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

COMMIT;
