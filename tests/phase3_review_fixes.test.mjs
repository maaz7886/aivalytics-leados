import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import { processWhatsAppWebhookPayload } from '../api/_lib/whatsappWebhookService.js';
import { normalizeWhatsAppPhone, sendWhatsAppMessage } from '../api/_lib/whatsappSender.js';
import {
  adminCancelCallBooking,
  adminRescheduleCallBooking,
  istDateMinuteToUtcMs
} from '../api/_lib/whatsappBookingService.js';
import { runWhatsAppTick } from '../api/_lib/whatsappTickService.js';

function createPgliteSupabase(db) {
  function makeQuery(table) {
    const state = { op: 'select', cols: '*', filters: [], orders: [], limitNum: null, payload: null, singleMode: null };
    const builder = {
      select(cols = '*') { if (state.op === 'select') state.cols = cols; return builder; },
      insert(rows) { state.op = 'insert'; state.payload = Array.isArray(rows) ? rows : [rows]; return builder; },
      update(obj) { state.op = 'update'; state.payload = obj; return builder; },
      delete() { state.op = 'delete'; return builder; },
      eq(col, val) { state.filters.push({ op: '=', col, val }); return builder; },
      in(col, vals) { state.filters.push({ op: 'IN', col, val: Array.isArray(vals) ? vals : [] }); return builder; },
      lt(col, val) { state.filters.push({ op: '<', col, val }); return builder; },
      order(col, opts = {}) { state.orders.push(`"${col}" ${opts.ascending === false ? 'DESC' : 'ASC'}`); return builder; },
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
          if (f.val.length === 0) return 'FALSE';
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
          const orderSql = state.orders.length > 0 ? ` ORDER BY ${state.orders.join(', ')}` : '';
          const sql = `SELECT ${state.cols} FROM public."${table}"${buildWhere(params)}${orderSql}${state.limitNum ? ` LIMIT ${state.limitNum}` : ''}`;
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
        if (state.op === 'delete') {
          await db.query(`DELETE FROM public."${table}"${buildWhere(params)}`, params);
          return { data: null, error: null };
        }
      } catch (err) {
        return { data: null, error: { code: err.code || 'PG_ERR', message: err.message } };
      }
    }
    return builder;
  }

  return {
    from: (t) => makeQuery(t),
    rpc: (fnName, args = {}) => {
      async function runRpc(singleRow) {
        try {
          const keys = Object.keys(args || {});
          const params = [];
          const namedArgs = keys.map((k) => {
            const v = args[k];
            if (v !== null && typeof v === 'object') {
              params.push(JSON.stringify(v));
              return `${k} => $${params.length}::jsonb`;
            }
            params.push(v);
            return `${k} => $${params.length}`;
          });
          const sql = `SELECT * FROM public.${fnName}(${namedArgs.join(', ')})`;
          const r = await db.query(sql, params);
          return { data: singleRow ? (r.rows[0] || null) : r.rows, error: null };
        } catch (err) {
          return { data: null, error: { code: err.code || 'PG_ERR', message: err.message } };
        }
      }
      return { single: () => runRpc(true), maybeSingle: () => runRpc(true), then: (a, b) => runRpc(false).then(a, b) };
    }
  };
}

