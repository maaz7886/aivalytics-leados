-- Migration: Phase 3 WhatsApp Qualification, Call Booking & Reminders
-- Safe, idempotent migration (safe to run twice).

BEGIN;

-- 1. Settings: concurrency lease for scheduled tick
ALTER TABLE public.whatsapp_settings
  ADD COLUMN IF NOT EXISTS tick_locked_until TIMESTAMPTZ;

-- 2. Conversations: Phase 3 tracking columns
ALTER TABLE public.whatsapp_conversations
  ADD COLUMN IF NOT EXISTS last_auto_message_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS question_reply_sent BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS opt_out_confirmation_sent BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS reminder_task_created BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS booking_id TEXT REFERENCES public.call_bookings(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS step_version INTEGER NOT NULL DEFAULT 0;

-- 2b. Messages: track whether Phase 3 flow reply has completed for retry safety
ALTER TABLE public.whatsapp_messages
  ADD COLUMN IF NOT EXISTS flow_processed BOOLEAN NOT NULL DEFAULT false;

-- 3. Call bookings: one active booking per lead + admin outcome metadata
ALTER TABLE public.call_bookings
  ADD COLUMN IF NOT EXISTS rescheduled_from_id TEXT,
  ADD COLUMN IF NOT EXISTS completed_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS updated_by TEXT;

CREATE UNIQUE INDEX IF NOT EXISTS idx_call_bookings_one_active_per_lead
  ON public.call_bookings (lead_id)
  WHERE lead_id IS NOT NULL AND status = 'booked';

-- 4. Leads & Tasks: ensure journey/task columns used by Phase 3 exist
ALTER TABLE IF EXISTS public.tasks
  ADD COLUMN IF NOT EXISTS title TEXT,
  ADD COLUMN IF NOT EXISTS due_date TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS status TEXT DEFAULT 'pending',
  ADD COLUMN IF NOT EXISTS task_type TEXT DEFAULT 'call',
  ADD COLUMN IF NOT EXISTS notes TEXT DEFAULT '';

ALTER TABLE public.leads
  ADD COLUMN IF NOT EXISTS journey_whatsapp_count SMALLINT NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS bant_timeline TEXT,
  ADD COLUMN IF NOT EXISTS bant_budget TEXT,
  ADD COLUMN IF NOT EXISTS next_step TEXT,
  ADD COLUMN IF NOT EXISTS next_step_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS next_step_type TEXT;

-- 5. Atomic call booking RPC (enforces 1 active booking per lead + no owner overlap)
CREATE OR REPLACE FUNCTION public.book_whatsapp_call_slot(
  p_booking_id text,
  p_lead_id text,
  p_conversation_id text,
  p_call_owner text,
  p_slot_start timestamptz,
  p_slot_end timestamptz,
  p_notes text DEFAULT ''
)
RETURNS TABLE (booked boolean, reason text, booking_id text)
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  v_existing_id text;
BEGIN
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext(coalesce(p_call_owner, 'Maaz')));

  IF p_lead_id IS NOT NULL AND p_lead_id <> '' THEN
    SELECT b.id INTO v_existing_id
    FROM public.call_bookings b
    WHERE b.lead_id = p_lead_id
      AND b.status = 'booked'
    LIMIT 1;

    IF v_existing_id IS NOT NULL THEN
      RETURN QUERY SELECT false, 'already_booked'::text, v_existing_id;
      RETURN;
    END IF;
  END IF;

  IF EXISTS (
    SELECT 1
    FROM public.call_bookings b
    WHERE b.call_owner = p_call_owner
      AND b.status IN ('booked', 'blocked')
      AND tstzrange(b.slot_start, b.slot_end, '[)') && tstzrange(p_slot_start, p_slot_end, '[)')
  ) THEN
    RETURN QUERY SELECT false, 'slot_taken'::text, NULL::text;
    RETURN;
  END IF;

  INSERT INTO public.call_bookings (
    id, lead_id, conversation_id, call_owner, slot_start, slot_end, status, notes, created_at, updated_at
  )
  VALUES (
    p_booking_id,
    nullif(p_lead_id, ''),
    nullif(p_conversation_id, ''),
    p_call_owner,
    p_slot_start,
    p_slot_end,
    'booked',
    coalesce(p_notes, ''),
    now(),
    now()
  );

  RETURN QUERY SELECT true, 'booked'::text, p_booking_id;
