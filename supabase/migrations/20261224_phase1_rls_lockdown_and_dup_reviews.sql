-- Migration: Phase 1 RLS Lock-Down + Duplicate Lead Review Queue
-- Safe, idempotent migration:
--   1. Drops EVERY existing policy on the 11 Phase 1 tables (including legacy names
--      such as "Allow full access to import_batches") before creating role-based RLS.
--   2. Does NOT drop 20261223 RBAC policies on calls, profiles, lead_activities, or
--      lead_stage_history (only cleans up legacy "Allow public all access on ..." if present).
--   3. Revokes EXECUTE from PUBLIC and anon on public.get_user_name() and public.get_user_role().
--   4. Creates public.duplicate_lead_reviews (admin-only) for SQLSTATE 21000 matches.

BEGIN;

-- -------------------------------------------------------------------------
-- 1. Drop ALL existing policies on the 11 Phase 1 tables & lock down grants
-- -------------------------------------------------------------------------
DO $$
DECLARE
  t text;
  pol record;
  phase1_only_tables text[] := ARRAY[
    'import_batches',
    'notes',
    'follow_ups',
    'objections',
    'lead_objections',
    'ai_evaluations',
    'messages',
    'payments',
    'enrollments',
    'audit_logs',
    'notifications'
  ];
  naeem_managed_tables text[] := ARRAY[
    'profiles',
    'lead_activities',
    'lead_stage_history',
    'calls'
  ];
BEGIN
  FOREACH t IN ARRAY phase1_only_tables LOOP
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
    END IF;
  END LOOP;

  -- Preserve 20261223 RBAC policies on calls/profiles/lead_activities/lead_stage_history;
  -- only ensure legacy "Allow public all access on ..." is absent and PUBLIC/anon are revoked.
  FOREACH t IN ARRAY naeem_managed_tables LOOP
    IF to_regclass('public.' || t) IS NOT NULL THEN
      EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
      EXECUTE format('REVOKE ALL ON TABLE public.%I FROM PUBLIC, anon', t);
      EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.%I TO authenticated, service_role', t);
      EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I', 'Allow public all access on ' || t, t);
    END IF;
  END LOOP;
END $$;

-- -------------------------------------------------------------------------
-- 2. Revoke PUBLIC / anon EXECUTE on legacy SECURITY DEFINER helper functions
-- -------------------------------------------------------------------------
DO $$
BEGIN
  IF to_regprocedure('public.get_user_name()') IS NOT NULL THEN
    REVOKE ALL ON FUNCTION public.get_user_name() FROM PUBLIC, anon;
  END IF;
  IF to_regprocedure('public.get_user_role()') IS NOT NULL THEN
    REVOKE ALL ON FUNCTION public.get_user_role() FROM PUBLIC, anon;
  END IF;
END $$;

-- -------------------------------------------------------------------------
-- 3. Role-Based RLS Policies on the 11 Phase 1 Tables
-- -------------------------------------------------------------------------

-- Admin-only tables: import_batches, audit_logs
DO $$
BEGIN
  IF to_regclass('public.import_batches') IS NOT NULL THEN
    EXECUTE 'CREATE POLICY "LeadOS RBAC admin import_batches" ON public.import_batches
      FOR ALL TO authenticated
      USING (EXISTS (SELECT 1 FROM public.current_leados_access() AS a WHERE a.user_role = ''admin''))
      WITH CHECK (EXISTS (SELECT 1 FROM public.current_leados_access() AS a WHERE a.user_role = ''admin''))';
  END IF;

  IF to_regclass('public.audit_logs') IS NOT NULL THEN
    EXECUTE 'CREATE POLICY "LeadOS RBAC admin audit_logs" ON public.audit_logs
      FOR ALL TO authenticated
      USING (EXISTS (SELECT 1 FROM public.current_leados_access() AS a WHERE a.user_role = ''admin''))
      WITH CHECK (EXISTS (SELECT 1 FROM public.current_leados_access() AS a WHERE a.user_role = ''admin''))';
  END IF;
END $$;

-- Shared reference table: objections (registered readers can SELECT; admin writes)
DO $$
BEGIN
  IF to_regclass('public.objections') IS NOT NULL THEN
    EXECUTE 'CREATE POLICY "LeadOS RBAC select objections" ON public.objections
      FOR SELECT TO authenticated
      USING (EXISTS (SELECT 1 FROM public.current_leados_access()))';
    EXECUTE 'CREATE POLICY "LeadOS RBAC admin write objections" ON public.objections
      FOR ALL TO authenticated
      USING (EXISTS (SELECT 1 FROM public.current_leados_access() AS a WHERE a.user_role = ''admin''))
      WITH CHECK (EXISTS (SELECT 1 FROM public.current_leados_access() AS a WHERE a.user_role = ''admin''))';
  END IF;