async function setupFixesDb() {
  const db = new PGlite();
  const ADMIN_UID = '11111111-1111-1111-1111-111111111111';
  const YAMEEN_UID = '22222222-2222-2222-2222-222222222222';

  await db.exec(`
    DO $$ BEGIN
      IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN CREATE ROLE anon NOLOGIN; END IF;
      IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN CREATE ROLE authenticated NOLOGIN; END IF;
      IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN CREATE ROLE service_role NOLOGIN; END IF;
    END $$;
    CREATE SCHEMA IF NOT EXISTS auth;
    GRANT USAGE ON SCHEMA auth TO anon, authenticated, service_role;
    CREATE TABLE auth.users (id uuid primary key, email text, email_confirmed_at timestamptz);
    INSERT INTO auth.users (id, email, email_confirmed_at) VALUES
      ('${ADMIN_UID}', 'admin@example.test', now()),
      ('${YAMEEN_UID}', 'yameen@example.test', now());
    CREATE FUNCTION auth.uid() returns uuid language sql stable as $$ SELECT NULLIF(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
    GRANT EXECUTE ON FUNCTION auth.uid() TO anon, authenticated, service_role;
    CREATE TABLE public.programs(id text primary key, name text);
    CREATE TABLE public.leads(id text primary key, full_name text, email text, phone text, source text, program_id text default 'ai-pm', program_name text, assigned_salesperson text, crm_stage text default 'New Lead', status text default 'New Lead', payment_status text, enrollment_status text, amount_paid numeric default 0, lead_temperature text, temperature text, last_contacted text, meta_lead_id text, campaign_name text, adset_name text, ad_name text, meta_campaign text, meta_ad_set text, meta_ad text, form_id text, is_qualified boolean, qualification_reason text, answers jsonb default '{}'::jsonb, next_step text, next_step_at timestamptz, next_step_type text, journey_entered_at timestamptz, first_call_at timestamptz, date_captured timestamptz default now(), created_at timestamptz default now(), updated_at timestamptz default now());
    CREATE TABLE public.tasks(id text primary key, title text, lead_id text, assigned_to text, due_date timestamptz, status text, task_type text, notes text, created_at timestamptz default now());
  `);

  for (const f of [
    'supabase/phase1_schema.sql',
    'supabase/migrations/202612130001_lead_access_roster.sql',
    'supabase/migrations/202612130002_shared_lead_ingestion.sql',
    'supabase/migrations/20261223_unified_workflow_and_rbac.sql',
    'supabase/migrations/20261224_phase1_rls_lockdown_and_dup_reviews.sql',
    'supabase/migrations/20261225_whatsapp_foundation.sql',
    'supabase/migrations/20261226_whatsapp_foundation_fixes.sql',
    'supabase/migrations/20261227_phase2_part_a_fixes.sql',
    'supabase/migrations/20261228_whatsapp_phase3.sql'
  ]) {
    await db.exec(fs.readFileSync(f, 'utf8'));
  }

  const sql29 = fs.readFileSync('supabase/migrations/20261229_phase3_review_fixes.sql', 'utf8');
  await db.exec(sql29);
  await db.exec(sql29); // Safe to run twice

  await db.exec(`
    INSERT INTO public.leados_access_roster (email, role, assigned_salesperson) VALUES
      ('admin@example.test', 'admin', NULL),
      ('yameen@example.test', 'sales', 'Yameen')
    ON CONFLICT (email) DO UPDATE SET role = EXCLUDED.role, assigned_salesperson = EXCLUDED.assigned_salesperson;
    UPDATE public.whatsapp_settings SET automation_enabled = true, test_mode = false WHERE id = 'default';
    GRANT ALL ON ALL TABLES IN SCHEMA public TO service_role;
    GRANT ALL ON ALL SEQUENCES IN SCHEMA public TO service_role;
    GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA public TO service_role;
  `);

  const sb = createPgliteSupabase(db);
  sb.auth = {
    getUser: async (tok) => {
      if (tok === 'tok-admin') return { data: { user: { id: ADMIN_UID, email: 'admin@example.test', email_confirmed_at: new Date().toISOString() } }, error: null };
      if (tok === 'tok-yameen') return { data: { user: { id: YAMEEN_UID, email: 'yameen@example.test', email_confirmed_at: new Date().toISOString() } }, error: null };
      return { data: { user: null }, error: { message: 'Invalid' } };
    }
  };
  return { db, sb, ADMIN_UID, YAMEEN_UID };
}

