import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import { handleWhatsAppSendAction } from '../api/whatsapp-send.js';

function createPgliteSupabase(db) {
  function makeQuery(table) {
    const state = {
      op: 'select',
      cols: '*',
      filters: [],
      orders: [],
      limitNum: null,
      payload: null,
      singleMode: null
    };
    const builder = {
      select(cols = '*') { if (state.op === 'select') state.cols = cols; return builder; },
      insert(rows) { state.op = 'insert'; state.payload = Array.isArray(rows) ? rows : [rows]; return builder; },
      update(obj) { state.op = 'update'; state.payload = obj; return builder; },
      eq(col, val) { state.filters.push({ op: '=', col, val }); return builder; },
      in(col, vals) { state.filters.push({ op: 'IN', col, val: Array.isArray(vals) ? vals : [] }); return builder; },
      limit(n) { state.limitNum = n; return builder; },
      maybeSingle() { state.singleMode = 'maybe'; return builder.then(); },
      single() { state.singleMode = 'single'; return builder.then(); },
      async then(resolve, reject) {
        try {
          const res = await execQuery();
          if (resolve) return resolve(res);
          return res;
        } catch (err) {
          if (reject) return reject(err);
          throw err;
        }
      }
    };
    function buildWhere(params) {
      if (state.filters.length === 0) return '';
      const parts = state.filters.map((f) => {
        if (f.op === 'IN') {
          params.push(f.val);
          return `"${f.col}" = ANY($${params.length})`;
        }
        params.push(f.val);
        return `"${f.col}" ${f.op} $${params.length}`;
      });
      return ` WHERE ${parts.join(' AND ')}`;
    }
    async function execQuery() {
      const params = [];
      try {
        if (state.op === 'select') {
          const sql = `SELECT ${state.cols} FROM public."${table}"${buildWhere(params)}${state.limitNum ? ` LIMIT ${state.limitNum}` : ''}`;
          const r = await db.query(sql, params);
          if (state.singleMode === 'maybe') return { data: r.rows[0] || null, error: null };
          if (state.singleMode === 'single') {
            if (!r.rows[0]) return { data: null, error: { code: 'PGRST116', message: 'Row not found' } };
            return { data: r.rows[0], error: null };
          }
          return { data: r.rows, error: null };
        }
        if (state.op === 'insert') {
          const row = state.payload[0];
          const cols = Object.keys(row);
          const ph = cols.map((c) => {
            const v = row[c];
            params.push(v && typeof v === 'object' && !Array.isArray(v) ? JSON.stringify(v) : v);
            return `$${params.length}`;
          });
          const sql = `INSERT INTO public."${table}" (${cols.map((c) => `"${c}"`).join(', ')}) VALUES (${ph.join(', ')}) RETURNING *`;
          const r = await db.query(sql, params);
          return { data: state.singleMode ? r.rows[0] : r.rows, error: null };
        }
        if (state.op === 'update') {
          const keys = Object.keys(state.payload);
          const sets = keys.map((k) => {
            const v = state.payload[k];
            params.push(v && typeof v === 'object' && !Array.isArray(v) ? JSON.stringify(v) : v);
            return `"${k}" = $${params.length}`;
          });
          const sql = `UPDATE public."${table}" SET ${sets.join(', ')}${buildWhere(params)} RETURNING *`;
          const r = await db.query(sql, params);
          return { data: state.singleMode ? r.rows[0] : r.rows, error: null };
        }
      } catch (err) {
        return { data: null, error: { code: err.code || 'PG_ERR', message: err.message } };
      }
    }
    return builder;
  }
  return { from: (t) => makeQuery(t) };
}

