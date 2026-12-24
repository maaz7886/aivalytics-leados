-- Migration: Phase 5 (WhatsApp leads sheet export + form-only template)
-- Safe, idempotent migration (safe to run twice).

BEGIN;

-- -------------------------------------------------------------------------
-- 1. Settings: when the form template last became able to send, and its name
-- -------------------------------------------------------------------------
ALTER TABLE public.whatsapp_settings
  ADD COLUMN IF NOT EXISTS form_template_enabled_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS form_template_name TEXT NOT NULL DEFAULT 'aipm_start_v1';

-- The cut-off restarts every time sending is switched on again (the template
-- switch, the main switch, or leaving test mode), so leads that arrived while
-- it was off are never messaged later.
CREATE OR REPLACE FUNCTION public.set_form_template_enabled_at()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  IF NEW.form_template_enabled AND NEW.automation_enabled AND (
       NOT OLD.form_template_enabled
       OR NOT OLD.automation_enabled
       OR (OLD.test_mode AND NOT NEW.test_mode)
     ) THEN
    NEW.form_template_enabled_at := now();
  END IF;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.set_form_template_enabled_at() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_whatsapp_settings_form_template_at ON public.whatsapp_settings;
CREATE TRIGGER trg_whatsapp_settings_form_template_at
  BEFORE UPDATE ON public.whatsapp_settings
  FOR EACH ROW
  EXECUTE FUNCTION public.set_form_template_enabled_at();

-- -------------------------------------------------------------------------
-- 2. Conversations: form template tracking + sheet change tracking
-- -------------------------------------------------------------------------
ALTER TABLE public.whatsapp_conversations
  ADD COLUMN IF NOT EXISTS form_template_sent BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS form_template_sent_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS sheet_changed_at TIMESTAMPTZ NOT NULL DEFAULT now();

CREATE INDEX IF NOT EXISTS idx_wa_conv_sheet_changed
  ON public.whatsapp_conversations (sheet_changed_at, id);

CREATE OR REPLACE FUNCTION public.set_whatsapp_sheet_changed_at()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  NEW.sheet_changed_at := clock_timestamp();
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_wa_conv_sheet_changed ON public.whatsapp_conversations;
CREATE TRIGGER trg_wa_conv_sheet_changed
  BEFORE INSERT OR UPDATE ON public.whatsapp_conversations
  FOR EACH ROW
  EXECUTE FUNCTION public.set_whatsapp_sheet_changed_at();

-- A change to a lead or a booking also changes its sheet row. Errors are
-- swallowed so the export can never block saving a lead or a booking.
CREATE OR REPLACE FUNCTION public.touch_whatsapp_sheet_row_from_lead()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  BEGIN
    UPDATE public.whatsapp_conversations
    SET sheet_changed_at = clock_timestamp()
    WHERE lead_id = NEW.id;
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING 'WhatsApp sheet touch failed: %', SQLERRM;
  END;
  RETURN NULL;
END;
$$;

CREATE OR REPLACE FUNCTION public.touch_whatsapp_sheet_row_from_booking()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  BEGIN
    UPDATE public.whatsapp_conversations
    SET sheet_changed_at = clock_timestamp()
    WHERE id = NEW.conversation_id;
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING 'WhatsApp sheet touch failed: %', SQLERRM;
  END;
  RETURN NULL;
END;
$$;

REVOKE ALL ON FUNCTION public.touch_whatsapp_sheet_row_from_lead() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.touch_whatsapp_sheet_row_from_booking() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_leads_touch_wa_sheet ON public.leads;
CREATE TRIGGER trg_leads_touch_wa_sheet
  AFTER UPDATE ON public.leads
  FOR EACH ROW
  WHEN (
    OLD.full_name IS DISTINCT FROM NEW.full_name
    OR OLD.phone IS DISTINCT FROM NEW.phone
    OR OLD.assigned_salesperson IS DISTINCT FROM NEW.assigned_salesperson
    OR OLD.answers IS DISTINCT FROM NEW.answers
    OR OLD.form_answers IS DISTINCT FROM NEW.form_answers
  )
  EXECUTE FUNCTION public.touch_whatsapp_sheet_row_from_lead();

DROP TRIGGER IF EXISTS trg_call_bookings_touch_wa_sheet ON public.call_bookings;
CREATE TRIGGER trg_call_bookings_touch_wa_sheet
  AFTER INSERT OR UPDATE ON public.call_bookings
  FOR EACH ROW
  EXECUTE FUNCTION public.touch_whatsapp_sheet_row_from_booking();