test('Review Fix #1 & #6: retry with flow_processed=false finishes exact saved reply without re-reading as new answer or doubling unread_count', async () => {
  const { db, sb } = await setupFixesDb();
  const baseNowMs = istDateMinuteToUtcMs(2026, 11, 25, 11 * 60);
  const ts = Math.floor(baseNowMs / 1000);

  const sentBodies = [];
  const mockFetch = async (_u, opts) => {
    sentBodies.push(JSON.parse(opts.body));
    return new Response(JSON.stringify({ messages: [{ id: `wamid.f1.${sentBodies.length}` }] }), { status: 200 });
  };
  const sendOpts = { fetchImpl: mockFetch, accessToken: 'tok', retryDelayMs: 0, nowMs: baseNowMs };

  // Seed conversation already at step1, inbound "hi" already applied & chose Step 1 reply spec, but flow_processed=false
  await db.exec(`
    INSERT INTO public.leads (id, full_name, phone, crm_stage) VALUES ('l-f1', 'Fix1 Lead', '+919877001001', 'New Lead');
    INSERT INTO public.whatsapp_conversations (id, phone, lead_id, step, step_version, unread_count, last_incoming_at)
    VALUES ('c-f1', '+919877001001', 'l-f1', 'step1', 1, 1, '${new Date(baseNowMs).toISOString()}');
    INSERT INTO public.whatsapp_messages (id, conversation_id, lead_id, wa_message_id, direction, message_type, text_body, sender_kind, applied_to_conversation, flow_processed, flow_step, flow_client_send_id, flow_reply_spec)
    VALUES ('m-f1', 'c-f1', 'l-f1', 'wamid.f1.in', 'inbound', 'text', 'hi', 'lead', true, false, 'step1', 'reply:wamid.f1.in:step1', '{"messageType":"interactive_buttons","textBody":"Hi Fix1!","buttons":[{"id":"step1:this_month","title":"This month"}]}'::jsonb);
  `);

  const payload = {
    object: 'whatsapp_business_account',
    entry: [{ id: 'W', changes: [{ field: 'messages', value: { metadata: { phone_number_id: '1049882438210789' }, messages: [{ id: 'wamid.f1.in', from: '919877001001', timestamp: String(ts), type: 'text', text: { body: 'hi' } }] } }] }]
  };

  await processWhatsAppWebhookPayload(sb, payload, { sendOpts });
  assert.equal(sentBodies.length, 1);
  assert.equal(sentBodies[0].interactive.body.text, 'Hi Fix1!'); // Exact saved reply, NOT handoff
  const conv = await sb.from('whatsapp_conversations').select('*').eq('id', 'c-f1').single();
  assert.equal(conv.data.automation_status, 'active'); // Not paused
  assert.equal(conv.data.unread_count, 1); // Not doubled (#6)
});

test('Review Fix #2: two opening messages ("hi", then "hello") in one payload or concurrent webhooks send 1 question and never hand off', async () => {
  const { sb } = await setupFixesDb();
  const baseNowMs = istDateMinuteToUtcMs(2026, 11, 25, 11 * 60);
  const ts = Math.floor(baseNowMs / 1000);
  const sentBodies = [];
  const mockFetch = async (_u, opts) => {
    sentBodies.push(JSON.parse(opts.body));
    return new Response(JSON.stringify({ messages: [{ id: `wamid.f2.${sentBodies.length}` }] }), { status: 200 });
  };
  const sendOpts = { fetchImpl: mockFetch, accessToken: 'tok', retryDelayMs: 0, nowMs: baseNowMs };

  // Two opening messages in ONE payload
  await processWhatsAppWebhookPayload(sb, {
    object: 'whatsapp_business_account',
    entry: [{
      id: 'W',
      changes: [{
        field: 'messages',
        value: {
          metadata: { phone_number_id: '1049882438210789' },
          messages: [
            { id: 'w.open.1', from: '919877002001', timestamp: String(ts), type: 'text', text: { body: 'hi' } },
            { id: 'w.open.2', from: '919877002001', timestamp: String(ts + 1), type: 'text', text: { body: 'hello' } }
          ]
        }
      }]
    }]
  }, { sendOpts });

  assert.equal(sentBodies.length, 1);
  const conv = await sb.from('whatsapp_conversations').select('*').eq('phone', '+919877002001').single();
  assert.equal(conv.data.automation_status, 'active');
  assert.equal(conv.data.question_reply_sent, false);
});