test('Phase 4 Server Actions: sales RBAC (own ok, other rep & null-lead 403, assign/exclusion 403), admin actions, no token in src/', async () => {
  const db = new PGlite();
  await db.exec(`
    DO $$ BEGIN
      IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN CREATE ROLE anon NOLOGIN; END IF;
      IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN CREATE ROLE authenticated NOLOGIN; END IF;
      IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN CREATE ROLE service_role NOLOGIN; END IF;
    END $$;
    CREATE SCHEMA IF NOT EXISTS auth;
    CREATE TABLE auth.users (id uuid primary key, email text, email_confirmed_at timestamptz);
    CREATE FUNCTION auth.uid() returns uuid language sql as $$ select null::uuid $$;
    CREATE TABLE public.programs(id text primary key, name text);
    CREATE TABLE public.leads(id text primary key, full_name text, email text, phone text, program_id text default 'ai-pm', assigned_salesperson text, crm_stage text default 'New Lead', status text default 'New Lead', answers jsonb default '{}'::jsonb, date_captured timestamptz default now(), created_at timestamptz default now(), updated_at timestamptz default now());
    CREATE TABLE public.tasks(id text primary key, title text, lead_id text, assigned_to text, created_at timestamptz default now());
  `);
  for (const f of [
    'supabase/phase1_schema.sql',
    'supabase/migrations/202612130001_lead_access_roster.sql',
    'supabase/migrations/20261223_unified_workflow_and_rbac.sql',
    'supabase/migrations/20261225_whatsapp_foundation.sql',
    'supabase/migrations/20261226_whatsapp_foundation_fixes.sql',
    'supabase/migrations/20261227_phase2_part_a_fixes.sql',
    'supabase/migrations/20261228_whatsapp_phase3.sql'
  ]) {
    await db.exec(fs.readFileSync(f, 'utf8'));
  }

  await db.exec(`
    INSERT INTO public.leados_access_roster (email, role, assigned_salesperson) VALUES
      ('admin@example.test', 'admin', NULL),
      ('yameen@example.test', 'sales', 'Yameen')
    ON CONFLICT (email) DO NOTHING;

    INSERT INTO public.leads (id, full_name, phone, assigned_salesperson) VALUES
      ('l-p4-y', 'Yameen Lead', '+919866000001', 'Yameen'),
      ('l-p4-h', 'Hari Lead', '+919866000002', 'Hari');

    INSERT INTO public.whatsapp_conversations (id, phone, lead_id, assignee, automation_status) VALUES
      ('c-p4-y', '+919866000001', 'l-p4-y', 'Yameen', 'active'),
      ('c-p4-h', '+919866000002', 'l-p4-h', 'Hari', 'active'),
      ('c-p4-null', '+919866000003', NULL, NULL, 'active');
  `);

  const sb = createPgliteSupabase(db);
  const yameenAuth = { user: { id: 'u-y', email: 'yameen@example.test' }, role: 'sales', assignedSalesperson: 'Yameen', displayName: 'Yameen' };
  const adminAuth = { user: { id: 'u-a', email: 'admin@example.test' }, role: 'admin', assignedSalesperson: null, displayName: 'Maaz' };

  // Yameen can take over & resume own chat
  const paused = await handleWhatsAppSendAction(sb, yameenAuth, { action: 'take_over', conversationId: 'c-p4-y' });
  assert.equal(paused.conversation.automation_status, 'paused');
  const resumed = await handleWhatsAppSendAction(sb, yameenAuth, { action: 'resume', conversationId: 'c-p4-y' });
  assert.equal(resumed.conversation.automation_status, 'active');

  // Yameen blocked from Hari's chat, null-lead chat, assign, and exclusions
  await assert.rejects(handleWhatsAppSendAction(sb, yameenAuth, { action: 'take_over', conversationId: 'c-p4-h' }), /Forbidden/);
  await assert.rejects(handleWhatsAppSendAction(sb, yameenAuth, { action: 'take_over', conversationId: 'c-p4-null' }), /Forbidden/);
  await assert.rejects(handleWhatsAppSendAction(sb, yameenAuth, { action: 'assign', conversationId: 'c-p4-y', assignee: 'Hari' }), /Forbidden/);
  await assert.rejects(handleWhatsAppSendAction(sb, yameenAuth, { action: 'add_exclusion', phone: '+919866000099' }), /Forbidden/);

  // Admin can assign & add exclusions
  const assigned = await handleWhatsAppSendAction(sb, adminAuth, { action: 'assign', conversationId: 'c-p4-y', assignee: 'Hari' });
  assert.equal(assigned.conversation.assignee, 'Hari');
  const excl = await handleWhatsAppSendAction(sb, adminAuth, { action: 'add_exclusion', phone: '9866000099', reason: 'Test' });
  assert.equal(excl.ok, true);

  // Browser code never reads or holds WhatsApp secrets
  const waServiceSrc = fs.readFileSync('src/services/whatsappService.ts', 'utf8');
  assert.equal(/VITE_WHATSAPP|process\.env\.WHATSAPP_ACCESS_TOKEN/.test(waServiceSrc), false);
});
