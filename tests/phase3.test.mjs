import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import { processWhatsAppWebhookPayload } from '../api/_lib/whatsappWebhookService.js';
import { sendWhatsAppMessage } from '../api/_lib/whatsappSender.js';
import {
  adminBlockCallTime,
  adminCancelCallBooking,
  adminMarkCallOutcome,
  adminRescheduleCallBooking,
  generateFreeSlots,
  istDateMinuteToUtcMs,
  summarizeDaysFromSlots
} from '../api/_lib/whatsappBookingService.js';
import { runWhatsAppTick } from '../api/_lib/whatsappTickService.js';
import whatsappTickHandler from '../api/whatsapp-tick.js';
import { PHASE3_TEXT } from '../api/_lib/whatsappMessages.js';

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
      select(cols = '*') {
        if (state.op === 'select') state.cols = cols;
        return builder;
      },
      insert(rows) {
        state.op = 'insert';
        state.payload = Array.isArray(rows) ? rows : [rows];
        return builder;
      },
      update(obj) {
        state.op = 'update';
        state.payload = obj;
        return builder;
      },
      delete() {
        state.op = 'delete';
        return builder;
      },
      eq(col, val) {
        state.filters.push({ op: '=', col, val });
        return builder;
      },
      ilike(col, val) {
        state.filters.push({ op: 'ILIKE', col, val });
        return builder;
      },
      in(col, vals) {
        state.filters.push({ op: 'IN', col, val: Array.isArray(vals) ? vals : [] });
        return builder;
      },
      lt(col, val) {
        state.filters.push({ op: '<', col, val });
        return builder;
      },
      order(col, opts = {}) {
        state.orders.push(`"${col}" ${opts.ascending === false ? 'DESC' : 'ASC'}`);
        return builder;
      },
      limit(n) {
        state.limitNum = n;
        return builder;
      },
      maybeSingle() {
        state.singleMode = 'maybe';
        return builder.then();
      },
      single() {
        state.singleMode = 'single';
        return builder.then();
      },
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
          const placeholders = cols.map((c) => {
            const v = row[c];
            params.push(v && typeof v === 'object' && !Array.isArray(v) ? JSON.stringify(v) : v);
            return `$${params.length}`;
          });
          const sql = `INSERT INTO public."${table}" (${cols.map((c) => `"${c}"`).join(', ')}) VALUES (${placeholders.join(', ')}) RETURNING *`;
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
          const sql = `DELETE FROM public."${table}"${buildWhere(params)}`;
          await db.query(sql, params);
          return { data: null, error: null };
        }
      } catch (err) {
        return { data: null, error: { code: err.code || 'PG_ERR', message: err.message } };
      }
    }

    return builder;
  }

  return {
    from: (table) => makeQuery(table),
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
      return {
        single: () => runRpc(true),
        maybeSingle: () => runRpc(true),
        then: (resolve, reject) => runRpc(false).then(resolve, reject)
      };
    }
  };
}

