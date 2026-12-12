-- Run after verified team sign-ins and service-role Google Sheets sync pass.
BEGIN;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.leados_access_roster WHERE role = 'admin')
     OR NOT EXISTS (SELECT 1 FROM public.leados_access_roster WHERE role = 'sales')
     OR EXISTS (
       SELECT 1 FROM public.leados_access_roster AS roster
       WHERE NOT EXISTS (
         SELECT 1 FROM auth.users AS account
         WHERE lower(account.email) = roster.email AND account.email_confirmed_at IS NOT NULL
       )
     )
  THEN
    RAISE EXCEPTION 'Verify administrator and salesperson Auth accounts before enforcing lead access';
  END IF;
END;
$$;

ALTER TABLE public.leads ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.leads FROM PUBLIC, anon;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.leads TO authenticated, service_role;

DROP POLICY IF EXISTS "Require registered LeadOS reader" ON public.leads;
DROP POLICY IF EXISTS "Require registered LeadOS editor" ON public.leads;
DROP POLICY IF EXISTS "Require LeadOS administrator for inserts" ON public.leads;
DROP POLICY IF EXISTS "Require LeadOS administrator for deletes" ON public.leads;
DROP POLICY IF EXISTS "Allow authenticated LeadOS access" ON public.leads;

-- Restrictive policies apply even if legacy permissive policies are present.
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

CREATE POLICY "Allow authenticated LeadOS access" ON public.leads
  FOR ALL TO authenticated USING (true) WITH CHECK (true);

COMMIT;
