-- Migration: Phase 2 WhatsApp Foundation Fixes (Items 2, 3, 4, 8, 10, 11)
-- Safe, idempotent migration (safe to run twice).

BEGIN;

-- -------------------------------------------------------------------------
-- 1. Normalised phone helper & full-table lead matching RPC (Item 3 & 8)
-- -------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.normalize_whatsapp_phone(raw_phone text)
RETURNS text
LANGUAGE plpgsql
IMMUTABLE
SET search_path = ''
AS $$
DECLARE
  digits text := regexp_replace(coalesce(raw_phone, ''), '[^0-9]', '', 'g');
BEGIN
  IF digits = '' THEN
    RETURN NULL;
  END IF;
  IF length(digits) = 10 THEN
    RETURN '+91' || digits;
  END IF;
  IF length(digits) = 11 AND left(digits, 1) = '0' THEN
    RETURN '+91' || substr(digits, 2);
  END IF;
  RETURN '+' || digits;
END;
$$;

CREATE OR REPLACE FUNCTION public.find_leads_by_whatsapp_phone(norm_phone text)
RETURNS TABLE (
  id text,
  full_name text,
  phone text,
  assigned_salesperson text,
  crm_stage text,
  program_id text
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT
    l.id,
    l.full_name,
    l.phone,
    l.assigned_salesperson,
    l.crm_stage,
    l.program_id
  FROM public.leads l
  WHERE norm_phone IS NOT NULL
    AND norm_phone <> ''
    AND public.normalize_whatsapp_phone(l.phone) = norm_phone
  ORDER BY l.created_at ASC NULLS LAST, l.id ASC;
$$;

REVOKE ALL ON FUNCTION public.find_leads_by_whatsapp_phone(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.find_leads_by_whatsapp_phone(text) TO service_role;

-- Normalise existing & future whatsapp_exclusions.phone values
CREATE OR REPLACE FUNCTION public.normalize_whatsapp_exclusion_phone()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  NEW.phone := coalesce(public.normalize_whatsapp_phone(NEW.phone), btrim(NEW.phone));
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.normalize_whatsapp_exclusion_phone() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_normalize_whatsapp_exclusion_phone ON public.whatsapp_exclusions;
CREATE TRIGGER trg_normalize_whatsapp_exclusion_phone
  BEFORE INSERT OR UPDATE ON public.whatsapp_exclusions
  FOR EACH ROW
  EXECUTE FUNCTION public.normalize_whatsapp_exclusion_phone();

UPDATE public.whatsapp_exclusions
SET phone = public.normalize_whatsapp_phone(phone)
WHERE public.normalize_whatsapp_phone(phone) IS NOT NULL
  AND phone IS DISTINCT FROM public.normalize_whatsapp_phone(phone);

-- -------------------------------------------------------------------------
-- 2. Atomic event claim + retry support (Item 2)
-- -------------------------------------------------------------------------
ALTER TABLE public.whatsapp_events
  ADD COLUMN IF NOT EXISTS processing_started_at TIMESTAMPTZ;

CREATE OR REPLACE FUNCTION public.claim_whatsapp_event(
  p_id text,
  p_event_key text,
  p_phone_number_id text,
  p_event_type text,
  p_payload jsonb,
  p_stale_after_seconds integer DEFAULT 300
)
RETURNS TABLE (claimed boolean, event_id text, status text)
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  v_existing record;
BEGIN
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext(coalesce(p_event_key, p_id)));

  SELECT e.id, e.processing_status, coalesce(e.processing_started_at, e.received_at) AS started_at
  INTO v_existing
  FROM public.whatsapp_events e
  WHERE e.event_key = p_event_key;

  IF NOT FOUND THEN
    INSERT INTO public.whatsapp_events (
      id, event_key, phone_number_id, event_type, payload,
      processing_status, attempts, received_at, processing_started_at
    )
    VALUES (
      p_id, p_event_key, p_phone_number_id, p_event_type, coalesce(p_payload, '{}'::jsonb),
      'pending', 1, NOW(), NOW()
    );
    RETURN QUERY SELECT true, p_id, 'pending'::text;
    RETURN;
  END IF;

  IF v_existing.processing_status IN ('processed', 'ignored') THEN
    RETURN QUERY SELECT false, v_existing.id, v_existing.processing_status;
    RETURN;
  END IF;

  IF v_existing.processing_status = 'failed'
     OR (v_existing.processing_status = 'pending'
         AND v_existing.started_at < NOW() - make_interval(secs => greatest(1, p_stale_after_seconds))) THEN
    UPDATE public.whatsapp_events
    SET processing_status = 'pending',
        processing_started_at = NOW(),
        attempts = attempts + 1,
        last_error = ''
    WHERE id = v_existing.id;
    RETURN QUERY SELECT true, v_existing.id, 'pending'::text;
    RETURN;
  END IF;

  RETURN QUERY SELECT false, v_existing.id, v_existing.processing_status;
END;
$$;

REVOKE ALL ON FUNCTION public.claim_whatsapp_event(text, text, text, text, jsonb, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.claim_whatsapp_event(text, text, text, text, jsonb, integer) TO service_role;

-- -------------------------------------------------------------------------
-- 3. Atomic conversation unread increment & monotonic timestamps (Item 4)
-- -------------------------------------------------------------------------
ALTER TABLE public.whatsapp_messages
  ADD COLUMN IF NOT EXISTS applied_to_conversation BOOLEAN NOT NULL DEFAULT false;

CREATE OR REPLACE FUNCTION public.record_whatsapp_conversation_activity(
  p_conv_id text,
  p_unread_delta integer DEFAULT 0,
  p_incoming_at timestamptz DEFAULT NULL,
  p_outgoing_at timestamptz DEFAULT NULL,
  p_contact_name text DEFAULT NULL,
  p_meta_user_id text DEFAULT NULL,
  p_pause_automation boolean DEFAULT false
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  UPDATE public.whatsapp_conversations
  SET
    unread_count = CASE
      WHEN coalesce(p_unread_delta, 0) > 0 THEN unread_count + p_unread_delta
      ELSE unread_count
    END,
    last_incoming_at = CASE
      WHEN p_incoming_at IS NOT NULL AND (last_incoming_at IS NULL OR p_incoming_at > last_incoming_at)
        THEN p_incoming_at
      ELSE last_incoming_at
    END,
    last_outgoing_at = CASE
      WHEN p_outgoing_at IS NOT NULL AND (last_outgoing_at IS NULL OR p_outgoing_at > last_outgoing_at)
        THEN p_outgoing_at
      ELSE last_outgoing_at
    END,
    contact_name = CASE
      WHEN nullif(btrim(coalesce(p_contact_name, '')), '') IS NOT NULL
           AND nullif(btrim(coalesce(contact_name, '')), '') IS NULL
        THEN p_contact_name
      ELSE contact_name
    END,
    meta_user_id = CASE
      WHEN nullif(btrim(coalesce(p_meta_user_id, '')), '') IS NOT NULL
           AND nullif(btrim(coalesce(meta_user_id, '')), '') IS NULL
        THEN p_meta_user_id
      ELSE meta_user_id
    END,
    automation_status = CASE
      WHEN p_pause_automation THEN 'paused'
      ELSE automation_status
    END,
    updated_at = NOW()
  WHERE id = p_conv_id;
END;
$$;

REVOKE ALL ON FUNCTION public.record_whatsapp_conversation_activity(text, integer, timestamptz, timestamptz, text, text, boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.record_whatsapp_conversation_activity(text, integer, timestamptz, timestamptz, text, text, boolean) TO service_role;

-- -------------------------------------------------------------------------
-- 4. Early/Pending delivery statuses table (Item 10)
-- -------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.whatsapp_pending_statuses (
  wa_message_id TEXT PRIMARY KEY,
  status TEXT NOT NULL CHECK (status IN ('sent', 'delivered', 'read', 'failed')),
  status_at TIMESTAMPTZ NOT NULL,
  error_message TEXT NOT NULL DEFAULT '',
  raw_payload JSONB NOT NULL DEFAULT '{}'::jsonb,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE public.whatsapp_pending_statuses ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.whatsapp_pending_statuses FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.whatsapp_pending_statuses TO service_role;

-- -------------------------------------------------------------------------
-- 5. Lock down sales updates on whatsapp_conversations & revoke trigger fn (Item 11)
-- -------------------------------------------------------------------------
REVOKE ALL ON FUNCTION public.prevent_overlapping_call_bookings() FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.enforce_whatsapp_conversation_update_rbac()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  v_role text;
BEGIN
  -- Server/service_role or superuser (no auth.uid()) bypasses browser column restriction
  IF current_user IN ('service_role', 'postgres') OR auth.uid() IS NULL THEN
    RETURN NEW;
  END IF;

  SELECT a.user_role INTO v_role
  FROM public.current_leados_access() AS a
  LIMIT 1;

  IF v_role = 'admin' THEN
    RETURN NEW;
  END IF;

  IF v_role = 'sales' THEN
    IF NEW.unread_count = 0
       AND NEW.id IS NOT DISTINCT FROM OLD.id
       AND NEW.phone IS NOT DISTINCT FROM OLD.phone
       AND NEW.meta_user_id IS NOT DISTINCT FROM OLD.meta_user_id
       AND NEW.contact_name IS NOT DISTINCT FROM OLD.contact_name
       AND NEW.lead_id IS NOT DISTINCT FROM OLD.lead_id
       AND NEW.step IS NOT DISTINCT FROM OLD.step
       AND NEW.answers IS NOT DISTINCT FROM OLD.answers
       AND NEW.automation_status IS NOT DISTINCT FROM OLD.automation_status
       AND NEW.opted_out IS NOT DISTINCT FROM OLD.opted_out
       AND NEW.opted_out_at IS NOT DISTINCT FROM OLD.opted_out_at
       AND NEW.assignee IS NOT DISTINCT FROM OLD.assignee
       AND NEW.last_incoming_at IS NOT DISTINCT FROM OLD.last_incoming_at
       AND NEW.last_outgoing_at IS NOT DISTINCT FROM OLD.last_outgoing_at
       AND NEW.reminder_at IS NOT DISTINCT FROM OLD.reminder_at
       AND NEW.reminder_sent IS NOT DISTINCT FROM OLD.reminder_sent
       AND NEW.needs_review IS NOT DISTINCT FROM OLD.needs_review
       AND NEW.review_reason IS NOT DISTINCT FROM OLD.review_reason
       AND NEW.created_at IS NOT DISTINCT FROM OLD.created_at
    THEN
      RETURN NEW;
    END IF;
    RAISE EXCEPTION 'Sales users may only set unread_count = 0 on visible conversations'
      USING ERRCODE = '42501';
  END IF;

  RAISE EXCEPTION 'Unauthorized conversation update'
    USING ERRCODE = '42501';
END;
$$;

REVOKE ALL ON FUNCTION public.enforce_whatsapp_conversation_update_rbac() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_enforce_whatsapp_conversation_update_rbac ON public.whatsapp_conversations;
CREATE TRIGGER trg_enforce_whatsapp_conversation_update_rbac
  BEFORE UPDATE ON public.whatsapp_conversations
  FOR EACH ROW
  EXECUTE FUNCTION public.enforce_whatsapp_conversation_update_rbac();

COMMIT;
