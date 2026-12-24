-- Migration: Phase 3 Review Fixes (#1, #4, #5, #6, #7, #9, #10, #11, #15, #16, #17)
-- Safe, idempotent migration (safe to run twice).

BEGIN;

-- -------------------------------------------------------------------------
-- #1. Inbound message retry metadata (step, clientSendId, reply spec)
-- -------------------------------------------------------------------------
ALTER TABLE public.whatsapp_messages
  ADD COLUMN IF NOT EXISTS flow_step TEXT,
  ADD COLUMN IF NOT EXISTS flow_client_send_id TEXT,
  ADD COLUMN IF NOT EXISTS flow_reply_spec JSONB;

-- -------------------------------------------------------------------------
-- #5 & #16. Phone normalization: accept 91 + 10-digit Indian mobile (6-9)
-- -------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.normalize_whatsapp_phone(raw_phone text)
RETURNS text
LANGUAGE plpgsql
IMMUTABLE
SET search_path = ''
AS $$
DECLARE
  trimmed text := btrim(coalesce(raw_phone, ''));
  digits text := regexp_replace(trimmed, '[^0-9]', '', 'g');
  rest text;
BEGIN
  IF trimmed = '' OR digits = '' THEN
    RETURN NULL;
  END IF;

  -- Stored number starting with + keeps its country code (strip leading 00 if present)
  IF left(trimmed, 1) = '+' THEN
    rest := regexp_replace(digits, '^00+', '');
    IF rest = '' THEN
      RETURN NULL;
    END IF;
    RETURN '+' || rest;
  END IF;

  -- Stored number starting with 00 keeps its country code
  IF left(trimmed, 2) = '00' THEN
    rest := regexp_replace(digits, '^00+', '');
    IF rest = '' THEN
      RETURN NULL;
    END IF;
    RETURN '+' || rest;
  END IF;

  -- 10-digit Indian mobile (6-9)
  IF digits ~ '^[6-9][0-9]{9}$' THEN
    RETURN '+91' || digits;
  END IF;

  -- 0 + 10-digit Indian mobile (6-9)
  IF digits ~ '^0[6-9][0-9]{9}$' THEN
    RETURN '+91' || substr(digits, 2);
  END IF;

  -- 91 + 10-digit Indian mobile (6-9) without + or 00 (#5)
  IF digits ~ '^91[6-9][0-9]{9}$' THEN
    RETURN '+91' || substr(digits, 3);
  END IF;

  -- Unclear number: do not guess a country
  RETURN NULL;
END;
$$;

-- Keep ingest_leados_lead in agreement with normalize_whatsapp_phone
CREATE OR REPLACE FUNCTION public.ingest_leados_lead(lead_payload jsonb)
RETURNS TABLE (lead_id text, assigned_to text, inserted boolean)
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  canonical_meta_id text := nullif(regexp_replace(btrim(lead_payload->>'meta_lead_id'), '^l:', '', 'i'), '');
  canonical_email text := nullif(lower(btrim(lead_payload->>'email')), '');
  canonical_phone text := public.normalize_whatsapp_phone(lead_payload->>'phone');
  matches text[];
  matched_id text;
  assignment text;
  insert_columns text;
BEGIN
  PERFORM pg_catalog.pg_advisory_xact_lock(864028791, 1);

  IF canonical_meta_id IS NOT NULL THEN
    SELECT array_agg(existing.id ORDER BY existing.id) INTO matches
    FROM public.leads AS existing
    WHERE regexp_replace(btrim(existing.meta_lead_id), '^l:', '', 'i') = canonical_meta_id;
  END IF;

  IF coalesce(cardinality(matches), 0) = 0 THEN
    SELECT array_agg(existing.id ORDER BY existing.id) INTO matches
    FROM public.leads AS existing
    WHERE (canonical_meta_id IS NULL OR nullif(btrim(existing.meta_lead_id), '') IS NULL)
      AND (
        (canonical_email IS NOT NULL AND lower(btrim(existing.email)) = canonical_email)
        OR (canonical_phone IS NOT NULL AND public.normalize_whatsapp_phone(existing.phone) = canonical_phone)
      );
  END IF;

  IF coalesce(cardinality(matches), 0) > 1 THEN
    RAISE EXCEPTION 'Multiple LeadOS records match this submission' USING ERRCODE = '21000';
  END IF;

  matched_id := matches[1];
  IF matched_id IS NOT NULL THEN
    UPDATE public.leads AS existing SET
      meta_lead_id = coalesce(canonical_meta_id, existing.meta_lead_id),
      form_id = coalesce(nullif(existing.form_id, ''), lead_payload->>'form_id'),
      form_name = coalesce(nullif(existing.form_name, ''), lead_payload->>'form_name'),
      meta_campaign = coalesce(nullif(existing.meta_campaign, ''), lead_payload->>'meta_campaign'),
      meta_ad_set = coalesce(nullif(existing.meta_ad_set, ''), lead_payload->>'meta_ad_set'),
      meta_ad = coalesce(nullif(existing.meta_ad, ''), lead_payload->>'meta_ad'),
      campaign_name = coalesce(nullif(existing.campaign_name, ''), lead_payload->>'campaign_name'),
      adset_name = coalesce(nullif(existing.adset_name, ''), lead_payload->>'adset_name'),
      ad_name = coalesce(nullif(existing.ad_name, ''), lead_payload->>'ad_name'),
      answers = coalesce(existing.answers, '{}'::jsonb) || coalesce(lead_payload->'answers', '{}'::jsonb),
      form_answers = coalesce(existing.form_answers, '{}'::jsonb) ||
        coalesce(lead_payload->'form_answers', '{}'::jsonb) || coalesce(lead_payload->'answers', '{}'::jsonb),
      is_qualified = coalesce((lead_payload->>'is_qualified')::boolean, existing.is_qualified),
      qualification_reason = coalesce(nullif(lead_payload->>'qualification_reason', ''), existing.qualification_reason),
      updated_at = now()
    WHERE existing.id = matched_id
    RETURNING existing.assigned_salesperson INTO assignment;

    RETURN QUERY SELECT matched_id, assignment, false;
    RETURN;
  END IF;

  lead_payload := lead_payload || jsonb_build_object('meta_lead_id', canonical_meta_id);
  IF lead_payload ? 'answers' AND NOT lead_payload ? 'form_answers' THEN
    lead_payload := lead_payload || jsonb_build_object('form_answers', lead_payload->'answers');
  END IF;

  SELECT string_agg(format('%I', attribute.attname), ', ' ORDER BY attribute.attnum)
    INTO insert_columns
  FROM pg_catalog.pg_attribute AS attribute
  WHERE attribute.attrelid = 'public.leads'::regclass
    AND attribute.attnum > 0 AND NOT attribute.attisdropped
    AND lead_payload ? attribute.attname;

  EXECUTE format(
    'INSERT INTO public.leads (%1$s)
     SELECT %1$s FROM jsonb_populate_record(NULL::public.leads, $1)
     RETURNING id, assigned_salesperson',
    insert_columns
  ) USING lead_payload INTO matched_id, assignment;

  RETURN QUERY SELECT matched_id, assignment, true;
END;
$$;

REVOKE ALL ON FUNCTION public.ingest_leados_lead(jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.ingest_leados_lead(jsonb) TO service_role;

-- -------------------------------------------------------------------------
-- #6. Atomic message + conversation unread/timestamp application
-- -------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.apply_whatsapp_message_to_conversation(
  p_msg_id text,
  p_conv_id text,
  p_unread_delta integer DEFAULT 0,
  p_incoming_at timestamptz DEFAULT NULL,
  p_outgoing_at timestamptz DEFAULT NULL,
  p_contact_name text DEFAULT NULL,
  p_meta_user_id text DEFAULT NULL,
  p_pause_automation boolean DEFAULT false
)
RETURNS boolean
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  v_already_applied boolean;
BEGIN
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('conv:' || coalesce(p_conv_id, '')));

  SELECT m.applied_to_conversation
  INTO v_already_applied
  FROM public.whatsapp_messages m
  WHERE m.id = p_msg_id
  FOR UPDATE;

  IF NOT FOUND OR coalesce(v_already_applied, false) THEN
    RETURN false;
  END IF;

  UPDATE public.whatsapp_messages
  SET applied_to_conversation = true
  WHERE id = p_msg_id;

  UPDATE public.whatsapp_conversations
  SET
    unread_count = greatest(0, unread_count + coalesce(p_unread_delta, 0)),
    last_incoming_at = CASE
      WHEN p_incoming_at IS NULL THEN last_incoming_at
      WHEN last_incoming_at IS NULL THEN p_incoming_at
      ELSE greatest(last_incoming_at, p_incoming_at)
    END,
    last_outgoing_at = CASE
      WHEN p_outgoing_at IS NULL THEN last_outgoing_at
      WHEN last_outgoing_at IS NULL THEN p_outgoing_at
      ELSE greatest(last_outgoing_at, p_outgoing_at)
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

  RETURN true;
END;
$$;

REVOKE ALL ON FUNCTION public.apply_whatsapp_message_to_conversation(text, text, integer, timestamptz, timestamptz, text, text, boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.apply_whatsapp_message_to_conversation(text, text, integer, timestamptz, timestamptz, text, text, boolean) TO service_role;

-- -------------------------------------------------------------------------
-- #10. Lock wamid in both finalize_whatsapp_send and record_whatsapp_status_event
-- -------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.finalize_whatsapp_send(
  p_msg_id text,
  p_wa_message_id text,
  p_raw_payload jsonb DEFAULT '{}'::jsonb,
  p_status_at timestamptz DEFAULT now()
)
RETURNS TABLE (delivery_status text, delivery_status_at timestamptz, error_message text)
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  v_final_status text := 'sent';
  v_final_at timestamptz := coalesce(p_status_at, now());
  v_final_err text := '';
  v_pending record;
  v_pending_rank integer := 0;
  v_sent_rank integer := 1;
BEGIN
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('wamid:' || coalesce(p_wa_message_id, '')));

  UPDATE public.whatsapp_messages m
  SET wa_message_id = p_wa_message_id,
      delivery_status = 'sent',
      delivery_status_at = v_final_at,
      raw_payload = coalesce(p_raw_payload, '{}'::jsonb)
  WHERE m.id = p_msg_id;

  SELECT ps.*
  INTO v_pending
  FROM public.whatsapp_pending_statuses ps
  WHERE ps.wa_message_id = p_wa_message_id;

  IF FOUND THEN
    v_pending_rank := CASE v_pending.status
      WHEN 'delivered' THEN 2
      WHEN 'read' THEN 3
      WHEN 'received' THEN 3
      WHEN 'failed' THEN 1
      ELSE 0
    END;

    IF v_pending.status = 'failed' OR v_pending_rank > v_sent_rank THEN
      v_final_status := v_pending.status;
      v_final_at := coalesce(v_pending.status_at, v_final_at);
      v_final_err := coalesce(v_pending.error_message, '');

      UPDATE public.whatsapp_messages m
      SET delivery_status = v_final_status,
          delivery_status_at = v_final_at,
          error_message = CASE WHEN v_final_err <> '' THEN v_final_err ELSE m.error_message END
      WHERE m.id = p_msg_id;
    END IF;

    DELETE FROM public.whatsapp_pending_statuses ps
    WHERE ps.wa_message_id = p_wa_message_id;
  END IF;

  RETURN QUERY SELECT v_final_status, v_final_at, v_final_err;
END;
$$;

CREATE OR REPLACE FUNCTION public.record_whatsapp_status_event(
  p_wa_message_id text,
  p_status text,
  p_status_at timestamptz,
  p_error_message text DEFAULT '',
  p_raw_payload jsonb DEFAULT '{}'::jsonb
)
RETURNS TABLE (applied boolean, buffered boolean)
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  v_msg record;
  v_cur_rank integer;
  v_new_rank integer;
  v_pend record;
  v_pend_rank integer;
BEGIN
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('wamid:' || coalesce(p_wa_message_id, '')));

  v_new_rank := CASE p_status
    WHEN 'sent' THEN 1
    WHEN 'delivered' THEN 2
    WHEN 'read' THEN 3
    WHEN 'received' THEN 3
    WHEN 'failed' THEN 1
    ELSE 0
  END;

  SELECT m.id, m.delivery_status
  INTO v_msg
  FROM public.whatsapp_messages m
  WHERE m.wa_message_id = p_wa_message_id;

  IF FOUND THEN
    v_cur_rank := CASE v_msg.delivery_status
      WHEN 'sent' THEN 1
      WHEN 'delivered' THEN 2
      WHEN 'read' THEN 3
      WHEN 'received' THEN 3
      WHEN 'failed' THEN 1
      ELSE 0
    END;

    IF (p_status = 'failed' AND v_cur_rank < 2) OR (p_status <> 'failed' AND v_new_rank > v_cur_rank) THEN
      UPDATE public.whatsapp_messages
      SET delivery_status = p_status,
          delivery_status_at = coalesce(p_status_at, now()),
          error_message = CASE WHEN coalesce(p_error_message, '') <> '' THEN p_error_message ELSE error_message END
      WHERE id = v_msg.id;
      RETURN QUERY SELECT true, false;
      RETURN;
    END IF;

    RETURN QUERY SELECT false, false;
    RETURN;
  END IF;

  -- Message ID not yet saved: buffer in whatsapp_pending_statuses without moving backwards
  SELECT ps.wa_message_id, ps.status
  INTO v_pend
  FROM public.whatsapp_pending_statuses ps
  WHERE ps.wa_message_id = p_wa_message_id;

  IF FOUND THEN
    v_pend_rank := CASE v_pend.status
      WHEN 'sent' THEN 1
      WHEN 'delivered' THEN 2
      WHEN 'read' THEN 3
      WHEN 'received' THEN 3
      WHEN 'failed' THEN 1
      ELSE 0
    END;
    IF (p_status = 'failed' AND v_pend_rank < 2) OR (p_status <> 'failed' AND v_new_rank > v_pend_rank) THEN
      UPDATE public.whatsapp_pending_statuses
      SET status = p_status,
          status_at = coalesce(p_status_at, now()),
          error_message = coalesce(p_error_message, ''),
          raw_payload = coalesce(p_raw_payload, '{}'::jsonb),
          updated_at = now()
      WHERE wa_message_id = p_wa_message_id;
    END IF;
  ELSE
    INSERT INTO public.whatsapp_pending_statuses (
      wa_message_id, status, status_at, error_message, raw_payload, updated_at
    )
    VALUES (
      p_wa_message_id, p_status, coalesce(p_status_at, now()), coalesce(p_error_message, ''), coalesce(p_raw_payload, '{}'::jsonb), now()
    );
  END IF;

  RETURN QUERY SELECT false, true;
END;
$$;

REVOKE ALL ON FUNCTION public.record_whatsapp_status_event(text, text, timestamptz, text, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.record_whatsapp_status_event(text, text, timestamptz, text, jsonb) TO service_role;

-- -------------------------------------------------------------------------
-- #4 & #7 & #9. Booking slot return + needs_review + atomic admin reschedule
-- -------------------------------------------------------------------------
ALTER TABLE public.call_bookings
  ADD COLUMN IF NOT EXISTS needs_review BOOLEAN NOT NULL DEFAULT false;

DROP FUNCTION IF EXISTS public.book_whatsapp_call_slot(text, text, text, text, timestamptz, timestamptz, text);
CREATE OR REPLACE FUNCTION public.book_whatsapp_call_slot(
  p_booking_id text,
  p_lead_id text,
  p_conversation_id text,
  p_call_owner text,
  p_slot_start timestamptz,
  p_slot_end timestamptz,
  p_notes text DEFAULT ''
)
RETURNS TABLE (booked boolean, reason text, booking_id text, slot_start timestamptz)
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  v_existing record;
BEGIN
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext(coalesce(p_call_owner, 'Maaz')));

  IF p_lead_id IS NOT NULL AND p_lead_id <> '' THEN
    SELECT b.id, b.slot_start INTO v_existing
    FROM public.call_bookings b
    WHERE b.lead_id = p_lead_id
      AND b.status = 'booked'
    LIMIT 1;

    IF FOUND THEN
      RETURN QUERY SELECT false, 'already_booked'::text, v_existing.id, v_existing.slot_start;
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
    RETURN QUERY SELECT false, 'slot_taken'::text, NULL::text, NULL::timestamptz;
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

  RETURN QUERY SELECT true, 'booked'::text, p_booking_id, p_slot_start;
EXCEPTION
  WHEN unique_violation THEN
    SELECT b.id, b.slot_start INTO v_existing
    FROM public.call_bookings b
    WHERE b.lead_id = p_lead_id AND b.status = 'booked'
    LIMIT 1;
    RETURN QUERY SELECT false, 'already_booked'::text, v_existing.id, v_existing.slot_start;
  WHEN exclusion_violation THEN
    RETURN QUERY SELECT false, 'slot_taken'::text, NULL::text, NULL::timestamptz;
END;
$$;

REVOKE ALL ON FUNCTION public.book_whatsapp_call_slot(text, text, text, text, timestamptz, timestamptz, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.book_whatsapp_call_slot(text, text, text, text, timestamptz, timestamptz, text) TO service_role;

CREATE OR REPLACE FUNCTION public.admin_reschedule_call_booking(
  p_booking_id text,
  p_new_booking_id text,
  p_new_slot_start timestamptz,
  p_new_slot_end timestamptz,
  p_notes text,
  p_admin_email text
)
RETURNS SETOF public.call_bookings
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  v_existing public.call_bookings%ROWTYPE;
  v_created public.call_bookings%ROWTYPE;
BEGIN
  SELECT * INTO v_existing
  FROM public.call_bookings
  WHERE id = p_booking_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Booking "%" not found.', p_booking_id;
  END IF;

  UPDATE public.call_bookings
  SET status = 'cancelled',
      updated_by = p_admin_email,
      updated_at = now()
  WHERE id = p_booking_id;

  INSERT INTO public.call_bookings (
    id, lead_id, conversation_id, call_owner, slot_start, slot_end,
    status, rescheduled_from_id, notes, updated_by, created_at, updated_at
  )
  VALUES (
    p_new_booking_id,
    v_existing.lead_id,
    v_existing.conversation_id,
    v_existing.call_owner,
    p_new_slot_start,
    p_new_slot_end,
    'booked',
    p_booking_id,
    coalesce(nullif(p_notes, ''), v_existing.notes, ''),
    p_admin_email,
    now(),
    now()
  )
  RETURNING * INTO v_created;

  RETURN NEXT v_created;
END;
$$;

REVOKE ALL ON FUNCTION public.admin_reschedule_call_booking(text, text, timestamptz, timestamptz, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.admin_reschedule_call_booking(text, text, timestamptz, timestamptz, text, text) TO service_role;

-- -------------------------------------------------------------------------
-- #11. Repair damaged exclusions from 20261226 and flag ambiguous ones
-- -------------------------------------------------------------------------
ALTER TABLE public.whatsapp_exclusions
  ADD COLUMN IF NOT EXISTS needs_review BOOLEAN NOT NULL DEFAULT false;

-- Repair rows like +910... or +911... through +915... that 20261226 prefixed with +91
UPDATE public.whatsapp_exclusions ex
SET phone = '+' || substr(ex.phone, 4),
    needs_review = false
WHERE ex.phone ~ '^\+91[0-5][0-9]{9}$'
  AND NOT EXISTS (
    SELECT 1 FROM public.whatsapp_exclusions other
    WHERE other.id <> ex.id AND other.phone = '+' || substr(ex.phone, 4)
  );

-- Delete any duplicate damaged row where the repaired foreign number already exists
DELETE FROM public.whatsapp_exclusions ex
WHERE ex.phone ~ '^\+91[0-5][0-9]{9}$'
  AND EXISTS (
    SELECT 1 FROM public.whatsapp_exclusions other
    WHERE other.id <> ex.id AND other.phone = '+' || substr(ex.phone, 4)
  );

-- Flag ambiguous +9165... / +9160... rows created before 20261227 that could be SG (+65) or other foreign 10-digit numbers
UPDATE public.whatsapp_exclusions
SET needs_review = true,
    reason = CASE
      WHEN coalesce(reason, '') = '' THEN 'Verify country code (legacy exclusion)'
      ELSE reason
    END
WHERE phone ~ '^\+916[0-9]{9}$'
  AND created_at < '2026-12-27T00:00:00Z'::timestamptz
  AND needs_review = false;

-- -------------------------------------------------------------------------
-- #15. Lease owner token for WhatsApp tick
-- -------------------------------------------------------------------------
ALTER TABLE public.whatsapp_settings
  ADD COLUMN IF NOT EXISTS tick_lease_owner TEXT;

DROP FUNCTION IF EXISTS public.acquire_whatsapp_tick_lease(integer);
CREATE OR REPLACE FUNCTION public.acquire_whatsapp_tick_lease(
  p_lease_seconds integer DEFAULT 180,
  p_owner text DEFAULT ''
)
RETURNS boolean
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  v_acquired boolean := false;
BEGIN
  UPDATE public.whatsapp_settings
  SET tick_locked_until = now() + (greatest(p_lease_seconds, 10) || ' seconds')::interval,
      tick_lease_owner = nullif(btrim(p_owner), '')
  WHERE id = 'default'
    AND (tick_locked_until IS NULL OR tick_locked_until < now());

  GET DIAGNOSTICS v_acquired = ROW_COUNT;
  RETURN v_acquired;
END;
$$;

DROP FUNCTION IF EXISTS public.release_whatsapp_tick_lease();
CREATE OR REPLACE FUNCTION public.release_whatsapp_tick_lease(p_owner text DEFAULT '')
RETURNS void
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  UPDATE public.whatsapp_settings
  SET tick_locked_until = NULL,
      tick_lease_owner = NULL
  WHERE id = 'default'
    AND (tick_lease_owner IS NULL OR tick_lease_owner = nullif(btrim(p_owner), ''));
END;
$$;

REVOKE ALL ON FUNCTION public.acquire_whatsapp_tick_lease(integer, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.acquire_whatsapp_tick_lease(integer, text) TO service_role;
REVOKE ALL ON FUNCTION public.release_whatsapp_tick_lease(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.release_whatsapp_tick_lease(text) TO service_role;

-- -------------------------------------------------------------------------
-- #17. Clean up redundant condition in conversation RBAC trigger
-- -------------------------------------------------------------------------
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