END $$;

-- Lead-scoped tables: notes, follow_ups, lead_objections, ai_evaluations, messages, payments, enrollments
DO $$
DECLARE
  t text;
  lead_tables text[] := ARRAY[
    'notes',
    'follow_ups',
    'lead_objections',
    'ai_evaluations',
    'messages',
    'payments',
    'enrollments'
  ];
BEGIN
  FOREACH t IN ARRAY lead_tables LOOP
    IF to_regclass('public.' || t) IS NOT NULL THEN
      EXECUTE format(
        'CREATE POLICY %I ON public.%I FOR SELECT TO authenticated
         USING (
           EXISTS (SELECT 1 FROM public.current_leados_access() AS a WHERE a.user_role = ''admin'')
           OR EXISTS (SELECT 1 FROM public.leads l WHERE l.id = %I.lead_id)
         )',
        'LeadOS RBAC select ' || t, t, t
      );

      EXECUTE format(
        'CREATE POLICY %I ON public.%I FOR INSERT TO authenticated
         WITH CHECK (
           EXISTS (SELECT 1 FROM public.current_leados_access() AS a WHERE a.user_role = ''admin'')
           OR EXISTS (SELECT 1 FROM public.leads l WHERE l.id = %I.lead_id)
         )',
        'LeadOS RBAC write ' || t, t, t
      );

      EXECUTE format(
        'CREATE POLICY %I ON public.%I FOR DELETE TO authenticated
         USING (EXISTS (SELECT 1 FROM public.current_leados_access() AS a WHERE a.user_role = ''admin''))',
        'LeadOS RBAC delete ' || t, t
      );
    END IF;
  END LOOP;
END $$;

-- Notifications: admins see all; sales see/update only their own notifications
DO $$
BEGIN
  IF to_regclass('public.notifications') IS NOT NULL THEN
    EXECUTE 'CREATE POLICY "LeadOS RBAC select notifications" ON public.notifications
      FOR SELECT TO authenticated
      USING (
        EXISTS (SELECT 1 FROM public.current_leados_access() AS a WHERE a.user_role = ''admin'')
        OR user_id = auth.uid()
      )';
    EXECUTE 'CREATE POLICY "LeadOS RBAC update notifications" ON public.notifications
      FOR UPDATE TO authenticated
      USING (
        EXISTS (SELECT 1 FROM public.current_leados_access() AS a WHERE a.user_role = ''admin'')
        OR user_id = auth.uid()
      )
      WITH CHECK (
        EXISTS (SELECT 1 FROM public.current_leados_access() AS a WHERE a.user_role = ''admin'')
        OR user_id = auth.uid()
      )';
    EXECUTE 'CREATE POLICY "LeadOS RBAC admin write notifications" ON public.notifications
      FOR INSERT TO authenticated
      WITH CHECK (EXISTS (SELECT 1 FROM public.current_leados_access() AS a WHERE a.user_role = ''admin''))';
  END IF;
END $$;

-- -------------------------------------------------------------------------
-- 4. Duplicate Lead Review Queue (SQLSTATE 21000 — Admin Review Only)
-- -------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.duplicate_lead_reviews (
  id TEXT PRIMARY KEY,
  source TEXT NOT NULL DEFAULT 'unknown',
  meta_lead_id TEXT,
  full_name TEXT DEFAULT '',
  email TEXT DEFAULT '',
  phone TEXT DEFAULT '',
  form_id TEXT DEFAULT '',
  payload JSONB NOT NULL DEFAULT '{}'::jsonb,
  matched_lead_ids TEXT[] NOT NULL DEFAULT '{}'::text[],
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'resolved', 'dismissed')),
  error_message TEXT DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  resolved_at TIMESTAMPTZ
);

ALTER TABLE public.duplicate_lead_reviews ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.duplicate_lead_reviews FROM PUBLIC, anon;
GRANT ALL ON TABLE public.duplicate_lead_reviews TO service_role;
GRANT SELECT, UPDATE ON TABLE public.duplicate_lead_reviews TO authenticated;

DROP POLICY IF EXISTS "LeadOS RBAC admin duplicate_lead_reviews" ON public.duplicate_lead_reviews;
CREATE POLICY "LeadOS RBAC admin duplicate_lead_reviews" ON public.duplicate_lead_reviews
  FOR ALL TO authenticated
  USING (EXISTS (SELECT 1 FROM public.current_leados_access() AS a WHERE a.user_role = 'admin'))
  WITH CHECK (EXISTS (SELECT 1 FROM public.current_leados_access() AS a WHERE a.user_role = 'admin'));

COMMIT;
