-- Undo Script: Revert Phase 1 RBAC & RLS Changes Without Losing Post-Release Data
-- Safe, idempotent (safe to run twice), zero data deletion, and NEVER reopens PUBLIC or anon.
-- Requires public.current_leados_access() so non-roster logins are always blocked.
-- Keeps duplicate_lead_reviews and audit_logs admin-only.

BEGIN;

-- Fail fast before changing anything if public.current_leados_access() is missing
DO $$
BEGIN
  IF to_regprocedure('public.current_leados_access()') IS NULL THEN
    RAISE EXCEPTION 'public.current_leados_access() does not exist. Aborting undo before making any changes.';
  END IF;
END $$;

-- -------------------------------------------------------------------------
-- 1. Restore pre-release restrictive RLS on public.leads (no data touched)
-- -------------------------------------------------------------------------
DO $$
DECLARE
  pol record;
BEGIN
  IF to_regclass('public.leads') IS NOT NULL THEN
    ALTER TABLE public.leads ENABLE ROW LEVEL SECURITY;
    REVOKE ALL ON TABLE public.leads FROM PUBLIC, anon;
    GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.leads TO authenticated, service_role;

    FOR pol IN
      SELECT policyname
      FROM pg_policies
      WHERE schemaname = 'public' AND tablename = 'leads'
    LOOP
      EXECUTE format('DROP POLICY IF EXISTS %I ON public.leads', pol.policyname);
    END LOOP;

    CREATE POLICY "Service role all leads" ON public.leads
      FOR ALL TO service_role USING (true) WITH CHECK (true);

    CREATE POLICY "Allow authenticated LeadOS access" ON public.leads
      FOR ALL TO authenticated USING (true) WITH CHECK (true);

    CREATE POLICY "Require registered LeadOS reader" ON public.leads
      AS RESTRICTIVE FOR SELECT TO authenticated
      USING (EXISTS (
        SELECT 1 FROM public.current_leados_access() AS access
        WHERE access.user_role = 'admin'
           OR lower(btrim(leads.assigned_salesperson)) = lower(btrim(access.salesperson))
      ));

    CREATE POLICY "Require registered LeadOS editor" ON public.leads
      AS RESTRICTIVE FOR UPDATE TO authenticated
      USING (EXISTS (
        SELECT 1 FROM public.current_leados_access() AS access
        WHERE access.user_role = 'admin'
           OR lower(btrim(leads.assigned_salesperson)) = lower(btrim(access.salesperson))
      ))
      WITH CHECK (EXISTS (
        SELECT 1 FROM public.current_leados_access() AS access
        WHERE access.user_role = 'admin'
           OR lower(btrim(leads.assigned_salesperson)) = lower(btrim(access.salesperson))
      ));

    CREATE POLICY "Require LeadOS administrator for inserts" ON public.leads
      AS RESTRICTIVE FOR INSERT TO authenticated
      WITH CHECK (EXISTS (
        SELECT 1 FROM public.current_leados_access() AS access WHERE access.user_role = 'admin'
      ));

    CREATE POLICY "Require LeadOS administrator for deletes" ON public.leads
      AS RESTRICTIVE FOR DELETE TO authenticated
      USING (EXISTS (
        SELECT 1 FROM public.current_leados_access() AS access WHERE access.user_role = 'admin'
      ));
  END IF;
END $$;

-- -------------------------------------------------------------------------
-- 2. Revert RBAC policies on all 22 non-leads tables:
--    - PUBLIC and anon stay revoked
--    - duplicate_lead_reviews & audit_logs stay admin-only
--    - Other 20 tables require a matching row in public.current_leados_access()
-- -------------------------------------------------------------------------
DO $$
DECLARE
  t text;
  pol record;
  admin_only_tables text[] := ARRAY[
    'audit_logs',
    'duplicate_lead_reviews'
  ];
  roster_tables text[] := ARRAY[
    'calls',
    'tasks',
    'programs',
    'lead_timeline',
    'lead_activities',
    'lead_stage_history',
    'integration_sync_logs',
    'profiles',
    'meta_form_schemas',
    'meta_sync_state',
    'import_batches',
    'notes',
    'follow_ups',
    'objections',
    'lead_objections',
    'ai_evaluations',
    'messages',
    'payments',
    'enrollments',
    'notifications'
  ];
BEGIN
  FOREACH t IN ARRAY admin_only_tables LOOP
    IF to_regclass('public.' || t) IS NOT NULL THEN
      EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
      EXECUTE format('REVOKE ALL ON TABLE public.%I FROM PUBLIC, anon', t);
      EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.%I TO authenticated, service_role', t);

      FOR pol IN
        SELECT policyname
        FROM pg_policies
        WHERE schemaname = 'public' AND tablename = t
      LOOP
        EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I', pol.policyname, t);
      END LOOP;

      EXECUTE format(
        'CREATE POLICY %I ON public.%I FOR ALL TO service_role USING (true) WITH CHECK (true)',
        'Service role all ' || t, t
      );

      EXECUTE format(
        'CREATE POLICY %I ON public.%I FOR ALL TO authenticated
         USING (EXISTS (SELECT 1 FROM public.current_leados_access() AS a WHERE a.user_role = ''admin''))
         WITH CHECK (EXISTS (SELECT 1 FROM public.current_leados_access() AS a WHERE a.user_role = ''admin''))',
        'Undo admin only ' || t, t
      );
    END IF;
  END LOOP;

  FOREACH t IN ARRAY roster_tables LOOP
    IF to_regclass('public.' || t) IS NOT NULL THEN
      EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
      EXECUTE format('REVOKE ALL ON TABLE public.%I FROM PUBLIC, anon', t);
      EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.%I TO authenticated, service_role', t);

      FOR pol IN
        SELECT policyname
        FROM pg_policies
        WHERE schemaname = 'public' AND tablename = t
      LOOP
        EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I', pol.policyname, t);
      END LOOP;

      EXECUTE format(
        'CREATE POLICY %I ON public.%I FOR ALL TO service_role USING (true) WITH CHECK (true)',
        'Service role all ' || t, t
      );

      EXECUTE format(
        'CREATE POLICY %I ON public.%I FOR ALL TO authenticated
         USING (EXISTS (SELECT 1 FROM public.current_leados_access()))
         WITH CHECK (EXISTS (SELECT 1 FROM public.current_leados_access()))',
        'Undo roster access ' || t, t
      );
    END IF;
  END LOOP;
END $$;

COMMIT;
