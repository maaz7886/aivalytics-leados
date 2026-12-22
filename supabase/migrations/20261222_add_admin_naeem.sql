-- Add Naeem Naikwadi as an administrator alongside Maaz Patel in LeadOS access roster.
-- Note: Supabase Auth accounts (auth.users email/password) must also exist and be
-- email-confirmed in Supabase Dashboard -> Authentication -> Users (or via scripts/provision-admins.mjs
-- using SUPABASE_SERVICE_ROLE_KEY).

BEGIN;

INSERT INTO public.leados_access_roster (email, role, assigned_salesperson)
VALUES
  ('maazapatel123@gmail.com', 'admin', NULL),
  ('naeemnaikwadi32@gmail.com', 'admin', NULL)
ON CONFLICT (email) DO UPDATE
SET role = 'admin',
    assigned_salesperson = NULL;

COMMIT;
