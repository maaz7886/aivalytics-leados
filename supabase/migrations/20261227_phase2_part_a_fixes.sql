-- Migration: Phase 2 Part A Fixes (A1-A5)
-- Safe, idempotent migration (safe to run twice).

BEGIN;

-- -------------------------------------------------------------------------
-- A1. Fix normalize_whatsapp_phone: never guess +91 for foreign/unclear numbers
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

  -- Stored number starting with + keeps its country code
  IF left(trimmed, 1) = '+' THEN
    RETURN '+' || digits;
  END IF;

  -- Stored number starting with 00 keeps its country code
  IF left(trimmed, 2) = '00' THEN
    rest := regexp_replace(digits, '^00+', '');
    IF rest = '' THEN
      RETURN NULL;
    END IF;
    RETURN '+' || rest;
  END IF;

  -- Add +91 ONLY to 10-digit Indian mobile (6-9) or 0 + 10-digit Indian mobile
  IF digits ~ '^[6-9][0-9]{9}$' THEN
    RETURN '+91' || digits;
  END IF;

  IF digits ~ '^0[6-9][0-9]{9}$' THEN
    RETURN '+91' || substr(digits, 2);
  END IF;

  -- Unclear number: do not guess a country
  RETURN NULL;
END;
$$;

-- Update ingest_leados_lead so foreign numbers never collide with Indian numbers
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
-- A4. Atomic finalize_whatsapp_send + monotonic pending status cleanup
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
  -- 1. Save the WhatsApp message ID first
  UPDATE public.whatsapp_messages m
  SET wa_message_id = p_wa_message_id,
      delivery_status = 'sent',
      delivery_status_at = v_final_at,
      raw_payload = coalesce(p_raw_payload, '{}'::jsonb)
  WHERE m.id = p_msg_id;

  -- 2. Apply any pending status that arrived before the ID was saved (never moving backwards)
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

    -- 3. Delete the consumed pending status atomically
    DELETE FROM public.whatsapp_pending_statuses ps
    WHERE ps.wa_message_id = p_wa_message_id;
  END IF;

  RETURN QUERY SELECT v_final_status, v_final_at, v_final_err;
END;
$$;

REVOKE ALL ON FUNCTION public.finalize_whatsapp_send(text, text, jsonb, timestamptz) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.finalize_whatsapp_send(text, text, jsonb, timestamptz) TO service_role;

CREATE OR REPLACE FUNCTION public.cleanup_old_whatsapp_pending_statuses()
RETURNS integer
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  v_deleted integer := 0;
BEGIN
  DELETE FROM public.whatsapp_pending_statuses
  WHERE updated_at < now() - interval '7 days';
  GET DIAGNOSTICS v_deleted = ROW_COUNT;
  RETURN v_deleted;
END;
$$;

REVOKE ALL ON FUNCTION public.cleanup_old_whatsapp_pending_statuses() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.cleanup_old_whatsapp_pending_statuses() TO service_role;

-- -------------------------------------------------------------------------
-- A5. Deduplicate exclusions before normalizing & enforce unique normalized phone
-- -------------------------------------------------------------------------
DELETE FROM public.whatsapp_exclusions a
USING public.whatsapp_exclusions b
WHERE a.ctid > b.ctid
  AND public.normalize_whatsapp_phone(a.phone) IS NOT NULL
  AND public.normalize_whatsapp_phone(a.phone) = public.normalize_whatsapp_phone(b.phone);

UPDATE public.whatsapp_exclusions
SET phone = public.normalize_whatsapp_phone(phone)
WHERE public.normalize_whatsapp_phone(phone) IS NOT NULL
  AND phone IS DISTINCT FROM public.normalize_whatsapp_phone(phone);

CREATE UNIQUE INDEX IF NOT EXISTS idx_wa_exclusions_phone_unique
  ON public.whatsapp_exclusions (phone);

-- -------------------------------------------------------------------------
-- A5. Server-side updated_at on whatsapp_conversations for sales updates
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
       AND NEW.reminder_at IS NOT DISTINCT FROM OLD.reminder_at
       AND NEW.reminder_sent IS NOT DISTINCT FROM OLD.reminder_sent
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