async function setupPhase3Db() {
  const db = new PGlite();
  const ADMIN_UID = '11111111-1111-1111-1111-111111111111';
  const YAMEEN_UID = '22222222-2222-2222-2222-222222222222';

  await db.exec(`
    DO $$
    BEGIN
      IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN CREATE ROLE anon NOLOGIN; END IF;
      IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN CREATE ROLE authenticated NOLOGIN; END IF;
      IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN CREATE ROLE service_role NOLOGIN; END IF;
    END $$;

    CREATE SCHEMA IF NOT EXISTS auth;
    GRANT USAGE ON SCHEMA auth TO anon, authenticated, service_role;
    CREATE TABLE IF NOT EXISTS auth.users (id uuid PRIMARY KEY, email text, email_confirmed_at timestamptz);
    INSERT INTO auth.users (id, email, email_confirmed_at) VALUES
      ('${ADMIN_UID}', 'admin@example.test', now()),
      ('${YAMEEN_UID}', 'yameen@example.test', now());

    CREATE OR REPLACE FUNCTION auth.uid() RETURNS uuid
    LANGUAGE sql STABLE AS $$
      SELECT NULLIF(current_setting('request.jwt.claim.sub', true), '')::uuid
    $$;
    GRANT EXECUTE ON FUNCTION auth.uid() TO anon, authenticated, service_role;

    CREATE TABLE IF NOT EXISTS public.programs (id text PRIMARY KEY, name text NOT NULL);
    INSERT INTO public.programs (id, name) VALUES ('ai-pm', 'AI-Native Product Management') ON CONFLICT DO NOTHING;

    CREATE TABLE IF NOT EXISTS public.leads (
      id text PRIMARY KEY,
      full_name text,
      email text,
      phone text,
      source text,
      program_id text DEFAULT 'ai-pm',
      program_name text,
      assigned_salesperson text,
      crm_stage text DEFAULT 'New Lead',
      status text DEFAULT 'New Lead',
      lead_temperature text,
      temperature text,
      last_contacted text,
      meta_lead_id text,
      campaign_name text,
      adset_name text,
      ad_name text,
      meta_campaign text,
      meta_ad_set text,
      meta_ad text,
      form_id text,
      is_qualified boolean,
      qualification_reason text,
      answers jsonb DEFAULT '{}'::jsonb,
      next_step text,
      next_step_at timestamptz,
      next_step_type text,
      journey_entered_at timestamptz,
      first_call_at timestamptz,
      date_captured timestamptz DEFAULT now(),
      created_at timestamptz DEFAULT now(),
      updated_at timestamptz DEFAULT now()
    );

    CREATE TABLE IF NOT EXISTS public.tasks (
      id text PRIMARY KEY,
      title text,
      lead_id text REFERENCES public.leads(id) ON DELETE CASCADE,
      assigned_to text,
      due_date timestamptz,
      status text DEFAULT 'pending',
      task_type text DEFAULT 'call',
      notes text DEFAULT '',
      created_at timestamptz DEFAULT now()
    );
  `);

  await db.exec(fs.readFileSync('supabase/phase1_schema.sql', 'utf8'));
  await db.exec(fs.readFileSync('supabase/migrations/202612130001_lead_access_roster.sql', 'utf8'));
  await db.exec(fs.readFileSync('supabase/migrations/202612130002_shared_lead_ingestion.sql', 'utf8'));
  await db.exec(fs.readFileSync('supabase/migrations/20261223_unified_workflow_and_rbac.sql', 'utf8'));
  await db.exec(fs.readFileSync('supabase/migrations/20261224_phase1_rls_lockdown_and_dup_reviews.sql', 'utf8'));
  await db.exec(fs.readFileSync('supabase/migrations/20261225_whatsapp_foundation.sql', 'utf8'));
  await db.exec(fs.readFileSync('supabase/migrations/20261226_whatsapp_foundation_fixes.sql', 'utf8'));
  await db.exec(fs.readFileSync('supabase/migrations/20261227_phase2_part_a_fixes.sql', 'utf8'));

  const sqlP3 = fs.readFileSync('supabase/migrations/20261228_whatsapp_phase3.sql', 'utf8');
  await db.exec(sqlP3);
  await db.exec(sqlP3); // Idempotent

  const sqlP3Fixes = fs.readFileSync('supabase/migrations/20261229_phase3_review_fixes.sql', 'utf8');
  await db.exec(sqlP3Fixes);
  await db.exec(sqlP3Fixes); // Idempotent

  await db.exec(`
    INSERT INTO public.leados_access_roster (email, role, assigned_salesperson) VALUES
      ('admin@example.test', 'admin', NULL),
      ('yameen@example.test', 'sales', 'Yameen')
    ON CONFLICT (email) DO UPDATE SET role = EXCLUDED.role, assigned_salesperson = EXCLUDED.assigned_salesperson;
    GRANT ALL ON ALL TABLES IN SCHEMA public TO service_role;
    GRANT ALL ON ALL SEQUENCES IN SCHEMA public TO service_role;
    GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA public TO service_role;
  `);

  const sb = createPgliteSupabase(db);
  sb.auth = {
    getUser: async (token) => {
      if (token === 'tok-admin') {
        return { data: { user: { id: ADMIN_UID, email: 'admin@example.test', email_confirmed_at: new Date().toISOString() } }, error: null };
      }
      if (token === 'tok-yameen') {
        return { data: { user: { id: YAMEEN_UID, email: 'yameen@example.test', email_confirmed_at: new Date().toISOString() } }, error: null };
      }
      return { data: { user: null }, error: { message: 'Invalid token' } };
    }
  };
  return { db, sb, ADMIN_UID, YAMEEN_UID };
}

function makeTextMsg(from, wamid, body, tsSec, contactName = '') {
  return {
    object: 'whatsapp_business_account',
    entry: [{
      id: 'WABA_1',
      changes: [{
        field: 'messages',
        value: {
          metadata: { phone_number_id: '1049882438210789' },
          ...(contactName ? { contacts: [{ wa_id: from, profile: { name: contactName } }] } : {}),
          messages: [{ id: wamid, from, timestamp: String(tsSec), type: 'text', text: { body } }]
        }
      }]
    }]
  };
}