EXCEPTION
  WHEN unique_violation THEN
    SELECT b.id INTO v_existing_id
    FROM public.call_bookings b
    WHERE b.lead_id = p_lead_id AND b.status = 'booked'
    LIMIT 1;
    RETURN QUERY SELECT false, 'already_booked'::text, v_existing_id;
  WHEN exclusion_violation THEN
    RETURN QUERY SELECT false, 'slot_taken'::text, NULL::text;
END;
$$;

REVOKE ALL ON FUNCTION public.book_whatsapp_call_slot(text, text, text, text, timestamptz, timestamptz, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.book_whatsapp_call_slot(text, text, text, text, timestamptz, timestamptz, text) TO service_role;

-- 6. Atomic tick lease RPC (prevents two concurrent tick runs from sending twice)
CREATE OR REPLACE FUNCTION public.acquire_whatsapp_tick_lease(p_lease_seconds integer DEFAULT 180)
RETURNS boolean
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  v_acquired boolean := false;
BEGIN
  UPDATE public.whatsapp_settings
  SET tick_locked_until = now() + (greatest(p_lease_seconds, 10) || ' seconds')::interval
  WHERE id = 'default'
    AND (tick_locked_until IS NULL OR tick_locked_until < now());

  GET DIAGNOSTICS v_acquired = ROW_COUNT;
  RETURN v_acquired;
END;
$$;

CREATE OR REPLACE FUNCTION public.release_whatsapp_tick_lease()
RETURNS void
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  UPDATE public.whatsapp_settings
  SET tick_locked_until = NULL
  WHERE id = 'default';
END;
$$;

REVOKE ALL ON FUNCTION public.acquire_whatsapp_tick_lease(integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.acquire_whatsapp_tick_lease(integer) TO service_role;
REVOKE ALL ON FUNCTION public.release_whatsapp_tick_lease() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.release_whatsapp_tick_lease() TO service_role;

-- 7. Increment journey_whatsapp_count ONLY for staff messages (LeadOS or phone app)
CREATE OR REPLACE FUNCTION public.increment_lead_whatsapp_count(p_lead_id text)
RETURNS void
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  IF p_lead_id IS NULL OR p_lead_id = '' THEN
    RETURN;
  END IF;
  UPDATE public.leads
  SET journey_whatsapp_count = coalesce(journey_whatsapp_count, 0) + 1,
      updated_at = now()
  WHERE id = p_lead_id;
END;
$$;

REVOKE ALL ON FUNCTION public.increment_lead_whatsapp_count(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.increment_lead_whatsapp_count(text) TO service_role;

-- 8. Update conversation RBAC trigger so sales still only update unread_count = 0
CREATE OR REPLACE FUNCTION public.enforce_whatsapp_conversation_update_rbac()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  v_role text;
BEGIN
  IF current_user IN ('service_role', 'postgres') OR auth.uid() IS NULL THEN
    RETURN NEW;
  END IF;

  SELECT a.user_role INTO v_role
  FROM public.current_leados_access() AS a
  LIMIT 1;

  IF v_role = 'admin' THEN
    NEW.updated_at := now();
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
       AND NEW.last_auto_message_at IS NOT DISTINCT FROM OLD.last_auto_message_at
       AND NEW.reminder_at IS NOT DISTINCT FROM OLD.reminder_at
       AND NEW.reminder_sent IS NOT DISTINCT FROM OLD.reminder_sent
       AND NEW.reminder_task_created IS NOT DISTINCT FROM OLD.reminder_task_created
       AND NEW.question_reply_sent IS NOT DISTINCT FROM OLD.question_reply_sent
       AND NEW.opt_out_confirmation_sent IS NOT DISTINCT FROM OLD.opt_out_confirmation_sent
       AND NEW.booking_id IS NOT DISTINCT FROM OLD.booking_id
       AND NEW.step_version IS NOT DISTINCT FROM OLD.step_version
       AND NEW.unread_count IS DISTINCT FROM 1
       AND NEW.needs_review IS NOT DISTINCT FROM OLD.needs_review
       AND NEW.review_reason IS NOT DISTINCT FROM OLD.review_reason
       AND NEW.created_at IS NOT DISTINCT FROM OLD.created_at
    THEN
      NEW.updated_at := now();
      RETURN NEW;
    END IF;
    RAISE EXCEPTION 'Sales users may only set unread_count = 0 on visible conversations'
      USING ERRCODE = '42501';
  END IF;

  RAISE EXCEPTION 'Unauthorized conversation update'
    USING ERRCODE = '42501';
END;
$$;

COMMIT;
