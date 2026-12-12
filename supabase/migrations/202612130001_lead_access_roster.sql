BEGIN;

CREATE TABLE IF NOT EXISTS public.leados_access_roster (
  email text PRIMARY KEY CHECK (email = lower(btrim(email))),
  role text NOT NULL CHECK (role IN ('admin', 'sales')),
  assigned_salesperson text,
  CHECK (role = 'admin' OR nullif(btrim(assigned_salesperson), '') IS NOT NULL)
);

ALTER TABLE public.leados_access_roster ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.leados_access_roster FROM PUBLIC, anon, authenticated;

INSERT INTO public.leados_access_roster (email, role)
VALUES ('maazapatel123@gmail.com', 'admin')
ON CONFLICT (email) DO NOTHING;

CREATE OR REPLACE FUNCTION public.current_leados_access()
RETURNS TABLE (user_role text, salesperson text)
LANGUAGE sql
STABLE SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT roster.role, roster.assigned_salesperson
  FROM public.leados_access_roster AS roster
  JOIN auth.users AS account ON roster.email = lower(account.email)
  WHERE account.id = auth.uid() AND account.email_confirmed_at IS NOT NULL
$$;

REVOKE ALL ON FUNCTION public.current_leados_access() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.current_leados_access() TO authenticated;

COMMIT;