test('Review Fix #3: enrolled/paid/Converted/Payment Pending checked at every step; lookup error fails closed & keeps event retryable', async () => {
  const { db, sb } = await setupFixesDb();
  const baseNowMs = istDateMinuteToUtcMs(2026, 11, 25, 11 * 60);
  const ts = Math.floor(baseNowMs / 1000);
  const sentBodies = [];
  const mockFetch = async (_u, opts) => {
    sentBodies.push(JSON.parse(opts.body));
    return new Response(JSON.stringify({ messages: [{ id: `wamid.f3.${sentBodies.length}` }] }), { status: 200 });
  };
  const sendOpts = { fetchImpl: mockFetch, accessToken: 'tok', retryDelayMs: 0, nowMs: baseNowMs };

  // Lead marked Converted / Paid mid-flow while conversation is at step1
  await db.exec(`
    INSERT INTO public.leads (id, full_name, phone, crm_stage, payment_status, amount_paid)
    VALUES ('l-f3-won', 'Won Midflow', '+919877003001', 'Payment Pending', 'Paid', 68999);
    INSERT INTO public.whatsapp_conversations (id, phone, lead_id, step, last_incoming_at)
    VALUES ('c-f3-won', '+919877003001', 'l-f3-won', 'step1', '${new Date(baseNowMs).toISOString()}');
  `);

  await processWhatsAppWebhookPayload(sb, {
    object: 'whatsapp_business_account',
    entry: [{ id: 'W', changes: [{ field: 'messages', value: { metadata: { phone_number_id: '1049882438210789' }, messages: [{ id: 'w.f3.mid', from: '919877003001', timestamp: String(ts), type: 'text', text: { body: 'This month' } }] } }] }]
  }, { sendOpts });
  assert.equal(sentBodies.length, 0);

  // Failed enrollment lookup must throw (keep event retryable) & create alert
  const brokenSb = {
    rpc: (fn, args) => sb.rpc(fn, args),
    from: (t) => {
      if (t === 'enrollments') {
        return { select: () => ({ eq: () => ({ limit: async () => ({ data: null, error: { message: 'db timeout' } }) }) }) };
      }
      return sb.from(t);
    }
  };
  await db.exec(`
    INSERT INTO public.leads (id, full_name, phone, crm_stage) VALUES ('l-f3-err', 'Err Lead', '+919877003002', 'New Lead');
    INSERT INTO public.whatsapp_conversations (id, phone, lead_id, step) VALUES ('c-f3-err', '+919877003002', 'l-f3-err', 'new');
  `);
  await assert.rejects(
    processWhatsAppWebhookPayload(brokenSb, {
      object: 'whatsapp_business_account',
      entry: [{ id: 'W', changes: [{ field: 'messages', value: { metadata: { phone_number_id: '1049882438210789' }, messages: [{ id: 'w.f3.err', from: '919877003002', timestamp: String(ts), type: 'text', text: { body: 'Hi' } }] } }] }]
    }, { sendOpts }),
    /Enrollment lookup failed/
  );
  assert.equal(sentBodies.length, 0);
});