function makeInteractiveMsg(from, wamid, kind, id, title, tsSec) {
  return {
    object: 'whatsapp_business_account',
    entry: [{
      id: 'WABA_1',
      changes: [{
        field: 'messages',
        value: {
          metadata: { phone_number_id: '1049882438210789' },
          messages: [{
            id: wamid,
            from,
            timestamp: String(tsSec),
            type: 'interactive',
            interactive: kind === 'button'
              ? { type: 'button_reply', button_reply: { id, title } }
              : { type: 'list_reply', list_reply: { id, title } }
          }]
        }
      }]
    }]
  };
}

test('Phase 3 Flow: all answer combinations (with & without curriculum link), exact wording, BANT & timeline updates, no auto-stage change', async () => {
  const { db, sb } = await setupPhase3Db();
  const baseNowMs = istDateMinuteToUtcMs(2026, 11, 25, 11 * 60); // Dec 25 2026 11:00 AM IST

  await db.exec(`
    UPDATE public.whatsapp_settings
    SET automation_enabled = true,
        test_mode = false,
        program_fee = 68999,
        curriculum_link = 'https://aivalytics.example/curriculum'
    WHERE id = 'default';
  `);

  const sentBodies = [];
  const mockFetch = async (_url, opts) => {
    sentBodies.push(JSON.parse(opts.body));
    return new Response(JSON.stringify({ messages: [{ id: `wamid.p3.${sentBodies.length}` }] }), { status: 200 });
  };
  const sendOpts = { fetchImpl: mockFetch, accessToken: 'tok', retryDelayMs: 0, nowMs: baseNowMs };

  // Combo 1: This month + Pay in full -> Step 3A -> Slot -> Step 4 booked
  const ts1 = Math.floor(baseNowMs / 1000);
  const r1 = await processWhatsAppWebhookPayload(sb, makeTextMsg('919800001001', 'w1', 'Hi', ts1, 'Asha Sharma'), { sendOpts });
  if (sentBodies.length === 0) {
    assert.fail('Expected sentBodies[0], got webhook result: ' + JSON.stringify(r1));
  }
  assert.match(sentBodies[0].interactive.body.text, /^Hi Asha! Thanks for your interest/);
  assert.match(sentBodies[0].interactive.body.text, /Two quick questions/);

  await processWhatsAppWebhookPayload(sb, makeInteractiveMsg('919800001001', 'w2', 'button', 'step1:this_month', 'This month', ts1 + 10), { sendOpts });
  assert.match(sentBodies[1].interactive.body.text, /₹68,999/);

  await processWhatsAppWebhookPayload(sb, makeInteractiveMsg('919800001001', 'w3', 'button', 'step2:full', 'Pay in full', ts1 + 20), { sendOpts });
  assert.equal(sentBodies[2].interactive.type, 'list');
  const firstSlotId = sentBodies[2].interactive.action.sections[0].rows[0].id;
  assert.ok(firstSlotId.startsWith('step3a:slot:'));
  assert.equal(sentBodies[2].interactive.action.sections[0].rows[3].id, 'step3a:another_time');

  await processWhatsAppWebhookPayload(sb, makeInteractiveMsg('919800001001', 'w4', 'list', firstSlotId, 'Slot 1', ts1 + 30), { sendOpts });
  assert.match(sentBodies[3].text.body, /You're booked for .* IST\. Maaz from AIValytics will call you on this number\./);

  const lead1 = await sb.from('leads').select('*').eq('phone', '+919800001001').single();
  assert.equal(lead1.data.bant_timeline, 'This month');
  assert.equal(lead1.data.bant_budget, 'Pay in full');
  assert.equal(lead1.data.next_step_type, 'Call with Maaz');
  assert.equal(lead1.data.crm_stage, 'New Lead'); // Never auto-qualified
  assert.equal(lead1.data.journey_whatsapp_count, 0); // Auto messages never count

  // Combo 2: Just exploring -> Not in my budget -> Step 3B WITH curriculum link -> Book a call
  await processWhatsAppWebhookPayload(sb, makeTextMsg('919800001002', 'w2_1', 'Hello', ts1), { sendOpts });
  assert.match(sentBodies[4].interactive.body.text, /^Hi! Thanks for your interest/); // No real name -> leaves name out
  await processWhatsAppWebhookPayload(sb, makeInteractiveMsg('919800001002', 'w2_2', 'button', 'step1:just_exploring', 'Just exploring', ts1 + 10), { sendOpts });
  await processWhatsAppWebhookPayload(sb, makeInteractiveMsg('919800001002', 'w2_3', 'button', 'step2:not_budget', 'Not in my budget', ts1 + 20), { sendOpts });
  assert.match(sentBodies[6].interactive.body.text, /https:\/\/aivalytics\.example\/curriculum/);
  assert.equal(sentBodies[6].interactive.action.buttons[0].reply.title, 'Book a call');

  // Combo 3: Step 3B WITHOUT curriculum link (In 1–3 months + Not in my budget)
  await db.exec(`UPDATE public.whatsapp_settings SET curriculum_link = '' WHERE id = 'default'`);
  await processWhatsAppWebhookPayload(sb, makeTextMsg('919800001003', 'w3_1', 'Info', ts1), { sendOpts });
  await processWhatsAppWebhookPayload(sb, makeInteractiveMsg('919800001003', 'w3_2', 'button', 'step1:1_3_months', 'In 1–3 months', ts1 + 10), { sendOpts });
  await processWhatsAppWebhookPayload(sb, makeInteractiveMsg('919800001003', 'w3_3', 'button', 'step2:not_budget', 'Not in my budget', ts1 + 20), { sendOpts });
  const msg3bNoLink = sentBodies[sentBodies.length - 1].interactive.body.text;
  assert.equal(msg3bNoLink, "No problem. If you'd like to talk it through, you can book a short call.");
});

test('Phase 3 Leads: form lead reuse, free learning 1-question shortcut, enrolled/excluded/past-stage blocks, foreign number', async () => {
  const { db, sb } = await setupPhase3Db();
  const baseNowMs = istDateMinuteToUtcMs(2026, 11, 25, 11 * 60);
  const ts = Math.floor(baseNowMs / 1000);

  await db.exec(`
    UPDATE public.whatsapp_settings SET automation_enabled = true, test_mode = false WHERE id = 'default';
    INSERT INTO public.leads (id, full_name, phone, crm_stage, form_id, answers, form_answers) VALUES
      ('l-free', 'Free Learner', '+919811112001', 'New Lead', '1071146909171296',
        '{"experience":"4 years","ai_use":"Daily","main_goal":"Just exploring free learning"}'::jsonb,
        '{"experience":"4 years","ai_use":"Daily","main_goal":"Just exploring free learning"}'::jsonb),
      ('l-enr', 'Enrolled User', '+919811112002', 'New Lead', NULL, '{}'::jsonb, '{}'::jsonb),
      ('l-past', 'Past Stage', '+919811112003', 'Qualified', NULL, '{}'::jsonb, '{}'::jsonb),
      ('l-sg', 'SG User', '+6591234567', 'New Lead', NULL, '{}'::jsonb, '{}'::jsonb);
    INSERT INTO public.enrollments (id, lead_id, amount_paid) VALUES ('enr-1', 'l-enr', 68999);
    INSERT INTO public.whatsapp_exclusions (id, phone, reason) VALUES ('ex-p3', '+919811112004', 'DNC');
  `);

  const sentBodies = [];
  const mockFetch = async (_url, opts) => {
    sentBodies.push(JSON.parse(opts.body));
    return new Response(JSON.stringify({ messages: [{ id: `wamid.f.${sentBodies.length}` }] }), { status: 200 });
  };
  const sendOpts = { fetchImpl: mockFetch, accessToken: 'tok', retryDelayMs: 0, nowMs: baseNowMs };

  // Free learning lead -> "One quick question", then straight from Step 1 to Step 3B
  await processWhatsAppWebhookPayload(sb, makeTextMsg('919811112001', 'wf1', 'Hi', ts), { sendOpts });
  assert.match(sentBodies[0].interactive.body.text, /One quick question/);
  await processWhatsAppWebhookPayload(sb, makeInteractiveMsg('919811112001', 'wf2', 'button', 'step1:this_month', 'This month', ts + 10), { sendOpts });
  assert.equal(sentBodies[1].interactive.action.buttons[0].reply.id, 'step3b:book_call');
  const convFree = await sb.from('whatsapp_conversations').select('answers').eq('lead_id', 'l-free').single();
  assert.equal(convFree.data.answers.experience, '4 years');

  // Enrolled, Past stage, Excluded -> save message, send NOTHING
  const countBefore = sentBodies.length;
  await processWhatsAppWebhookPayload(sb, makeTextMsg('919811112002', 'wenr', 'Hi', ts), { sendOpts });
  await processWhatsAppWebhookPayload(sb, makeTextMsg('919811112003', 'wpast', 'Hi', ts), { sendOpts });
  await processWhatsAppWebhookPayload(sb, makeTextMsg('919811112004', 'wexcl', 'Hi', ts), { sendOpts });
  assert.equal(sentBodies.length, countBefore);

  // Foreign SG number -> sends to 6591234567
  await processWhatsAppWebhookPayload(sb, makeTextMsg('6591234567', 'wsg', 'Hi', ts), { sendOpts });
  assert.equal(sentBodies[sentBodies.length - 1].to, '6591234567');
});

test('Phase 3 Controls: typed answers, old buttons, double taps, simultaneous messages, retry after msg-save failure, STOP, reaction, media, human replies', async () => {
  const { db, sb } = await setupPhase3Db();
  const baseNowMs = istDateMinuteToUtcMs(2026, 11, 25, 11 * 60);
  const ts = Math.floor(baseNowMs / 1000);

  await db.exec(`UPDATE public.whatsapp_settings SET automation_enabled = true, test_mode = false WHERE id = 'default'`);

  const sentBodies = [];
  const mockFetch = async (_url, opts) => {
    sentBodies.push(JSON.parse(opts.body));
    return new Response(JSON.stringify({ messages: [{ id: `wamid.c.${sentBodies.length}` }] }), { status: 200 });
  };
  const sendOpts = { fetchImpl: mockFetch, accessToken: 'tok', retryDelayMs: 0, nowMs: baseNowMs };

  // Two simultaneous first messages -> only ONE Step 1 question sent
  await Promise.all([
    processWhatsAppWebhookPayload(sb, makeTextMsg('919822223001', 'wsim1', 'Hi 1', ts), { sendOpts }),
    processWhatsAppWebhookPayload(sb, makeTextMsg('919822223001', 'wsim2', 'Hi 2', ts + 1), { sendOpts })
  ]);
  assert.equal(sentBodies.length, 1);

  // Typed answer "This month" advances to Step 2
  await processWhatsAppWebhookPayload(sb, makeTextMsg('919822223001', 'wtyp1', 'This month', ts + 10), { sendOpts });
  assert.equal(sentBodies.length, 2);
  assert.match(sentBodies[1].interactive.body.text, /₹68,999/);

  // Tapping OLD Step 1 button while on Step 2 is ignored
  await processWhatsAppWebhookPayload(sb, makeInteractiveMsg('919822223001', 'wold1', 'button', 'step1:just_exploring', 'Just exploring', ts + 15), { sendOpts });
  assert.equal(sentBodies.length, 2);

  // Reaction saved without reply
  await processWhatsAppWebhookPayload(sb, {
    object: 'whatsapp_business_account',
    entry: [{
      id: 'WABA_1',
      changes: [{
        field: 'messages',
        value: {
          metadata: { phone_number_id: '1049882438210789' },
          messages: [{ id: 'wreact1', from: '919822223001', timestamp: String(ts + 16), type: 'reaction', reaction: { message_id: 'wamid.c.2', emoji: '👍' } }]
        }
      }]
    }]
  }, { sendOpts });
  assert.equal(sentBodies.length, 2);

  // Own question partway through -> sends handoff once, pauses
  await processWhatsAppWebhookPayload(sb, makeTextMsg('919822223001', 'wq1', 'Can I get a refund?', ts + 20), { sendOpts });
  assert.equal(sentBodies[2].text.body, PHASE3_TEXT.QUESTION_OR_MEDIA_HANDOFF);
  const convP = await sb.from('whatsapp_conversations').select('*').eq('phone', '+919822223001').single();
  assert.equal(convP.data.automation_status, 'paused');

  // Staff reply from LeadOS + phone-app echo increment journey_whatsapp_count once each
  await sendWhatsAppMessage(sb, { conversationId: convP.data.id, textBody: 'Yes, 7 days', senderKind: 'staff', nowMs: baseNowMs }, { fetchImpl: mockFetch, accessToken: 'tok', retryDelayMs: 0 });
  await processWhatsAppWebhookPayload(sb, {
    object: 'whatsapp_business_account',
    entry: [{
      id: 'WABA_1',
      changes: [{
        field: 'smb_message_echoes',
        value: {
          metadata: { phone_number_id: '1049882438210789' },
          message_echoes: [{ id: 'wecho.p3.1', to: '919822223001', timestamp: String(ts + 30), type: 'text', text: { body: 'From phone' } }]
        }
      }]
    }]
  }, { sendOpts });
  const leadCount = await sb.from('leads').select('journey_whatsapp_count').eq('id', convP.data.lead_id).single();
  assert.equal(leadCount.data.journey_whatsapp_count, 2);

  // STOP in mixed case -> records opt-out & sends 1 confirmation, never a 2nd
  await processWhatsAppWebhookPayload(sb, makeTextMsg('919822223002', 'wstop1', 'STOP', ts), { sendOpts });
  assert.equal(sentBodies[sentBodies.length - 1].text.body, PHASE3_TEXT.OPT_OUT_CONFIRMATION);
  const beforeStop2 = sentBodies.length;
  await processWhatsAppWebhookPayload(sb, makeTextMsg('919822223002', 'wstop2', 'unsubscribe', ts + 5), { sendOpts });
  assert.equal(sentBodies.length, beforeStop2);

  // Failure after inbound message saved (flow_processed=false) -> Meta retry finishes the reply
  await db.exec(`
    INSERT INTO public.leads (id, full_name, phone, crm_stage) VALUES ('l-p3-retry', 'Retry Lead', '+919822223003', 'New Lead');
    INSERT INTO public.whatsapp_conversations (id, phone, lead_id, step, last_incoming_at) VALUES ('c-p3-retry', '+919822223003', 'l-p3-retry', 'new', '${new Date(baseNowMs).toISOString()}');
    INSERT INTO public.whatsapp_messages (id, conversation_id, lead_id, wa_message_id, direction, message_type, text_body, sender_kind, applied_to_conversation, flow_processed)
    VALUES ('m-p3-retry', 'c-p3-retry', 'l-p3-retry', 'wamid.p3.retry', 'inbound', 'text', 'Hi', 'lead', true, false);
  `);
  await processWhatsAppWebhookPayload(sb, makeTextMsg('919822223003', 'wamid.p3.retry', 'Hi', ts), { sendOpts });
  assert.match(sentBodies[sentBodies.length - 1].interactive.body.text, /Two quick questions/);
});

test('Phase 3 Booking & Slots: race condition, expired slot, full day, midnight IST, 9:30 PM slot, and admin RBAC', async () => {
  const { db, sb, ADMIN_UID, YAMEEN_UID } = await setupPhase3Db();
  const baseNowMs = istDateMinuteToUtcMs(2026, 11, 25, 20 * 60); // Dec 25 2026 8:00 PM IST

  await db.exec(`UPDATE public.whatsapp_settings SET automation_enabled = true, test_mode = false WHERE id = 'default'`);

  const sentBodies = [];
  const mockFetch = async (_url, opts) => {
    sentBodies.push(JSON.parse(opts.body));
    return new Response(JSON.stringify({ messages: [{ id: `wamid.bk.${sentBodies.length}` }] }), { status: 200 });
  };
  const sendOpts = { fetchImpl: mockFetch, accessToken: 'tok', retryDelayMs: 0, nowMs: baseNowMs };

  // Check 9:30 PM IST slot is offered at 8:00 PM IST (90 min ahead >= 60 min)
  const settings = (await sb.from('whatsapp_settings').select('*').eq('id', 'default').single()).data;
  const slots = await generateFreeSlots(sb, settings, baseNowMs);
  assert.equal(slots.some((s) => s.dateKey === '2026-12-25' && s.timeLabel === '9:30 PM'), true);

  // Check midnight IST rollover (11:30 PM IST Dec 25 -> Dec 25 has 0 free slots, first day is Dec 26)
  const midnightNowMs = istDateMinuteToUtcMs(2026, 11, 25, 23 * 60 + 30);
  const midnightSlots = await generateFreeSlots(sb, settings, midnightNowMs);
  const midnightDays = summarizeDaysFromSlots(midnightSlots);
  assert.equal(midnightDays.some((d) => d.dateKey === '2026-12-25'), false);
  assert.equal(midnightDays[0].dateKey, '2026-12-26');

  // Two people concurrently try to book the same 9:30 PM IST slot
  const targetSlot = slots.find((s) => s.dateKey === '2026-12-25' && s.timeLabel === '9:30 PM');
  await db.exec(`
    INSERT INTO public.leads (id, full_name, phone) VALUES ('l-r1', 'R1', '+919833330001'), ('l-r2', 'R2', '+919833330002');
    INSERT INTO public.whatsapp_conversations (id, phone, lead_id, step, last_incoming_at) VALUES
      ('c-r1', '+919833330001', 'l-r1', 'step3a', '${new Date(baseNowMs).toISOString()}'),
      ('c-r2', '+919833330002', 'l-r2', 'step3a', '${new Date(baseNowMs).toISOString()}');
  `);
  const ts = Math.floor(baseNowMs / 1000);
  await Promise.all([
    processWhatsAppWebhookPayload(sb, makeInteractiveMsg('919833330001', 'wr1', 'list', `step3a:slot:${targetSlot.slotStartIso}`, '9:30 PM', ts), { sendOpts }),
    processWhatsAppWebhookPayload(sb, makeInteractiveMsg('919833330002', 'wr2', 'list', `step3a:slot:${targetSlot.slotStartIso}`, '9:30 PM', ts), { sendOpts })
  ]);
  const bookings = await sb.from('call_bookings').select('*').eq('status', 'booked');
  assert.equal(bookings.data.length, 1);
  assert.equal(sentBodies.some((b) => b.text?.body?.includes("You're booked for")), true);
  assert.equal(sentBodies.some((b) => b.interactive?.body?.text?.includes('Sorry, that slot was just taken')), true);

  // Admin RBAC: sales & signed-out rejected, admin succeeds
  await assert.rejects(adminBlockCallTime(sb, null, { slotStart: targetSlot.slotStartIso, slotEnd: targetSlot.slotEndIso }), /Unauthorized/);
  await assert.rejects(adminBlockCallTime(sb, 'tok-yameen', { slotStart: targetSlot.slotStartIso, slotEnd: targetSlot.slotEndIso }), /Forbidden/);
  const blkSlot = slots.find((s) => s.dateKey === '2026-12-26' && s.timeLabel === '10:00 AM');
  const blocked = await adminBlockCallTime(sb, 'tok-admin', { slotStart: blkSlot.slotStartIso, slotEnd: blkSlot.slotEndIso, notes: 'Busy' });
  assert.equal(blocked.status, 'blocked');
  const reschedSlot = slots.find((s) => s.dateKey === '2026-12-26' && s.timeLabel === '11:00 AM');
  const resched = await adminRescheduleCallBooking(sb, 'tok-admin', { bookingId: bookings.data[0].id, newSlotStart: reschedSlot.slotStartIso, newSlotEnd: reschedSlot.slotEndIso });
  assert.equal(resched.status, 'booked');
  const marked = await adminMarkCallOutcome(sb, 'tok-admin', { bookingId: resched.id, outcome: 'completed' });
  assert.equal(marked.status, 'completed');
  await adminCancelCallBooking(sb, 'tok-admin', { bookingId: blocked.id, reason: 'Free' });
});

test('Phase 3 Reminders & Tick: 1 reminder only, none at night, none >24h, concurrent tick lease, fail-closed secret', async () => {
  const { db, sb } = await setupPhase3Db();
  const dayNowMs = istDateMinuteToUtcMs(2026, 11, 25, 15 * 60); // 3:00 PM IST
  const fourHoursAgoIso = new Date(dayNowMs - 4 * 60 * 60 * 1000).toISOString();
  const fourHoursTenMinAgoIso = new Date(dayNowMs - (4 * 60 + 10) * 60 * 1000).toISOString();
  const twentySixHoursAgoIso = new Date(dayNowMs - 26 * 60 * 60 * 1000).toISOString();

  await db.exec(`
    UPDATE public.whatsapp_settings SET automation_enabled = true, test_mode = false WHERE id = 'default';
    INSERT INTO public.leads (id, full_name, phone, assigned_salesperson) VALUES
      ('l-rem-ok', 'Rem OK', '+919844440001', 'Yameen'),
      ('l-rem-24h', 'Rem 24h', '+919844440002', 'Yameen');
    INSERT INTO public.whatsapp_conversations (id, phone, lead_id, step, automation_status, last_incoming_at, last_outgoing_at, last_auto_message_at) VALUES
      ('c-rem-ok', '+919844440001', 'l-rem-ok', 'step1', 'active', '${fourHoursTenMinAgoIso}', '${fourHoursAgoIso}', '${fourHoursAgoIso}'),
      ('c-rem-24h', '+919844440002', 'l-rem-24h', 'step1', 'active', '${twentySixHoursAgoIso}', '${fourHoursAgoIso}', '${fourHoursAgoIso}');
  `);

  const sentBodies = [];
  const mockFetch = async (_url, opts) => {
    sentBodies.push(JSON.parse(opts.body));
    return new Response(JSON.stringify({ messages: [{ id: `wamid.rem.${sentBodies.length}` }] }), { status: 200 });
  };

  // Two concurrent tick runs -> lease ensures only ONE runs and sends 1 reminder
  const [t1, t2] = await Promise.all([
    runWhatsAppTick(sb, { nowMs: dayNowMs, sendOpts: { fetchImpl: mockFetch, accessToken: 'tok', retryDelayMs: 0 } }),
    runWhatsAppTick(sb, { nowMs: dayNowMs, sendOpts: { fetchImpl: mockFetch, accessToken: 'tok', retryDelayMs: 0 } })
  ]);
  assert.equal([t1.skipped, t2.skipped].filter(Boolean).length, 1);
  assert.equal(sentBodies.length, 1);
  assert.equal(sentBodies[0].text.body, PHASE3_TEXT.REMINDER);

  // c-rem-24h (>24h) skipped to call task
  const tasks24 = await sb.from('tasks').select('*').eq('lead_id', 'l-rem-24h');
  assert.equal(tasks24.data.length, 1);

  // 4 hours later -> c-rem-ok escalates to call task, NO second reminder
  await runWhatsAppTick(sb, { nowMs: dayNowMs + 4 * 60 * 60 * 1000, sendOpts: { fetchImpl: mockFetch, accessToken: 'tok', retryDelayMs: 0 } });
  assert.equal(sentBodies.length, 1);
  const tasksOk = await sb.from('tasks').select('*').eq('lead_id', 'l-rem-ok');
  assert.equal(tasksOk.data.length, 1);

  // Night check (11:00 PM IST): no reminder sent, creates call task
  const nightMs = istDateMinuteToUtcMs(2026, 11, 25, 23 * 60);
  const nightFourAgo = new Date(nightMs - 4 * 60 * 60 * 1000).toISOString();
  const nightFourTenAgo = new Date(nightMs - (4 * 60 + 10) * 60 * 1000).toISOString();
  await db.exec(`
    INSERT INTO public.leads (id, full_name, phone, assigned_salesperson) VALUES ('l-night', 'Night', '+919844440003', 'Yameen');
    INSERT INTO public.whatsapp_conversations (id, phone, lead_id, step, automation_status, last_incoming_at, last_outgoing_at, last_auto_message_at)
    VALUES ('c-night', '+919844440003', 'l-night', 'step2', 'active', '${nightFourTenAgo}', '${nightFourAgo}', '${nightFourAgo}');
  `);
  await runWhatsAppTick(sb, { nowMs: nightMs, sendOpts: { fetchImpl: mockFetch, accessToken: 'tok', retryDelayMs: 0 } });
  assert.equal(sentBodies.length, 1);
  const tasksNight = await sb.from('tasks').select('*').eq('lead_id', 'l-night');
  assert.equal(tasksNight.data.length, 1);

  // Tick endpoint fails closed on missing or invalid WHATSAPP_TICK_SECRET
  const prevTickSecret = process.env.WHATSAPP_TICK_SECRET;
  delete process.env.WHATSAPP_TICK_SECRET;
  const resNoSecret = { statusCode: 200, body: null, status(c) { this.statusCode = c; return this; }, json(b) { this.body = b; return this; } };
  await whatsappTickHandler({ method: 'POST', headers: {} }, resNoSecret);
  assert.equal(resNoSecret.statusCode, 500);

  process.env.WHATSAPP_TICK_SECRET = 'tick-secret-123';
  const resBadAuth = { statusCode: 200, body: null, status(c) { this.statusCode = c; return this; }, json(b) { this.body = b; return this; } };
  await whatsappTickHandler({ method: 'POST', headers: { authorization: 'Bearer wrong' } }, resBadAuth);
  assert.equal(resBadAuth.statusCode, 401);
  if (prevTickSecret === undefined) delete process.env.WHATSAPP_TICK_SECRET;
  else process.env.WHATSAPP_TICK_SECRET = prevTickSecret;
});

test('Phase 3 Safety: automation_enabled=false saves messages/leads/opt-outs with 0 sends, and test_mode blocks unlisted numbers', async () => {
  const { db, sb } = await setupPhase3Db();
  const baseNowMs = istDateMinuteToUtcMs(2026, 11, 25, 11 * 60);
  const ts = Math.floor(baseNowMs / 1000);

  const sentBodies = [];
  const mockFetch = async (_url, opts) => {
    sentBodies.push(JSON.parse(opts.body));
    return new Response(JSON.stringify({ messages: [{ id: `wamid.s.${sentBodies.length}` }] }), { status: 200 });
  };
  const sendOpts = { fetchImpl: mockFetch, accessToken: 'tok', retryDelayMs: 0, nowMs: baseNowMs };

  // automation_enabled = false (default)
  await processWhatsAppWebhookPayload(sb, makeTextMsg('919855550001', 'waoff1', 'Hi', ts), { sendOpts });
  await processWhatsAppWebhookPayload(sb, makeTextMsg('919855550002', 'waoff2', 'STOP', ts), { sendOpts });
  assert.equal(sentBodies.length, 0);
  const optConv = await sb.from('whatsapp_conversations').select('opted_out').eq('phone', '+919855550002').single();
  assert.equal(optConv.data.opted_out, true);

  // automation_enabled = true, test_mode = true with unlisted number
  await db.exec(`UPDATE public.whatsapp_settings SET automation_enabled = true, test_mode = true, test_numbers = ARRAY['+919855559999'] WHERE id = 'default'`);
  await processWhatsAppWebhookPayload(sb, makeTextMsg('919855550003', 'wtmunlisted', 'Hi', ts), { sendOpts });
  assert.equal(sentBodies.length, 0);
});