-- Changed rows after a (time, id) position. safe_before lags two minutes so a
-- change that commits late is fetched again instead of being skipped.
CREATE OR REPLACE FUNCTION public.whatsapp_sheet_changes(
  p_since timestamptz DEFAULT NULL,
  p_after_id text DEFAULT '',
  p_limit integer DEFAULT 200
)
RETURNS TABLE (conversation_id text, changed_at text, safe_before text)
LANGUAGE sql
VOLATILE
SET search_path = ''
AS $$
  SELECT
    c.id,
    to_char(c.sheet_changed_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
    to_char((clock_timestamp() - interval '2 minutes') AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')
  FROM public.whatsapp_conversations c
  WHERE c.lead_id IS NOT NULL
    AND (p_since IS NULL OR (c.sheet_changed_at, c.id) > (p_since, coalesce(p_after_id, '')))
  ORDER BY c.sheet_changed_at, c.id
  LIMIT p_limit;
$$;

REVOKE ALL ON FUNCTION public.whatsapp_sheet_changes(timestamptz, text, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.whatsapp_sheet_changes(timestamptz, text, integer) TO service_role;

-- -------------------------------------------------------------------------
-- 3. Form-only template: who is due, and the daily count
-- -------------------------------------------------------------------------
-- Every "do not message" check is in this one query, so if any of them cannot
-- be read the whole call fails and nothing is sent.
CREATE OR REPLACE FUNCTION public.whatsapp_form_template_candidates(
  p_from timestamptz,
  p_to timestamptz,
  p_only_phones text[] DEFAULT NULL,
  p_limit integer DEFAULT 15
)
RETURNS TABLE (lead_id text, phone text)
LANGUAGE sql
STABLE
SET search_path = ''
AS $$
  WITH due AS (
    SELECT l.id, public.normalize_whatsapp_phone(l.phone) AS norm,
           coalesce(l.date_captured, l.created_at) AS arrived
    FROM public.leads l
    WHERE coalesce(l.date_captured, l.created_at) >= p_from
      AND coalesce(l.date_captured, l.created_at) <= p_to
      -- form submissions only, not manual entries, CSV imports or WhatsApp chats
      AND lower(btrim(coalesce(l.source, ''))) IN ('meta ads', 'meta_lead_ads')
      AND (
        nullif(btrim(l.meta_lead_id), '') IS NOT NULL
        OR nullif(btrim(l.form_id), '') IS NOT NULL
        OR coalesce(l.form_answers, '{}'::jsonb) <> '{}'::jsonb
      )
  ),
  blocked AS (
    -- any lead record with the same number that must not be messaged
    SELECT public.normalize_whatsapp_phone(o.phone) AS norm
    FROM public.leads o
    WHERE lower(btrim(coalesce(o.crm_stage, o.status, 'New Lead'))) NOT IN ('new lead', 'call pending', '')
       OR lower(btrim(coalesce(o.status, ''))) IN ('converted', 'payment pending', 'enrolled')
       OR lower(btrim(coalesce(to_jsonb(o)->>'payment_status', ''))) = 'paid'
       OR lower(btrim(coalesce(to_jsonb(o)->>'enrollment_status', ''))) = 'enrolled'
       OR coalesce(nullif(to_jsonb(o)->>'amount_paid', '')::numeric, 0) > 0
       OR coalesce(nullif(to_jsonb(o)->>'journey_whatsapp_count', '')::numeric, 0) > 0
       OR EXISTS (SELECT 1 FROM public.enrollments e WHERE e.lead_id = o.id)
       OR EXISTS (
            SELECT 1 FROM public.payments p
            WHERE p.lead_id = o.id AND lower(btrim(p.status)) IN ('paid', 'completed', 'success')
          )
    UNION
    SELECT public.normalize_whatsapp_phone(x.phone) FROM public.whatsapp_exclusions x
    UNION
    SELECT c.phone FROM public.whatsapp_conversations c
  )
  SELECT d.id, d.norm
  FROM due d
  WHERE d.norm IS NOT NULL
    AND (p_only_phones IS NULL OR d.norm = ANY (p_only_phones))
    AND NOT EXISTS (SELECT 1 FROM blocked b WHERE b.norm = d.norm)
    AND NOT EXISTS (SELECT 1 FROM public.whatsapp_conversations c WHERE c.lead_id = d.id)
  ORDER BY d.arrived, d.id
  LIMIT p_limit;
$$;

REVOKE ALL ON FUNCTION public.whatsapp_form_template_candidates(timestamptz, timestamptz, text[], integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.whatsapp_form_template_candidates(timestamptz, timestamptz, text[], integer) TO service_role;

-- Count automatic template messages since p_since
CREATE OR REPLACE FUNCTION public.count_whatsapp_daily_first_messages(p_since timestamptz)
RETURNS integer
LANGUAGE sql
STABLE
SET search_path = ''
AS $$
  SELECT count(*)::integer
  FROM public.whatsapp_messages m
  WHERE m.direction = 'outbound'
    AND m.message_type = 'template'
    AND m.sender_kind = 'automation'
    AND m.delivery_status IN ('sent', 'delivered', 'read', 'pending', 'uncertain')
    AND m.created_at >= p_since;
$$;

REVOKE ALL ON FUNCTION public.count_whatsapp_daily_first_messages(timestamptz) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.count_whatsapp_daily_first_messages(timestamptz) TO service_role;

COMMIT;
