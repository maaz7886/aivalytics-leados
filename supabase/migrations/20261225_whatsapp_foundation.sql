-- Migration: Phase 2 WhatsApp Foundation
-- Idempotent, safe to run twice. Leaves existing public.messages untouched.

BEGIN;

-- -------------------------------------------------------------------------
-- 1. whatsapp_settings (single-row configuration)
-- -------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.whatsapp_settings (
  id TEXT PRIMARY KEY DEFAULT 'default' CHECK (id = 'default'),
  automation_enabled BOOLEAN NOT NULL DEFAULT false,
  test_mode BOOLEAN NOT NULL DEFAULT true,
  form_template_enabled BOOLEAN NOT NULL DEFAULT false,
  test_numbers TEXT[] NOT NULL DEFAULT '{}'::text[],
  program_fee INTEGER NOT NULL DEFAULT 68999,
  curriculum_link TEXT NOT NULL DEFAULT '',
  call_owner TEXT NOT NULL DEFAULT 'Maaz',
  call_hours_start TEXT NOT NULL DEFAULT '10:00',
  call_hours_end TEXT NOT NULL DEFAULT '22:00',
  call_timezone TEXT NOT NULL DEFAULT 'Asia/Kolkata',
  slot_length_minutes SMALLINT NOT NULL DEFAULT 30,
  reminder_delay_hours SMALLINT NOT NULL DEFAULT 3,
  default_assignee TEXT NOT NULL DEFAULT 'Yameen',
  daily_first_message_limit INTEGER NOT NULL DEFAULT 200,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

INSERT INTO public.whatsapp_settings (id)
VALUES ('default')
ON CONFLICT (id) DO NOTHING;

-- -------------------------------------------------------------------------
-- 2. whatsapp_conversations (one per person; deleting a lead sets lead_id = NULL)
-- -------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.whatsapp_conversations (
  id TEXT PRIMARY KEY,
  phone TEXT,
  meta_user_id TEXT,
  contact_name TEXT NOT NULL DEFAULT '',
  lead_id TEXT REFERENCES public.leads(id) ON DELETE SET NULL,
  step TEXT NOT NULL DEFAULT 'new',
  answers JSONB NOT NULL DEFAULT '{}'::jsonb,
  automation_status TEXT NOT NULL DEFAULT 'active'
    CHECK (automation_status IN ('active', 'paused', 'stopped', 'completed')),
  opted_out BOOLEAN NOT NULL DEFAULT false,
  opted_out_at TIMESTAMPTZ,
  assignee TEXT,
  last_incoming_at TIMESTAMPTZ,
  last_outgoing_at TIMESTAMPTZ,
  reminder_at TIMESTAMPTZ,
  reminder_sent BOOLEAN NOT NULL DEFAULT false,
  unread_count INTEGER NOT NULL DEFAULT 0,
  needs_review BOOLEAN NOT NULL DEFAULT false,
  review_reason TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CHECK (coalesce(nullif(btrim(phone), ''), nullif(btrim(meta_user_id), '')) IS NOT NULL)
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_wa_conv_phone_unique
  ON public.whatsapp_conversations (phone)
  WHERE phone IS NOT NULL AND phone <> '';

CREATE UNIQUE INDEX IF NOT EXISTS idx_wa_conv_meta_user_unique
  ON public.whatsapp_conversations (meta_user_id)
  WHERE meta_user_id IS NOT NULL AND meta_user_id <> '';

CREATE INDEX IF NOT EXISTS idx_wa_conv_lead_id ON public.whatsapp_conversations (lead_id);
CREATE INDEX IF NOT EXISTS idx_wa_conv_assignee ON public.whatsapp_conversations (assignee);

-- -------------------------------------------------------------------------
-- 3. whatsapp_messages (separate from legacy public.messages; preserves history on lead delete)
-- -------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.whatsapp_messages (
  id TEXT PRIMARY KEY,
  conversation_id TEXT NOT NULL REFERENCES public.whatsapp_conversations(id) ON DELETE CASCADE,
  lead_id TEXT REFERENCES public.leads(id) ON DELETE SET NULL,
  wa_message_id TEXT,
  client_send_id TEXT UNIQUE,
  direction TEXT NOT NULL CHECK (direction IN ('inbound', 'outbound')),
  message_type TEXT NOT NULL DEFAULT 'text',
  text_body TEXT NOT NULL DEFAULT '',
  media_url TEXT,
  raw_payload JSONB NOT NULL DEFAULT '{}'::jsonb,
  delivery_status TEXT NOT NULL DEFAULT 'pending'
    CHECK (delivery_status IN ('pending', 'sent', 'delivered', 'read', 'failed', 'uncertain', 'received')),
  delivery_status_at TIMESTAMPTZ,
  error_message TEXT NOT NULL DEFAULT '',
  sender_kind TEXT NOT NULL CHECK (sender_kind IN ('lead', 'automation', 'staff', 'phone_app')),
  sender_name TEXT NOT NULL DEFAULT '',
  meta_timestamp TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_wa_msg_wamid_unique
  ON public.whatsapp_messages (wa_message_id)
  WHERE wa_message_id IS NOT NULL AND wa_message_id <> '';

CREATE INDEX IF NOT EXISTS idx_wa_msg_conv_created
  ON public.whatsapp_messages (conversation_id, created_at);

-- -------------------------------------------------------------------------
-- 4. whatsapp_events (raw events saved before processing)
-- -------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.whatsapp_events (
  id TEXT PRIMARY KEY,
  event_key TEXT UNIQUE,
  phone_number_id TEXT,
  event_type TEXT NOT NULL DEFAULT 'unknown',
  payload JSONB NOT NULL,
  processing_status TEXT NOT NULL DEFAULT 'pending'
    CHECK (processing_status IN ('pending', 'processed', 'failed', 'ignored')),
  attempts INTEGER NOT NULL DEFAULT 0,
  last_error TEXT NOT NULL DEFAULT '',
  received_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  processed_at TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_wa_events_status ON public.whatsapp_events (processing_status, received_at);

-- -------------------------------------------------------------------------
-- 5. call_bookings (prevents overlapping active bookings for the same call owner)
-- -------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.call_bookings (
  id TEXT PRIMARY KEY,
  lead_id TEXT REFERENCES public.leads(id) ON DELETE SET NULL,
  conversation_id TEXT REFERENCES public.whatsapp_conversations(id) ON DELETE SET NULL,
  call_owner TEXT NOT NULL DEFAULT 'Maaz',
  slot_start TIMESTAMPTZ NOT NULL,
  slot_end TIMESTAMPTZ NOT NULL,
  status TEXT NOT NULL DEFAULT 'booked'
    CHECK (status IN ('booked', 'completed', 'missed', 'cancelled', 'blocked')),
  notes TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CHECK (slot_end > slot_start)
);

CREATE INDEX IF NOT EXISTS idx_call_bookings_owner_slot
  ON public.call_bookings (call_owner, slot_start, slot_end);

-- Enforce non-overlapping active bookings via advisory lock + trigger (works on all Postgres builds)
CREATE OR REPLACE FUNCTION public.prevent_overlapping_call_bookings()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.status IN ('booked', 'blocked') THEN
    PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext(NEW.call_owner));
    IF EXISTS (
      SELECT 1
      FROM public.call_bookings b
      WHERE b.id IS DISTINCT FROM NEW.id
        AND b.call_owner = NEW.call_owner
        AND b.status IN ('booked', 'blocked')
        AND tstzrange(b.slot_start, b.slot_end, '[)') && tstzrange(NEW.slot_start, NEW.slot_end, '[)')
    ) THEN
      RAISE EXCEPTION 'Overlapping active call booking for call_owner=%', NEW.call_owner
        USING ERRCODE = '23P01';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_prevent_overlapping_call_bookings ON public.call_bookings;
CREATE TRIGGER trg_prevent_overlapping_call_bookings
  BEFORE INSERT OR UPDATE ON public.call_bookings
  FOR EACH ROW
  EXECUTE FUNCTION public.prevent_overlapping_call_bookings();

-- Also add GiST exclusion constraint when btree_gist is available (e.g. Supabase Postgres)
DO $$
BEGIN
  CREATE EXTENSION IF NOT EXISTS btree_gist;
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.call_bookings'::regclass
      AND conname = 'excl_call_bookings_no_overlap'
  ) THEN
    ALTER TABLE public.call_bookings
      ADD CONSTRAINT excl_call_bookings_no_overlap
      EXCLUDE USING gist (
        call_owner WITH =,
        tstzrange(slot_start, slot_end, '[)') WITH &&
      )
      WHERE (status IN ('booked', 'blocked'));
  END IF;
EXCEPTION WHEN OTHERS THEN
  -- Non-fatal when btree_gist is unavailable (trigger above still enforces 23P01)
  NULL;
END $$;

-- -------------------------------------------------------------------------
-- 6. whatsapp_exclusions
-- -------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.whatsapp_exclusions (
  id TEXT PRIMARY KEY,
  phone TEXT NOT NULL UNIQUE,
  reason TEXT NOT NULL DEFAULT '',
  created_by TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- -------------------------------------------------------------------------
-- 7. Row-Level Security & Grants (No public/anon access; browsers cannot write messages or events)
-- -------------------------------------------------------------------------
DO $$
DECLARE
  t text;
  wa_tables text[] := ARRAY[
    'whatsapp_settings',
    'whatsapp_conversations',
    'whatsapp_messages',
    'whatsapp_events',
    'call_bookings',
    'whatsapp_exclusions'
  ];
BEGIN
  FOREACH t IN ARRAY wa_tables LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('REVOKE ALL ON TABLE public.%I FROM PUBLIC, anon, authenticated', t);
    EXECUTE format('GRANT ALL ON TABLE public.%I TO service_role', t);
  END LOOP;
END $$;

-- Explicit per-table grants to authenticated:
-- Browsers CANNOT write whatsapp_messages or whatsapp_events directly.
GRANT SELECT, UPDATE ON TABLE public.whatsapp_settings TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.whatsapp_exclusions TO authenticated;
GRANT SELECT ON TABLE public.whatsapp_events TO authenticated;
GRANT SELECT, UPDATE ON TABLE public.whatsapp_conversations TO authenticated;
GRANT SELECT ON TABLE public.whatsapp_messages TO authenticated;
GRANT SELECT, INSERT, UPDATE ON TABLE public.call_bookings TO authenticated;

-- Admin-only tables: whatsapp_settings, whatsapp_exclusions, whatsapp_events
DROP POLICY IF EXISTS "WA RBAC admin settings" ON public.whatsapp_settings;
CREATE POLICY "WA RBAC admin settings" ON public.whatsapp_settings
  FOR ALL TO authenticated
  USING (EXISTS (SELECT 1 FROM public.current_leados_access() AS a WHERE a.user_role = 'admin'))
  WITH CHECK (EXISTS (SELECT 1 FROM public.current_leados_access() AS a WHERE a.user_role = 'admin'));

DROP POLICY IF EXISTS "WA RBAC admin exclusions" ON public.whatsapp_exclusions;
CREATE POLICY "WA RBAC admin exclusions" ON public.whatsapp_exclusions
  FOR ALL TO authenticated
  USING (EXISTS (SELECT 1 FROM public.current_leados_access() AS a WHERE a.user_role = 'admin'))
  WITH CHECK (EXISTS (SELECT 1 FROM public.current_leados_access() AS a WHERE a.user_role = 'admin'));

DROP POLICY IF EXISTS "WA RBAC admin events" ON public.whatsapp_events;
CREATE POLICY "WA RBAC admin events" ON public.whatsapp_events
  FOR SELECT TO authenticated
  USING (EXISTS (SELECT 1 FROM public.current_leados_access() AS a WHERE a.user_role = 'admin'));

-- Conversations:
--   - Admins see & update all
--   - Sales users see & update ONLY chats whose linked lead (lead_id IS NOT NULL) is assigned to them or unassigned
--   - Chats without a lead (lead_id IS NULL) are admin-only
DROP POLICY IF EXISTS "WA RBAC select conversations" ON public.whatsapp_conversations;
CREATE POLICY "WA RBAC select conversations" ON public.whatsapp_conversations
  FOR SELECT TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.current_leados_access() AS a
      WHERE a.user_role = 'admin'
         OR (
           whatsapp_conversations.lead_id IS NOT NULL
           AND EXISTS (
             SELECT 1 FROM public.leads l
             WHERE l.id = whatsapp_conversations.lead_id
               AND (
                 nullif(btrim(l.assigned_salesperson), '') IS NULL
                 OR lower(btrim(l.assigned_salesperson)) = 'unassigned'
                 OR lower(btrim(l.assigned_salesperson)) = lower(btrim(a.salesperson))
               )
           )
         )
    )
  );

DROP POLICY IF EXISTS "WA RBAC update conversations" ON public.whatsapp_conversations;
CREATE POLICY "WA RBAC update conversations" ON public.whatsapp_conversations
  FOR UPDATE TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.current_leados_access() AS a
      WHERE a.user_role = 'admin'
         OR (
           whatsapp_conversations.lead_id IS NOT NULL
           AND EXISTS (
             SELECT 1 FROM public.leads l
             WHERE l.id = whatsapp_conversations.lead_id
               AND (
                 nullif(btrim(l.assigned_salesperson), '') IS NULL
                 OR lower(btrim(l.assigned_salesperson)) = 'unassigned'
                 OR lower(btrim(l.assigned_salesperson)) = lower(btrim(a.salesperson))
               )
           )
         )
    )
  )
  WITH CHECK (
    EXISTS (
      SELECT 1 FROM public.current_leados_access() AS a
      WHERE a.user_role = 'admin'
         OR (
           whatsapp_conversations.lead_id IS NOT NULL
           AND EXISTS (
             SELECT 1 FROM public.leads l
             WHERE l.id = whatsapp_conversations.lead_id
               AND (
                 nullif(btrim(l.assigned_salesperson), '') IS NULL
                 OR lower(btrim(l.assigned_salesperson)) = 'unassigned'
                 OR lower(btrim(l.assigned_salesperson)) = lower(btrim(a.salesperson))
               )
           )
         )
    )
  );

