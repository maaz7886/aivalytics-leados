BEGIN;

ALTER TABLE public.leads
  ADD COLUMN IF NOT EXISTS form_name TEXT,
  ADD COLUMN IF NOT EXISTS form_answers JSONB DEFAULT '{}'::jsonb,
  ADD COLUMN IF NOT EXISTS assigned_at TIMESTAMPTZ;

CREATE OR REPLACE FUNCTION public.ingest_leados_lead(lead_payload jsonb)
RETURNS TABLE (lead_id text, assigned_to text, inserted boolean)
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  canonical_meta_id text := nullif(regexp_replace(btrim(lead_payload->>'meta_lead_id'), '^l:', '', 'i'), '');
  canonical_email text := nullif(lower(btrim(lead_payload->>'email')), '');
  canonical_phone text := nullif(regexp_replace(
    regexp_replace(lead_payload->>'phone', '[^0-9]', '', 'g'),
    '^(91|0)([0-9]{10})$', '\2'), '');
  matches text[];
  matched_id text;
  assignment text;
  insert_columns text;
BEGIN
  -- Both feeds take the same transaction lock before resolving identities.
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
        lower(btrim(existing.email)) = canonical_email
        OR regexp_replace(regexp_replace(existing.phone, '[^0-9]', '', 'g'),
          '^(91|0)([0-9]{10})$', '\2') = canonical_phone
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

  -- Select only supplied columns so defaults apply to other fields. Names
  -- come from the table catalog and are quoted. Values are bound separately.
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

COMMIT;