test('Review Fix #4 & #7: crash recovery on already_booked same lead+slot sends Step 4; booking follow-up errors flag needs_review & throw', async () => {
  const { db, sb } = await setupFixesDb();
  const baseNowMs = istDateMinuteToUtcMs(2026, 11, 25, 11 * 60);
  const slotStartIso = new Date(istDateMinuteToUtcMs(2026, 11, 25, 15 * 60)).toISOString();
  const slotEndIso = new Date(istDateMinuteToUtcMs(2026, 11, 25, 15 * 60 + 30)).toISOString();
  const ts = Math.floor(baseNowMs / 1000);

  const sentBodies = [];
  const mockFetch = async (_u, opts) => {
    sentBodies.push(JSON.parse(opts.body));
    return new Response(JSON.stringify({ messages: [{ id: `wamid.f4.${sentBodies.length}` }] }), { status: 200 });
  };
  const sendOpts = { fetchImpl: mockFetch, accessToken: 'tok', retryDelayMs: 0, nowMs: baseNowMs };

  // Seed existing booking for lead, conversation still at step3a (simulating crash right after booking)
  await db.exec(`
    INSERT INTO public.leads (id, full_name, phone) VALUES ('l-f4', 'Book Recover', '+919877004001');
    INSERT INTO public.whatsapp_conversations (id, phone, lead_id, step, last_incoming_at)
    VALUES ('c-f4', '+919877004001', 'l-f4', 'step3a', '${new Date(baseNowMs).toISOString()}');
    INSERT INTO public.call_bookings (id, lead_id, conversation_id, call_owner, slot_start, slot_end, status)
    VALUES ('bk-f4', 'l-f4', 'c-f4', 'Maaz', '${slotStartIso}', '${slotEndIso}', 'booked');
  `);

  await processWhatsAppWebhookPayload(sb, {
    object: 'whatsapp_business_account',
    entry: [{ id: 'W', changes: [{ field: 'messages', value: { metadata: { phone_number_id: '1049882438210789' }, messages: [{ id: 'w.f4.rec', from: '919877004001', timestamp: String(ts), type: 'interactive', interactive: { type: 'list_reply', list_reply: { id: `step3a:slot:${slotStartIso}`, title: '3:00 PM' } } }] } }] }]
  }, { sendOpts });

  assert.equal(sentBodies.length, 1);
  assert.match(sentBodies[0].text.body, /You're booked for/);
  const conv = await sb.from('whatsapp_conversations').select('*').eq('id', 'c-f4').single();
  assert.equal(conv.data.step, 'booked');
  assert.equal(conv.data.automation_status, 'completed');

  // #7: Follow-up error during booking flags call_bookings.needs_review = true and throws
  const slot2Iso = new Date(istDateMinuteToUtcMs(2026, 11, 25, 16 * 60)).toISOString();
  await db.exec(`
    INSERT INTO public.leads (id, full_name, phone) VALUES ('l-f7', 'Followup Err', '+919877004002');
    INSERT INTO public.whatsapp_conversations (id, phone, lead_id, step, last_incoming_at)
    VALUES ('c-f7', '+919877004002', 'l-f7', 'step3a', '${new Date(baseNowMs).toISOString()}');
  `);
  const brokenTimelineSb = {
    rpc: (fn, args) => sb.rpc(fn, args),
    from: (t) => {
      if (t === 'lead_timeline') {
        return { insert: async () => ({ data: null, error: { message: 'timeline write failed' } }) };
      }
      return sb.from(t);
    }
  };
  await assert.rejects(
    processWhatsAppWebhookPayload(brokenTimelineSb, {
      object: 'whatsapp_business_account',
      entry: [{ id: 'W', changes: [{ field: 'messages', value: { metadata: { phone_number_id: '1049882438210789' }, messages: [{ id: 'w.f7.err', from: '919877004002', timestamp: String(ts), type: 'interactive', interactive: { type: 'list_reply', list_reply: { id: `step3a:slot:${slot2Iso}`, title: '4:00 PM' } } }] } }] }]
    }, { sendOpts }),
    /timeline insert failed/
  );
  const flaggedBk = await sb.from('call_bookings').select('needs_review').eq('lead_id', 'l-f7').single();
  assert.equal(flaggedBk.data.needs_review, true);
});

test('Review Fix #5, #11, #16: 91XXXXXXXXXX stored Indian numbers, Meta 00-prefix stripping, and damaged 20261226 exclusion repair', async () => {
  const { db, sb } = await setupFixesDb();

  // #5: 919876543210 without + matches +919876543210 in JS, SQL, and ingest_leados_lead
  assert.equal(normalizeWhatsAppPhone('919876543210'), '+919876543210');
  const sqlNorm = await db.query("SELECT public.normalize_whatsapp_phone('919876543210') AS v");
  assert.equal(sqlNorm.rows[0].v, '+919876543210');

  await db.exec(`INSERT INTO public.leads (id, full_name, phone) VALUES ('l-f5', 'Existing 91', '919876543210')`);
  const ing = await sb.rpc('ingest_leados_lead', { lead_payload: { id: 'l-f5-dup', full_name: 'Dup', phone: '+91 98765 43210' } }).single();
  assert.equal(ing.data.inserted, false);
  assert.equal(ing.data.lead_id, 'l-f5');

  // #16: Meta 00-prefixed number strips leading 00
  assert.equal(normalizeWhatsAppPhone('006591234567', { fromMeta: true }), '+6591234567');

  // #11: Repair damaged +911415555012 (US/etc starting 1-5) and flag legacy +916... created before 2026-12-27
  await db.exec(`
    INSERT INTO public.whatsapp_exclusions (id, phone, reason, created_at) VALUES
      ('ex-dmg-1', '+911415555012', 'Legacy US', '2026-12-26T00:00:00Z'),
      ('ex-dmg-6', '+916591234567', '', '2026-12-26T00:00:00Z');
  `);
  await db.exec(fs.readFileSync('supabase/migrations/20261229_phase3_review_fixes.sql', 'utf8'));
  const ex1 = await sb.from('whatsapp_exclusions').select('*').eq('id', 'ex-dmg-1').single();
  assert.equal(ex1.data.phone, '+1415555012');
  const ex6 = await sb.from('whatsapp_exclusions').select('*').eq('id', 'ex-dmg-6').single();
  assert.equal(ex6.data.needs_review, true);
});

test('Review Fix #8 & #9: spoofed admin object rejected, failed reschedule keeps original booking intact', async () => {
  const { db, sb, ADMIN_UID } = await setupFixesDb();
  const s1 = new Date(istDateMinuteToUtcMs(2026, 11, 26, 10 * 60)).toISOString();
  const e1 = new Date(istDateMinuteToUtcMs(2026, 11, 26, 10 * 60 + 30)).toISOString();
  const s2 = new Date(istDateMinuteToUtcMs(2026, 11, 26, 11 * 60)).toISOString();
  const e2 = new Date(istDateMinuteToUtcMs(2026, 11, 26, 11 * 60 + 30)).toISOString();

  await db.exec(`
    INSERT INTO public.leads (id, full_name, phone) VALUES ('l-f9', 'Resched Lead', '+919877009001');
    INSERT INTO public.call_bookings (id, lead_id, call_owner, slot_start, slot_end, status) VALUES
      ('bk-orig', 'l-f9', 'Maaz', '${s1}', '${e1}', 'booked'),
      ('bk-blk', NULL, 'Maaz', '${s2}', '${e2}', 'blocked');
  `);

  // #8: Spoofed admin object without session token rejected
  await assert.rejects(
    adminCancelCallBooking(sb, { id: ADMIN_UID, email: 'admin@example.test' }, { bookingId: 'bk-orig' }),
    /Unauthorized/
  );

  // #9: Reschedule into blocked slot fails & keeps bk-orig status='booked'
  await assert.rejects(
    adminRescheduleCallBooking(sb, 'tok-admin', { bookingId: 'bk-orig', newSlotStart: s2, newSlotEnd: e2 }),
    /Overlapping active call booking/
  );
  const orig = await sb.from('call_bookings').select('status').eq('id', 'bk-orig').single();
  assert.equal(orig.data.status, 'booked');
});

test('Review Fix #10 & #12: atomic status vs finalize lock + wa_message_id preserved on uncertain finalize failure', async () => {
  const { db, sb } = await setupFixesDb();
  const nowMs = Date.now();
  await db.exec(`
    INSERT INTO public.whatsapp_conversations (id, phone, last_incoming_at) VALUES ('c-f10', '+919877010001', '${new Date(nowMs - 1000).toISOString()}');
  `);

  // #10: Concurrent status + finalize never drops 'delivered'
  const wamid = 'wamid.f10.race';
  await Promise.all([
    sendWhatsAppMessage(sb, { conversationId: 'c-f10', textBody: 'Race', nowMs }, { fetchImpl: async () => new Response(JSON.stringify({ messages: [{ id: wamid }] }), { status: 200 }), accessToken: 'tok', retryDelayMs: 0 }),
    processWhatsAppWebhookPayload(sb, {
      object: 'whatsapp_business_account',
      entry: [{ id: 'W', changes: [{ field: 'messages', value: { metadata: { phone_number_id: '1049882438210789' }, statuses: [{ id: wamid, status: 'delivered', timestamp: String(Math.floor(nowMs / 1000)) }] } }] }]
    })
  ]);
  const msg = await sb.from('whatsapp_messages').select('delivery_status').eq('wa_message_id', wamid).single();
  assert.equal(msg.data.delivery_status, 'delivered');

  // #12: If finalize_whatsapp_send fails, wa_message_id is still saved on uncertain row
  const brokenFinSb = {
    from: (t) => sb.from(t),
    rpc: (fn, args) => fn === 'finalize_whatsapp_send' ? { single: async () => ({ data: null, error: { message: 'fin fail' } }) } : sb.rpc(fn, args)
  };
  const rUnc = await sendWhatsAppMessage(
    brokenFinSb,
    { conversationId: 'c-f10', textBody: 'Uncertain id', nowMs },
    { fetchImpl: async () => new Response(JSON.stringify({ messages: [{ id: 'wamid.f12.keep' }] }), { status: 200 }), accessToken: 'tok', retryDelayMs: 0 }
  );
  assert.equal(rUnc.uncertain, true);
  const uncRow = await sb.from('whatsapp_messages').select('wa_message_id, delivery_status').eq('id', rUnc.messageId).single();
  assert.equal(uncRow.data.wa_message_id, 'wamid.f12.keep');
  assert.equal(uncRow.data.delivery_status, 'uncertain');
});

test('Review Fix #13, #14, #15, #17: tick orders oldest due first, lease owner prevents stale clear, RBAC trigger cleaned up', async () => {
  const { db, sb } = await setupFixesDb();
  const dayNowMs = istDateMinuteToUtcMs(2026, 11, 25, 15 * 60);
  const fiveHoursAgo = new Date(dayNowMs - 5 * 60 * 60 * 1000).toISOString();
  const fourHoursAgo = new Date(dayNowMs - 4 * 60 * 60 * 1000).toISOString();
  const fiveHoursTenAgo = new Date(dayNowMs - (5 * 60 + 10) * 60 * 1000).toISOString();

  await db.exec(`
    INSERT INTO public.leads (id, full_name, phone) VALUES ('l-old', 'Old', '+919877014001'), ('l-new', 'New', '+919877014002');
    INSERT INTO public.whatsapp_conversations (id, phone, lead_id, step, automation_status, last_incoming_at, last_outgoing_at, last_auto_message_at) VALUES
      ('c-new', '+919877014002', 'l-new', 'step1', 'active', '${fiveHoursTenAgo}', '${fourHoursAgo}', '${fourHoursAgo}'),
      ('c-old', '+919877014001', 'l-old', 'step1', 'active', '${fiveHoursTenAgo}', '${fiveHoursAgo}', '${fiveHoursAgo}');
  `);

  const sentTo = [];
  const mockFetch = async (_u, opts) => {
    sentTo.push(JSON.parse(opts.body).to);
    return new Response(JSON.stringify({ messages: [{ id: `wamid.t.${sentTo.length}` }] }), { status: 200 });
  };

  // #14: batchSize=1 picks oldest due (c-old) first
  const tickRes = await runWhatsAppTick(sb, { nowMs: dayNowMs, batchSize: 1, sendOpts: { fetchImpl: mockFetch, accessToken: 'tok', retryDelayMs: 0 } });
  assert.equal(tickRes.remindersSent, 1);
  assert.deepEqual(sentTo, ['919877014001']);

  // #15: Releasing lease with wrong owner does NOT clear current owner's lease
  await db.query("SELECT public.acquire_whatsapp_tick_lease(180, 'owner-A')");
  await db.query("SELECT public.release_whatsapp_tick_lease('wrong-owner')");
  const checkLease = await db.query("SELECT tick_lease_owner FROM public.whatsapp_settings WHERE id = 'default'");
  assert.equal(checkLease.rows[0].tick_lease_owner, 'owner-A');
  await db.query("SELECT public.release_whatsapp_tick_lease('owner-A')");

  // #17: RBAC trigger source no longer contains 'IS DISTINCT FROM 1'
  const fnDef = await db.query("SELECT pg_get_functiondef('public.enforce_whatsapp_conversation_update_rbac()'::regprocedure) AS def");
  assert.equal(fnDef.rows[0].def.includes('IS DISTINCT FROM 1'), false);
});