-- Messages: SELECT-only for authenticated, scoped via conversation visibility
DROP POLICY IF EXISTS "WA RBAC select messages" ON public.whatsapp_messages;
CREATE POLICY "WA RBAC select messages" ON public.whatsapp_messages
  FOR SELECT TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.whatsapp_conversations c
      WHERE c.id = whatsapp_messages.conversation_id
    )
  );

-- Call bookings: admins see/manage all; sales see bookings for their/unassigned leads
DROP POLICY IF EXISTS "WA RBAC select call_bookings" ON public.call_bookings;
CREATE POLICY "WA RBAC select call_bookings" ON public.call_bookings
  FOR SELECT TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.current_leados_access() AS a
      WHERE a.user_role = 'admin'
         OR (
           call_bookings.lead_id IS NOT NULL
           AND EXISTS (
             SELECT 1 FROM public.leads l
             WHERE l.id = call_bookings.lead_id
               AND (
                 nullif(btrim(l.assigned_salesperson), '') IS NULL
                 OR lower(btrim(l.assigned_salesperson)) = 'unassigned'
                 OR lower(btrim(l.assigned_salesperson)) = lower(btrim(a.salesperson))
               )
           )
         )
    )
  );

DROP POLICY IF EXISTS "WA RBAC admin write call_bookings" ON public.call_bookings;
CREATE POLICY "WA RBAC admin write call_bookings" ON public.call_bookings
  FOR ALL TO authenticated
  USING (EXISTS (SELECT 1 FROM public.current_leados_access() AS a WHERE a.user_role = 'admin'))
  WITH CHECK (EXISTS (SELECT 1 FROM public.current_leados_access() AS a WHERE a.user_role = 'admin'));

COMMIT;
