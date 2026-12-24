import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import whatsappWebhookHandler from '../api/whatsapp-webhook.js';
import { processWhatsAppWebhookPayload, retryFailedWhatsAppEvents, cleanupOldPendingStatuses } from '../api/_lib/whatsappWebhookService.js';
import { addWhatsAppExclusion, normalizeWhatsAppPhone, sendWhatsAppMessage } from '../api/_lib/whatsappSender.js';
import { PGlite } from '@electric-sql/pglite';

// Minimal Supabase-compatible query adapter backed by real PGlite PostgreSQL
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

async function setupLocalTestDb() {
  const db = new PGlite();
  const ADMIN_UID = '11111111-1111-1111-1111-111111111111';
  const YAMEEN_UID = '22222222-2222-2222-2222-222222222222';
  const OUTSIDER_UID = '33333333-3333-3333-3333-333333333333';
  const HARI_UID = '44444444-4444-4444-4444-444444444444';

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
      ('${YAMEEN_UID}', 'yameen@example.test', now()),
      ('${OUTSIDER_UID}', 'outsider@example.test', now()),
      ('${HARI_UID}', 'hari@example.test', now());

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
      date_captured timestamptz DEFAULT now(),
      created_at timestamptz DEFAULT now(),
      updated_at timestamptz DEFAULT now()
    );

    CREATE TABLE IF NOT EXISTS public.tasks (
      id text PRIMARY KEY,
      lead_id text REFERENCES public.leads(id) ON DELETE CASCADE,
      assigned_to text,
      created_at timestamptz DEFAULT now()
    );
  `);

  await db.exec(fs.readFileSync('supabase/phase1_schema.sql', 'utf8'));
  await db.exec(fs.readFileSync('supabase/migrations/202612130001_lead_access_roster.sql', 'utf8'));
  await db.exec(fs.readFileSync('supabase/migrations/202612130002_shared_lead_ingestion.sql', 'utf8'));
  await db.exec(fs.readFileSync('supabase/migrations/20261223_unified_workflow_and_rbac.sql', 'utf8'));
  await db.exec(fs.readFileSync('supabase/migrations/20261224_phase1_rls_lockdown_and_dup_reviews.sql', 'utf8'));

  const sqlWa = fs.readFileSync('supabase/migrations/20261225_whatsapp_foundation.sql', 'utf8');
  await db.exec(sqlWa);
  await db.exec(sqlWa); // Run twice to verify idempotency

  const sqlWaFixes = fs.readFileSync('supabase/migrations/20261226_whatsapp_foundation_fixes.sql', 'utf8');
  await db.exec(sqlWaFixes);
  await db.exec(sqlWaFixes); // Run twice to verify idempotency

  const sqlPartA = fs.readFileSync('supabase/migrations/20261227_phase2_part_a_fixes.sql', 'utf8');
  await db.exec(sqlPartA);
  await db.exec(sqlPartA); // Run twice to verify idempotency

  const sqlP3 = fs.readFileSync('supabase/migrations/20261228_whatsapp_phase3.sql', 'utf8');
  await db.exec(sqlP3);
  await db.exec(sqlP3); // Run twice to verify idempotency

  const sqlP3Fixes = fs.readFileSync('supabase/migrations/20261229_phase3_review_fixes.sql', 'utf8');
  await db.exec(sqlP3Fixes);
  await db.exec(sqlP3Fixes); // Run twice to verify idempotency

  await db.exec(`
    INSERT INTO public.leados_access_roster (email, role, assigned_salesperson) VALUES
      ('admin@example.test', 'admin', NULL),
      ('yameen@example.test', 'sales', 'Yameen'),
      ('hari@example.test', 'sales', 'Hari')
    ON CONFLICT (email) DO UPDATE SET role = EXCLUDED.role, assigned_salesperson = EXCLUDED.assigned_salesperson;
    GRANT ALL ON ALL TABLES IN SCHEMA public TO service_role;
    GRANT ALL ON ALL SEQUENCES IN SCHEMA public TO service_role;
    GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA public TO service_role;
  `);

  return { db, sb: createPgliteSupabase(db), ADMIN_UID, YAMEEN_UID, OUTSIDER_UID, HARI_UID };
}

function makeMockRes() {
  return {
    statusCode: 200,
    headers: {},
    body: null,
    setHeader(k, v) { this.headers[k] = v; },
    status(c) { this.statusCode = c; return this; },
    json(b) { this.body = b; return this; },
    send(b) { this.body = b; return this; }
  };
}

test('Phase 2 DB: migration runs twice, settings defaults exact, lead delete preserves WhatsApp history, and overlapping bookings blocked', async () => {
  const { db, sb } = await setupLocalTestDb();

  const settings = await sb.from('whatsapp_settings').select('*').eq('id', 'default').single();
  assert.equal(settings.data.automation_enabled, false);
  assert.equal(settings.data.test_mode, true);
  assert.equal(settings.data.form_template_enabled, false);
  assert.equal(settings.data.program_fee, 68999);
  assert.equal(settings.data.call_owner, 'Maaz');
  assert.equal(settings.data.default_assignee, 'Yameen');
  assert.equal(settings.data.daily_first_message_limit, 200);

  // Lead deletion preserves whatsapp_conversations and whatsapp_messages (sets lead_id = NULL)
  await db.exec(`
    INSERT INTO public.leads (id, full_name, phone, assigned_salesperson) VALUES ('del-lead-1', 'Temp Lead', '+919800000001', 'Yameen');
    INSERT INTO public.whatsapp_conversations (id, phone, lead_id) VALUES ('conv-del-1', '+919800000001', 'del-lead-1');
    INSERT INTO public.whatsapp_messages (id, conversation_id, lead_id, wa_message_id, direction, sender_kind, text_body)
      VALUES ('msg-del-1', 'conv-del-1', 'del-lead-1', 'wamid.del1', 'inbound', 'lead', 'Hi');
    DELETE FROM public.leads WHERE id = 'del-lead-1';
  `);
  const convAfterDel = await sb.from('whatsapp_conversations').select('id, lead_id').eq('id', 'conv-del-1').single();
  const msgAfterDel = await sb.from('whatsapp_messages').select('id, lead_id').eq('id', 'msg-del-1').single();
  assert.equal(convAfterDel.data.lead_id, null);
  assert.equal(msgAfterDel.data.lead_id, null);

  // Overlapping active call_bookings for same call_owner rejected with 23P01
  const b1 = await sb.from('call_bookings').insert({
    id: 'bk-1',
    call_owner: 'Maaz',
    slot_start: '2026-12-25T10:00:00Z',
    slot_end: '2026-12-25T10:30:00Z',
    status: 'booked'
  });
  assert.equal(b1.error, null);

  const bOverlap = await sb.from('call_bookings').insert({
    id: 'bk-2',
    call_owner: 'Maaz',
    slot_start: '2026-12-25T10:15:00Z',
    slot_end: '2026-12-25T10:45:00Z',
    status: 'booked'
  });
  assert.equal(bOverlap.error.code, '23P01');

  const bNonOverlap = await sb.from('call_bookings').insert({
    id: 'bk-3',
    call_owner: 'Maaz',
    slot_start: '2026-12-25T10:30:00Z',
    slot_end: '2026-12-25T11:00:00Z',
    status: 'booked'
  });
  assert.equal(bNonOverlap.error, null);
});

test('Phase 2 Webhook: GET verification, X-Hub-Signature-256 (missing/invalid/fallback), and fail-fast on event save error', async () => {
  const prev = {
    WHATSAPP_WEBHOOK_VERIFY_TOKEN: process.env.WHATSAPP_WEBHOOK_VERIFY_TOKEN,
    WHATSAPP_APP_SECRET: process.env.WHATSAPP_APP_SECRET,
    META_APP_SECRET: process.env.META_APP_SECRET
  };
  process.env.WHATSAPP_WEBHOOK_VERIFY_TOKEN = 'wa-verify-secret';
  process.env.WHATSAPP_APP_SECRET = 'wa-app-secret';
  process.env.META_APP_SECRET = 'meta-fallback-secret';

  try {
    const getOk = makeMockRes();
    await whatsappWebhookHandler(
      { method: 'GET', query: { 'hub.mode': 'subscribe', 'hub.verify_token': 'wa-verify-secret', 'hub.challenge': 'chal-123' } },
      getOk
    );
    assert.equal(getOk.statusCode, 200);
    assert.equal(getOk.body, 'chal-123');

    const getBad = makeMockRes();
    await whatsappWebhookHandler(
      { method: 'GET', query: { 'hub.mode': 'subscribe', 'hub.verify_token': 'wrong', 'hub.challenge': 'chal-123' } },
      getBad
    );
    assert.equal(getBad.statusCode, 403);

    const rawBody = Buffer.from(JSON.stringify({ object: 'whatsapp_business_account', entry: [] }), 'utf8');

    const missingSig = makeMockRes();
    await whatsappWebhookHandler({ method: 'POST', headers: {}, body: rawBody }, missingSig);
    assert.equal(missingSig.statusCode, 401);

    const badSig = makeMockRes();
    await whatsappWebhookHandler(
      { method: 'POST', headers: { 'x-hub-signature-256': 'sha256=deadbeef' }, body: rawBody },
      badSig
    );
    assert.equal(badSig.statusCode, 401);

    // Event save failure must throw / return error so Meta retries
    const failingSb = {
      rpc: () => ({
        single: async () => ({ data: null, error: { message: 'db down' } })
      }),
      from: () => ({
        insert: () => ({
          select: () => ({
            single: async () => ({ data: null, error: { message: 'db down' } })
          })
        })
      })
    };
    await assert.rejects(
      () => processWhatsAppWebhookPayload(failingSb, { object: 'whatsapp_business_account', entry: [] }),
      /Failed to persist\/claim whatsapp_events/
    );
  } finally {
    for (const [k, v] of Object.entries(prev)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
});

test('Phase 2 Webhook & Matching: repeated/simultaneous/out-of-order, echoes pause, no/one/multiple match, non-Indian & missing phone', async () => {
  const { db, sb } = await setupLocalTestDb();

  // Seed:
  // - 1 existing lead with non-Indian UK number (+44 7911 123456) assigned to Hari
  // - 2 duplicate leads with +919811112222
  await db.exec(`
    INSERT INTO public.leads (id, full_name, phone, assigned_salesperson, crm_stage) VALUES
      ('uk-lead-1', 'UK Existing Lead', '+44 7911 123456', 'Hari', 'Qualified'),
      ('dup-lead-a', 'Dup A', '+919811112222', 'Yameen', 'New Lead'),
      ('dup-lead-b', 'Dup B', '9811112222', 'Hari', 'Contacting');
  `);

  const wrapMsg = (msg, contact) => ({
    object: 'whatsapp_business_account',
    entry: [
      {
        id: '913333938299642',
        changes: [
          {
            field: 'messages',
            value: {
              messaging_product: 'whatsapp',
              metadata: { phone_number_id: '1049882438210789' },
              contacts: [contact],
              messages: [msg]
            }
          }
        ]
      }
    ]
  });

  // 1. No match (Indian number) -> creates new lead via ingest_leados_lead with source WhatsApp, ai-pm, Yameen
  const newPayload = wrapMsg(
    { from: '919800011122', id: 'wamid.new1', timestamp: '1766540000', type: 'text', text: { body: 'Interested' } },
    { wa_id: '919800011122', profile: { name: 'New Prospect' } }
  );
  // Send twice simultaneously + repeat
  await Promise.all([
    processWhatsAppWebhookPayload(sb, newPayload),
    processWhatsAppWebhookPayload(sb, newPayload)
  ]);
  const newConvs = await sb.from('whatsapp_conversations').select('*').eq('phone', '+919800011122');
  assert.equal(newConvs.data.length, 1);
  assert.ok(newConvs.data[0].lead_id);
  const createdLead = await sb.from('leads').select('*').eq('id', newConvs.data[0].lead_id).single();
  assert.equal(createdLead.data.source, 'WhatsApp');
  assert.equal(createdLead.data.program_id, 'ai-pm');
  assert.equal(createdLead.data.assigned_salesperson, 'Yameen');

  // 2. One match (non-Indian +447911123456) -> links uk-lead-1 without changing its stage/assignee/name
  const ukPayload = wrapMsg(
    {
      from: '447911123456',
      id: 'wamid.uk1',
      timestamp: '1766540010',
      type: 'interactive',
      interactive: { type: 'button_reply', button_reply: { id: 'b1', title: 'This month' } }
    },
    { wa_id: '447911123456', profile: { name: 'Changed Name' } }
  );
  await processWhatsAppWebhookPayload(sb, ukPayload);
  const ukConv = await sb.from('whatsapp_conversations').select('*').eq('phone', '+447911123456').single();
  assert.equal(ukConv.data.lead_id, 'uk-lead-1');
  const ukLeadAfter = await sb.from('leads').select('*').eq('id', 'uk-lead-1').single();
  assert.equal(ukLeadAfter.data.full_name, 'UK Existing Lead');
  assert.equal(ukLeadAfter.data.assigned_salesperson, 'Hari');
  assert.equal(ukLeadAfter.data.crm_stage, 'Qualified');

  // 3. Several matches -> links NO lead, pauses automation, flags needs_review, notifies admin
  const dupPayload = wrapMsg(
    { from: '919811112222', id: 'wamid.dup1', timestamp: '1766540020', type: 'text', text: { body: 'Hello' } },
    { wa_id: '919811112222', profile: { name: 'Dup User' } }
  );
  await processWhatsAppWebhookPayload(sb, dupPayload);
  const dupConv = await sb.from('whatsapp_conversations').select('*').eq('phone', '+919811112222').single();
  assert.equal(dupConv.data.lead_id, null);
  assert.equal(dupConv.data.automation_status, 'paused');
  assert.equal(dupConv.data.needs_review, true);

  // 4. Missing phone number (BSUID only) -> saves conversation and flags for review
  const bsuidPayload = wrapMsg(
    { from_user_id: 'US.13491208655302741918', id: 'wamid.bsuid1', timestamp: '1766540030', type: 'text', text: { body: 'Hi' } },
    { user_id: 'US.13491208655302741918', profile: { name: 'Username User' } }
  );
  await processWhatsAppWebhookPayload(sb, bsuidPayload);
  const bsuidConv = await sb.from('whatsapp_conversations').select('*').eq('meta_user_id', 'US.13491208655302741918').single();
  assert.equal(bsuidConv.data.lead_id, null);
  assert.equal(bsuidConv.data.needs_review, true);

  // 5. smb_message_echoes (phone app reply) -> saves outbound message with sender_kind='phone_app' and pauses automation
  const echoPayload = {
    object: 'whatsapp_business_account',
    entry: [
      {
        id: '913333938299642',
        changes: [
          {
            field: 'smb_message_echoes',
            value: {
              messaging_product: 'whatsapp',
              metadata: { phone_number_id: '1049882438210789' },
              contacts: [{ wa_id: '919800011122', profile: { name: 'New Prospect' } }],
              message_echoes: [
                { from: '917774978867', id: 'wamid.echo1', timestamp: '1766540050', type: 'text', text: { body: 'Reply from phone' } }
              ]
            }
          }
        ]
      }
    ]
  };
  await processWhatsAppWebhookPayload(sb, echoPayload);
  const convAfterEcho = await sb.from('whatsapp_conversations').select('*').eq('phone', '+919800011122').single();
  assert.equal(convAfterEcho.data.automation_status, 'paused');
  const echoMsg = await sb.from('whatsapp_messages').select('*').eq('wa_message_id', 'wamid.echo1').single();
  assert.equal(echoMsg.data.sender_kind, 'phone_app');
  assert.equal(echoMsg.data.direction, 'outbound');

  // 6. Out-of-order statuses: read -> delivered -> sent -> failed must NOT move backwards
  const makeStatusPayload = (status, ts) => ({
    object: 'whatsapp_business_account',
    entry: [
      {
        id: '913333938299642',
        changes: [
          {
            field: 'statuses',
            value: {
              messaging_product: 'whatsapp',
              metadata: { phone_number_id: '1049882438210789' },
              statuses: [{ id: 'wamid.echo1', status, timestamp: String(ts) }]
            }
          }
        ]
      }
    ]
  });
  await processWhatsAppWebhookPayload(sb, makeStatusPayload('read', 1766540090));
  await processWhatsAppWebhookPayload(sb, makeStatusPayload('delivered', 1766540080));
  await processWhatsAppWebhookPayload(sb, makeStatusPayload('sent', 1766540070));
  await processWhatsAppWebhookPayload(sb, makeStatusPayload('failed', 1766540060));
  const msgAfterStatuses = await sb.from('whatsapp_messages').select('delivery_status').eq('wa_message_id', 'wamid.echo1').single();
  assert.equal(msgAfterStatuses.data.delivery_status, 'read');
});

test('Phase 2 Access: anon, outsider, sales (own + unassigned only, no null-lead, no settings/events/direct writes), and admin', async () => {
  const { db, ADMIN_UID, YAMEEN_UID, OUTSIDER_UID } = await setupLocalTestDb();

  await db.exec(`
    INSERT INTO public.leads (id, full_name, phone, assigned_salesperson) VALUES
      ('l-yameen', 'Y Lead', '+919810000001', 'Yameen'),
      ('l-unassigned', 'U Lead', '+919810000002', NULL),
      ('l-hari', 'H Lead', '+919810000003', 'Hari');

    INSERT INTO public.whatsapp_conversations (id, phone, lead_id) VALUES
      ('c-yameen', '+919810000001', 'l-yameen'),
      ('c-unassigned', '+919810000002', 'l-unassigned'),
      ('c-hari', '+919810000003', 'l-hari'),
      ('c-nolead', '+919810000004', NULL);

    INSERT INTO public.whatsapp_messages (id, conversation_id, lead_id, wa_message_id, direction, sender_kind, text_body) VALUES
      ('m-y', 'c-yameen', 'l-yameen', 'wamid.my', 'inbound', 'lead', 'hi'),
      ('m-h', 'c-hari', 'l-hari', 'wamid.mh', 'inbound', 'lead', 'hi'),
      ('m-n', 'c-nolead', NULL, 'wamid.mn', 'inbound', 'lead', 'hi');

    INSERT INTO public.whatsapp_exclusions (id, phone, reason) VALUES ('ex-1', '+919899999999', 'test');
    INSERT INTO public.whatsapp_events (id, event_key, event_type, payload) VALUES ('ev-1', 'k1', 'messages', '{}'::jsonb);
  `);

  async function runAs(role, uid) {
    await db.exec('BEGIN;');
    await db.exec(`SET LOCAL ROLE ${role};`);
    await db.exec(`SELECT set_config('request.jwt.claim.sub', '${uid || ''}', true);`);
    const out = {};
    for (const t of ['whatsapp_conversations', 'whatsapp_messages', 'whatsapp_settings', 'whatsapp_exclusions', 'whatsapp_events']) {
      try {
        const r = await db.query(`SELECT COUNT(*)::int AS cnt FROM public.${t}`);
        out[t] = r.rows[0].cnt;
      } catch (e) {
        out[t] = `DENIED:${e.message.split('\n')[0]}`;
      }
    }
    try {
      await db.query(`INSERT INTO public.whatsapp_messages (id, conversation_id, direction, sender_kind) VALUES ('m-bad', 'c-yameen', 'outbound', 'staff')`);
      out.writeMsg = 'ALLOWED';
    } catch {
      out.writeMsg = 'DENIED';
    }
    await db.exec('ROLLBACK;');
    return out;
  }

  const anon = await runAs('anon', null);
  const outsider = await runAs('authenticated', OUTSIDER_UID);
  const sales = await runAs('authenticated', YAMEEN_UID);
  const admin = await runAs('authenticated', ADMIN_UID);

  assert.ok(String(anon.whatsapp_conversations).startsWith('DENIED:'));
  assert.equal(outsider.whatsapp_conversations, 0);
  assert.equal(outsider.whatsapp_messages, 0);
  assert.equal(outsider.whatsapp_settings, 0);

  // Sales (Yameen) sees ONLY c-yameen & c-unassigned (2 convs), NOT c-hari or c-nolead; no settings/exclusions/events; cannot write messages
  assert.equal(sales.whatsapp_conversations, 2);
  assert.equal(sales.whatsapp_messages, 1);
  assert.equal(sales.whatsapp_settings, 0);
  assert.equal(sales.whatsapp_exclusions, 0);
  assert.equal(sales.whatsapp_events, 0);
  assert.equal(sales.writeMsg, 'DENIED');

  // Admin sees everything
  assert.equal(admin.whatsapp_conversations, 4);
  assert.equal(admin.whatsapp_messages, 3);
  assert.equal(admin.whatsapp_settings, 1);
  assert.equal(admin.whatsapp_exclusions, 1);
  assert.equal(admin.whatsapp_events, 1);
});

test('Phase 2 Sender: enforces automation switch, test_mode, exclusions, opt-out, 24h window, retries & uncertain handling', async () => {
  const { db, sb } = await setupLocalTestDb();
  const nowMs = Date.UTC(2026, 11, 24, 12, 0, 0);
  const recentIso = new Date(nowMs - 2 * 3600_000).toISOString();
  const staleIso = new Date(nowMs - 25 * 3600_000).toISOString();

  await db.exec(`
    INSERT INTO public.whatsapp_conversations (id, phone, last_incoming_at, opted_out) VALUES
      ('c-test-ok', '+919900000001', '${recentIso}', false),
      ('c-unlisted', '+919900000002', '${recentIso}', false),
      ('c-excluded', '+919900000003', '${recentIso}', false),
      ('c-optedout', '+919900000004', '${recentIso}', true),
      ('c-stale24h', '+919900000005', '${staleIso}', false);

    UPDATE public.whatsapp_settings
    SET test_numbers = ARRAY['+919900000001', '+919900000003', '+919900000004', '+919900000005'],
        automation_enabled = false,
        test_mode = true
    WHERE id = 'default';

    INSERT INTO public.whatsapp_exclusions (id, phone, reason) VALUES ('ex-1', '+919900000003', 'DNC');
  `);

  let fetchCalls = 0;
  const okFetch = async () => {
    fetchCalls++;
    return new Response(JSON.stringify({ messages: [{ id: `wamid.sent.${fetchCalls}` }] }), { status: 200 });
  };

  // 1. automation_enabled = false blocks automatic sends
  const rAutoOff = await sendWhatsAppMessage(
    sb,
    { conversationId: 'c-test-ok', textBody: 'Auto hi', isAutomation: true, nowMs },
    { fetchImpl: okFetch, accessToken: 'tok', retryDelayMs: 0 }
  );
  assert.equal(rAutoOff.blocked, true);
  assert.equal(rAutoOff.reason, 'automation_disabled');
  assert.equal(fetchCalls, 0);

  // 2. test_mode = true blocks unlisted number even for staff
  const rTestBlocked = await sendWhatsAppMessage(
    sb,
    { conversationId: 'c-unlisted', textBody: 'Staff hi', isAutomation: false, nowMs },
    { fetchImpl: okFetch, accessToken: 'tok', retryDelayMs: 0 }
  );
  assert.equal(rTestBlocked.blocked, true);
  assert.equal(rTestBlocked.reason, 'test_mode_blocked');

  // 3. Excluded number blocked
  const rExcl = await sendWhatsAppMessage(
    sb,
    { conversationId: 'c-excluded', textBody: 'Staff hi', nowMs },
    { fetchImpl: okFetch, accessToken: 'tok', retryDelayMs: 0 }
  );
  assert.equal(rExcl.blocked, true);
  assert.equal(rExcl.reason, 'excluded');

  // 4. Opted-out number blocked
  const rOpt = await sendWhatsAppMessage(
    sb,
    { conversationId: 'c-optedout', textBody: 'Staff hi', nowMs },
    { fetchImpl: okFetch, accessToken: 'tok', retryDelayMs: 0 }
  );
  assert.equal(rOpt.blocked, true);
  assert.equal(rOpt.reason, 'opted_out');

  // 5. Outside 24h window blocks free text, allows template
  const rStaleText = await sendWhatsAppMessage(
    sb,
    { conversationId: 'c-stale24h', messageType: 'text', textBody: 'Hi', nowMs },
    { fetchImpl: okFetch, accessToken: 'tok', retryDelayMs: 0 }
  );
  assert.equal(rStaleText.blocked, true);
  assert.equal(rStaleText.reason, 'outside_24h_window');

  const rStaleTemplate = await sendWhatsAppMessage(
    sb,
    { conversationId: 'c-stale24h', messageType: 'template', templateName: 'aipm_start', nowMs },
    { fetchImpl: okFetch, accessToken: 'tok', retryDelayMs: 0 }
  );
  assert.equal(rStaleTemplate.sent, true);
  assert.equal(fetchCalls, 1);

  // 6. Retryable 429 retries and succeeds
  let retryCount = 0;
  const retryFetch = async () => {
    retryCount++;
    if (retryCount === 1) {
      return new Response(JSON.stringify({ error: { code: 130429, message: 'Rate limit' } }), { status: 429 });
    }
    return new Response(JSON.stringify({ messages: [{ id: 'wamid.retry.ok' }] }), { status: 200 });
  };
  const rRetry = await sendWhatsAppMessage(
    sb,
    { conversationId: 'c-test-ok', textBody: 'Retry test', nowMs },
    { fetchImpl: retryFetch, accessToken: 'tok', retryDelayMs: 0 }
  );
  assert.equal(rRetry.sent, true);
  assert.equal(retryCount, 2);

  // 7. Unclear network exception must NOT resend and flags uncertain + needs_review
  let netAttempts = 0;
  const netThrowFetch = async () => {
    netAttempts++;
    throw new Error('ETIMEDOUT');
  };
  const rUncertain = await sendWhatsAppMessage(
    sb,
    { conversationId: 'c-test-ok', textBody: 'Uncertain test', nowMs },
    { fetchImpl: netThrowFetch, accessToken: 'tok', retryDelayMs: 0 }
  );
  assert.equal(rUncertain.uncertain, true);
  assert.equal(netAttempts, 1);
  const convFlagged = await sb.from('whatsapp_conversations').select('needs_review').eq('id', 'c-test-ok').single();
  assert.equal(convFlagged.data.needs_review, true);
  assert.equal(normalizeWhatsAppPhone('09876543210'), '+919876543210');
});


test('Fix 1: delivery statuses inside field="messages" value.statuses are processed using Meta payload shape', async () => {
  const { db, sb } = await setupLocalTestDb();
  await db.exec(`
    INSERT INTO public.leads (id, full_name, phone, assigned_salesperson) VALUES ('l-st-1', 'Status User', '+919811110001', 'Yameen');
    INSERT INTO public.whatsapp_conversations (id, phone, lead_id) VALUES ('c-st-1', '+919811110001', 'l-st-1');
    INSERT INTO public.whatsapp_messages (id, conversation_id, wa_message_id, direction, message_type, text_body, delivery_status, sender_kind, meta_timestamp)
    VALUES ('m-st-1', 'c-st-1', 'wamid.meta.status.1', 'outbound', 'text', 'Hello', 'sent', 'staff', '2026-12-25T10:00:00Z');
  `);

  const metaStatusPayload = {
    object: 'whatsapp_business_account',
    entry: [{
      id: 'WABA_1',
      changes: [{
        field: 'messages',
        value: {
          messaging_product: 'whatsapp',
          metadata: { display_phone_number: '917774978867', phone_number_id: '1049882438210789' },
          statuses: [{
            id: 'wamid.meta.status.1',
            status: 'delivered',
            timestamp: '1766656860',
            recipient_id: '919811110001'
          }]
        }
      }]
    }]
  };

  const res = await processWhatsAppWebhookPayload(sb, metaStatusPayload, { expectedPhoneNumberId: '1049882438210789' });
  assert.equal(res.status, 'PROCESSED');
  assert.equal(res.results.length, 1);
  const msg = await sb.from('whatsapp_messages').select('delivery_status').eq('wa_message_id', 'wamid.meta.status.1').single();
  assert.equal(msg.data.delivery_status, 'delivered');
});

test('Fix 2: failed events (before message save & after message save before conv update) retry cleanly with 1 msg/lead/conv and exact unread_count', async () => {
  const { db, sb } = await setupLocalTestDb();

  // Case A: event failed before message save (seeded as failed in whatsapp_events)
  const payloadA = {
    object: 'whatsapp_business_account',
    entry: [{
      id: 'WABA_1',
      changes: [{
        field: 'messages',
        value: {
          metadata: { phone_number_id: '1049882438210789' },
          contacts: [{ wa_id: '919811110002', profile: { name: 'Retry A' } }],
          messages: [{ id: 'wamid.retry.a1', from: '919811110002', timestamp: '1766657000', type: 'text', text: { body: 'First try failed' } }]
        }
      }]
    }]
  };
  await sb.from('whatsapp_events').insert({
    id: 'evt-fail-a',
    event_key: crypto.createHash('sha256').update(JSON.stringify(payloadA)).digest('hex'),
    phone_number_id: '1049882438210789',
    event_type: 'messages',
    payload: payloadA,
    processing_status: 'failed',
    last_error: 'Simulated DB timeout before message insert'
  });

  // Case B: partial failure — message saved with applied_to_conversation=false, conversation unread_count still 0, event failed
  await db.exec(`
    INSERT INTO public.leads (id, full_name, phone, assigned_salesperson) VALUES ('l-retry-b', 'Retry B', '+919811110003', 'Yameen');
    INSERT INTO public.whatsapp_conversations (id, phone, lead_id, unread_count) VALUES ('c-retry-b', '+919811110003', 'l-retry-b', 0);
    INSERT INTO public.whatsapp_messages (id, conversation_id, wa_message_id, direction, message_type, text_body, sender_kind, meta_timestamp, applied_to_conversation)
    VALUES ('m-retry-b1', 'c-retry-b', 'wamid.retry.b1', 'inbound', 'text', 'Partial fail', 'lead', '2026-12-25T10:10:00Z', false);
  `);
  const payloadB = {
    object: 'whatsapp_business_account',
    entry: [{
      id: 'WABA_1',
      changes: [{
        field: 'messages',
        value: {
          metadata: { phone_number_id: '1049882438210789' },
          contacts: [{ wa_id: '919811110003', profile: { name: 'Retry B' } }],
          messages: [{ id: 'wamid.retry.b1', from: '919811110003', timestamp: '1766657400', type: 'text', text: { body: 'Partial fail' } }]
        }
      }]
    }]
  };
  await sb.from('whatsapp_events').insert({
    id: 'evt-fail-b',
    event_key: crypto.createHash('sha256').update(JSON.stringify(payloadB)).digest('hex'),
    phone_number_id: '1049882438210789',
    event_type: 'messages',
    payload: payloadB,
    processing_status: 'failed',
    last_error: 'Simulated failure before conversation update'
  });

  // Meta redelivery of payloadA + retryFailedWhatsAppEvents for remaining failed events
  await processWhatsAppWebhookPayload(sb, payloadA, { expectedPhoneNumberId: '1049882438210789' });
  const retryRes = await retryFailedWhatsAppEvents(sb, { expectedPhoneNumberId: '1049882438210789' });
  assert.equal(retryRes.processed >= 1, true);

  // Also test concurrent claim on the same failed event: only 1 worker can claim
  await sb.from('whatsapp_events').insert({
    id: 'evt-conc-claim',
    event_key: 'msg:wamid.conc.claim',
    phone_number_id: '1049882438210789',
    event_type: 'message',
    payload: payloadB,
    processing_status: 'failed'
  });
  const [c1, c2] = await Promise.all([
    sb.rpc('claim_whatsapp_event', {
      p_id: 'evt-c1', p_event_key: 'msg:wamid.conc.claim', p_phone_number_id: '1049882438210789',
      p_event_type: 'message', p_payload: payloadB, p_stale_after_seconds: 300
    }).single(),
    sb.rpc('claim_whatsapp_event', {
      p_id: 'evt-c2', p_event_key: 'msg:wamid.conc.claim', p_phone_number_id: '1049882438210789',
      p_event_type: 'message', p_payload: payloadB, p_stale_after_seconds: 300
    }).single()
  ]);
  const claimedCount = [c1.data?.claimed, c2.data?.claimed].filter(Boolean).length;
  assert.equal(claimedCount, 1);

  const convA = await sb.from('whatsapp_conversations').select('*').eq('phone', '+919811110002');
  assert.equal(convA.data.length, 1);
  assert.equal(convA.data[0].unread_count, 1);
  const msgsA = await sb.from('whatsapp_messages').select('*').eq('wa_message_id', 'wamid.retry.a1');
  assert.equal(msgsA.data.length, 1);

  const convB = await sb.from('whatsapp_conversations').select('*').eq('id', 'c-retry-b').single();
  assert.equal(convB.data.unread_count, 1);
  const msgsB = await sb.from('whatsapp_messages').select('*').eq('wa_message_id', 'wamid.retry.b1');
  assert.equal(msgsB.data.length, 1);

  // Redelivering already-processed payloadA must skip without incrementing unread_count
  await processWhatsAppWebhookPayload(sb, payloadA, { expectedPhoneNumberId: '1049882438210789' });
  const convA2 = await sb.from('whatsapp_conversations').select('*').eq('phone', '+919811110002').single();
  assert.equal(convA2.data.unread_count, 1);
});

test('Fix 3: lead matching works past 1000+ leads sharing last 4 digits, matches 10/0/91 Indian variants, and blocks cross-country false matches', async () => {
  const { db, sb } = await setupLocalTestDb();

  // Insert 1050 decoy leads all ending in 7777
  await db.exec(`
    INSERT INTO public.leads (id, full_name, phone, assigned_salesperson)
    SELECT 'decoy-' || g, 'Decoy ' || g, '+919800' || lpad(g::text, 2, '0') || '7777', 'Yameen'
    FROM generate_series(1, 1050) AS g;
  `);

  // Target 1: placed AFTER 1050 decoys, stored as 10-digit Indian number, plus a +1 US number with same last 10 digits
  await db.exec(`
    INSERT INTO public.leads (id, full_name, phone, assigned_salesperson) VALUES
      ('target-in-1', 'Indian Target', '9812347777', 'Yameen'),
      ('target-us-1', 'US Same 10 Digits', '+19812347777', 'Yameen'),
      ('dup-1', 'Dup One', '09899997777', 'Yameen'),
      ('dup-2', 'Dup Two', '+919899997777', 'Yameen');
  `);

  // Incoming +919812347777 must match ONLY target-in-1 (not target-us-1, and not limited to 50)
  const payloadMatch = {
    object: 'whatsapp_business_account',
    entry: [{
      id: 'WABA_1',
      changes: [{
        field: 'messages',
        value: {
          metadata: { phone_number_id: '1049882438210789' },
          contacts: [{ wa_id: '919812347777', profile: { name: 'Indian Target' } }],
          messages: [{ id: 'wamid.match.1050', from: '919812347777', timestamp: '1766658000', type: 'text', text: { body: 'Hi' } }]
        }
      }]
    }]
  };
  await processWhatsAppWebhookPayload(sb, payloadMatch, { expectedPhoneNumberId: '1049882438210789' });
  const convMatch = await sb.from('whatsapp_conversations').select('*').eq('phone', '+919812347777').single();
  assert.equal(convMatch.data.lead_id, 'target-in-1');
  assert.equal(convMatch.data.needs_review, false);

  // Incoming +919899997777 matches 2 duplicates past 1050 rows -> links nothing, pauses automation, flags needs_review
  const payloadDup = {
    object: 'whatsapp_business_account',
    entry: [{
      id: 'WABA_1',
      changes: [{
        field: 'messages',
        value: {
          metadata: { phone_number_id: '1049882438210789' },
          contacts: [{ wa_id: '919899997777', profile: { name: 'Dup' } }],
          messages: [{ id: 'wamid.dup.1050', from: '919899997777', timestamp: '1766658100', type: 'text', text: { body: 'Hi dup' } }]
        }
      }]
    }]
  };
  await processWhatsAppWebhookPayload(sb, payloadDup, { expectedPhoneNumberId: '1049882438210789' });
  const convDup = await sb.from('whatsapp_conversations').select('*').eq('phone', '+919899997777').single();
  assert.equal(convDup.data.lead_id, null);
  assert.equal(convDup.data.automation_status, 'paused');
  assert.equal(convDup.data.needs_review, true);
});

test('Fix 4: simultaneous first messages from one new person create 1 lead, 1 conversation, 2 messages, unread_count=2, monotonic timestamps', async () => {
  const { sb } = await setupLocalTestDb();
  const makeMsg = (id, ts, body) => ({
    object: 'whatsapp_business_account',
    entry: [{
      id: 'WABA_1',
      changes: [{
        field: 'messages',
        value: {
          metadata: { phone_number_id: '1049882438210789' },
          contacts: [{ wa_id: '919822220001', profile: { name: 'Concurrent New' } }],
          messages: [{ id, from: '919822220001', timestamp: String(ts), type: 'text', text: { body } }]
        }
      }]
    }]
  });

  // Send newer timestamp first & older timestamp simultaneously
  await Promise.all([
    processWhatsAppWebhookPayload(sb, makeMsg('wamid.sim.1', 1766660200, 'Msg 2 (newer)'), { expectedPhoneNumberId: '1049882438210789' }),
    processWhatsAppWebhookPayload(sb, makeMsg('wamid.sim.2', 1766660100, 'Msg 1 (older)'), { expectedPhoneNumberId: '1049882438210789' })
  ]);

  const leads = await sb.from('leads').select('*').eq('phone', '+919822220001');
  assert.equal(leads.data.length, 1);
  const convs = await sb.from('whatsapp_conversations').select('*').eq('phone', '+919822220001');
  assert.equal(convs.data.length, 1);
  assert.equal(convs.data[0].unread_count, 2);
  // Monotonic timestamp stays at the newer 1766660200
  assert.equal(new Date(convs.data[0].last_incoming_at).getTime(), 1766660200 * 1000);
  const msgs = await sb.from('whatsapp_messages').select('*').eq('conversation_id', convs.data[0].id);
  assert.equal(msgs.data.length, 2);
});

test('Fix 5: BSUID-only chat later gets phone (matches lead or flags conflict), and event with neither phone nor BSUID is saved & flagged with 200', async () => {
  const { db, sb } = await setupLocalTestDb();
  await db.exec(`
    INSERT INTO public.leads (id, full_name, phone, assigned_salesperson) VALUES
      ('l-bsuid-1', 'BSUID Lead', '+919833330001', 'Yameen'),
      ('l-bsuid-conflict', 'Conflict Lead', '+919833330002', 'Yameen');
    INSERT INTO public.whatsapp_conversations (id, phone, lead_id)
    VALUES ('c-existing-phone', '+919833330002', 'l-bsuid-conflict');
  `);

  // A. BSUID-only first message
  await processWhatsAppWebhookPayload(sb, {
    object: 'whatsapp_business_account',
    entry: [{
      id: 'WABA_1',
      changes: [{
        field: 'messages',
        value: {
          metadata: { phone_number_id: '1049882438210789' },
          contacts: [{ user_id: 'BSUID_LATER_PHONE', profile: { name: 'BSUID User' } }],
          messages: [{ id: 'wamid.bsuid.first', from_user_id: 'BSUID_LATER_PHONE', timestamp: '1766661000', type: 'text', text: { body: 'Hi without phone' } }]
        }
      }]
    }]
  }, { expectedPhoneNumberId: '1049882438210789' });

  const bsuidConv1 = await sb.from('whatsapp_conversations').select('*').eq('meta_user_id', 'BSUID_LATER_PHONE').single();
  assert.equal(bsuidConv1.data.phone, null);
  assert.equal(bsuidConv1.data.needs_review, true);

  // Later message with same meta_user_id AND phone +919833330001 -> saves phone, links lead, clears missing-phone review flag
  await processWhatsAppWebhookPayload(sb, {
    object: 'whatsapp_business_account',
    entry: [{
      id: 'WABA_1',
      changes: [{
        field: 'messages',
        value: {
          metadata: { phone_number_id: '1049882438210789' },
          contacts: [{ wa_id: '919833330001', user_id: 'BSUID_LATER_PHONE', profile: { name: 'BSUID User' } }],
          messages: [{ id: 'wamid.bsuid.second', from: '919833330001', from_user_id: 'BSUID_LATER_PHONE', timestamp: '1766661100', type: 'text', text: { body: 'Now with phone' } }]
        }
      }]
    }]
  }, { expectedPhoneNumberId: '1049882438210789' });

  const bsuidConv2 = await sb.from('whatsapp_conversations').select('*').eq('id', bsuidConv1.data.id).single();
  assert.equal(bsuidConv2.data.phone, '+919833330001');
  assert.equal(bsuidConv2.data.lead_id, 'l-bsuid-1');
  assert.equal(bsuidConv2.data.needs_review, false);

  // B. BSUID-only chat arrives with phone that ALREADY has another conversation -> do not merge, flag both
  await db.exec(`
    INSERT INTO public.whatsapp_conversations (id, meta_user_id, needs_review) VALUES ('c-bsuid-only-2', 'BSUID_CONFLICT', true);
  `);
  await processWhatsAppWebhookPayload(sb, {
    object: 'whatsapp_business_account',
    entry: [{
      id: 'WABA_1',
      changes: [{
        field: 'messages',
        value: {
          metadata: { phone_number_id: '1049882438210789' },
          contacts: [{ wa_id: '919833330002', user_id: 'BSUID_CONFLICT' }],
          messages: [{ id: 'wamid.bsuid.conflict', from: '919833330002', from_user_id: 'BSUID_CONFLICT', timestamp: '1766661200', type: 'text', text: { body: 'Conflict' } }]
        }
      }]
    }]
  }, { expectedPhoneNumberId: '1049882438210789' });

  const cPhone = await sb.from('whatsapp_conversations').select('needs_review').eq('id', 'c-existing-phone').single();
  const cBsuid = await sb.from('whatsapp_conversations').select('needs_review, phone').eq('id', 'c-bsuid-only-2').single();
  assert.equal(cPhone.data.needs_review, true);
  assert.equal(cBsuid.data.needs_review, true);
  assert.equal(cBsuid.data.phone, null);

  // C. Event with neither phone nor BSUID -> raw event saved, flagged for admin, completes without throwing (HTTP 200)
  const noIdPayload = {
    object: 'whatsapp_business_account',
    entry: [{
      id: 'WABA_1',
      changes: [{
        field: 'messages',
        value: {
          metadata: { phone_number_id: '1049882438210789' },
          messages: [{ id: 'wamid.no.id.1', timestamp: '1766661300', type: 'text', text: { body: 'Who am I' } }]
        }
      }]
    }]
  };
  const noIdRes = await processWhatsAppWebhookPayload(sb, noIdPayload, { expectedPhoneNumberId: '1049882438210789' });
  assert.equal(noIdRes.status, 'PROCESSED');
  assert.equal(noIdRes.results[0].results[0].missingIdentity, true);
  const rawSaved = await sb.from('whatsapp_events').select('*').eq('id', noIdRes.eventId).single();
  assert.equal(rawSaved.data.processing_status, 'processed');
  const notifs = await sb.from('notifications').select('*');
  assert.equal(notifs.data.some((n) => String(n.content).includes('neither phone number nor Meta user ID')), true);
});

test('Fix 6, 7, 8, 9, 10 & extras: automation status blocks, 5xx uncertain, normalized exclusions, BSUID recipient, early statuses, redaction, clientSendId, echo edits', async () => {
  const { db, sb } = await setupLocalTestDb();
  const nowMs = Date.now();
  const recentIso = new Date(nowMs - 60 * 60 * 1000).toISOString();

  await db.exec(`
    INSERT INTO public.whatsapp_conversations (id, phone, meta_user_id, automation_status, needs_review, last_incoming_at) VALUES
      ('c-paused', '+919844440001', NULL, 'paused', false, '${recentIso}'),
      ('c-stopped', '+919844440002', NULL, 'stopped', false, '${recentIso}'),
      ('c-completed', '+919844440003', NULL, 'completed', false, '${recentIso}'),
      ('c-review', '+919844440004', NULL, 'active', true, '${recentIso}'),
      ('c-bsuid-send', NULL, 'BSUID_RECIPIENT_9', 'active', false, '${recentIso}'),
      ('c-excl-norm', '+919800011122', NULL, 'active', false, '${recentIso}'),
      ('c-ok-send', '+919844440005', NULL, 'active', false, '${recentIso}');

    UPDATE public.whatsapp_settings
    SET automation_enabled = true,
        test_mode = true,
        test_numbers = ARRAY['+919844440001','+919844440002','+919844440003','+919844440004','+919844440005','+919800011122','BSUID_RECIPIENT_9']
    WHERE id = 'default';

    -- Fix 8: Exclusion stored as 0-prefixed Indian number
    INSERT INTO public.whatsapp_exclusions (id, phone, reason) VALUES ('ex-norm-1', '09800011122', 'DNC');
  `);

  const sentBodies = [];
  const okFetch = async (_url, opts) => {
    sentBodies.push(JSON.parse(opts.body));
    return new Response(JSON.stringify({ messages: [{ id: `wamid.out.${sentBodies.length}` }] }), { status: 200 });
  };

  // Fix 6: Automatic sends blocked for paused, stopped, completed, active+needs_review
  for (const [cid, expectedReason] of [
    ['c-paused', 'conversation_paused'],
    ['c-stopped', 'conversation_stopped'],
    ['c-completed', 'conversation_completed'],
    ['c-review', 'conversation_needs_review']
  ]) {
    const rAuto = await sendWhatsAppMessage(sb, { conversationId: cid, textBody: 'Auto', isAutomation: true, nowMs }, { fetchImpl: okFetch, accessToken: 'tok_secret_xyz', retryDelayMs: 0 });
    assert.equal(rAuto.blocked, true);
    assert.equal(rAuto.reason, expectedReason);
    // Staff reply is still allowed
    const rStaff = await sendWhatsAppMessage(sb, { conversationId: cid, textBody: 'Staff', isAutomation: false, nowMs }, { fetchImpl: okFetch, accessToken: 'tok_secret_xyz', retryDelayMs: 0 });
    assert.equal(rStaff.sent, true);
  }

  // Fix 8: Normalized exclusion blocks +919800011122 when exclusion is 09800011122
  const rExclNorm = await sendWhatsAppMessage(sb, { conversationId: 'c-excl-norm', textBody: 'Hi', nowMs }, { fetchImpl: okFetch, accessToken: 'tok_secret_xyz', retryDelayMs: 0 });
  assert.equal(rExclNorm.blocked, true);
  assert.equal(rExclNorm.reason, 'excluded');

  // Fix 9: BSUID-only send uses `recipient`, NOT `to`
  const rBsuid = await sendWhatsAppMessage(sb, { conversationId: 'c-bsuid-send', textBody: 'BSUID Hi', nowMs }, { fetchImpl: okFetch, accessToken: 'tok_secret_xyz', retryDelayMs: 0 });
  assert.equal(rBsuid.sent, true);
  const lastBody = sentBodies[sentBodies.length - 1];
  assert.equal(lastBody.recipient, 'BSUID_RECIPIENT_9');
  assert.equal('to' in lastBody, false);

  // Fix 7 + Token redaction: 5xx is NOT retried, flags uncertain + needs_review, and redacts WHATSAPP_ACCESS_TOKEN
  let calls500 = 0;
  const fetch500 = async () => {
    calls500++;
    return new Response(JSON.stringify({ error: { message: 'Server error with token tok_secret_xyz' } }), { status: 500 });
  };
  const r500 = await sendWhatsAppMessage(sb, { conversationId: 'c-ok-send', textBody: '500 test', nowMs }, { fetchImpl: fetch500, accessToken: 'tok_secret_xyz', retryDelayMs: 0 });
  assert.equal(r500.uncertain, true);
  assert.equal(calls500, 1);
  assert.equal(r500.error.includes('tok_secret_xyz'), false);
  const msg500 = await sb.from('whatsapp_messages').select('error_message').eq('id', r500.messageId).single();
  assert.equal(msg500.data.error_message.includes('tok_secret_xyz'), false);
  assert.equal(msg500.data.error_message.includes('[REDACTED_WHATSAPP_TOKEN]'), true);

  // Fix 10: Early delivery status arriving before outgoing wa_message_id is saved
  await processWhatsAppWebhookPayload(sb, {
    object: 'whatsapp_business_account',
    entry: [{
      id: 'WABA_1',
      changes: [{
        field: 'messages',
        value: {
          metadata: { phone_number_id: '1049882438210789' },
          statuses: [{ id: 'wamid.early.1', status: 'read', timestamp: '1766662000' }]
        }
      }]
    }]
  }, { expectedPhoneNumberId: '1049882438210789' });

  const earlyFetch = async () => new Response(JSON.stringify({ messages: [{ id: 'wamid.early.1' }] }), { status: 200 });
  const rEarly = await sendWhatsAppMessage(sb, { conversationId: 'c-ok-send', textBody: 'Early status test', nowMs }, { fetchImpl: earlyFetch, accessToken: 'tok_secret_xyz', retryDelayMs: 0 });
  assert.equal(rEarly.sent, true);
  const mEarly = await sb.from('whatsapp_messages').select('delivery_status').eq('id', rEarly.messageId).single();
  assert.equal(mEarly.data.delivery_status, 'read');

  // Extra: Two simultaneous sends with same clientSendId send once and return same result
  let idemFetchCount = 0;
  const idemFetch = async () => {
    idemFetchCount++;
    return new Response(JSON.stringify({ messages: [{ id: 'wamid.idem.1' }] }), { status: 200 });
  };
  const [s1, s2] = await Promise.all([
    sendWhatsAppMessage(sb, { conversationId: 'c-ok-send', textBody: 'Idem', clientSendId: 'client-idem-99', nowMs }, { fetchImpl: idemFetch, accessToken: 'tok_secret_xyz', retryDelayMs: 0 }),
    sendWhatsAppMessage(sb, { conversationId: 'c-ok-send', textBody: 'Idem', clientSendId: 'client-idem-99', nowMs }, { fetchImpl: idemFetch, accessToken: 'tok_secret_xyz', retryDelayMs: 0 })
  ]);
  assert.equal(idemFetchCount, 1);
  assert.equal(s1.messageId, s2.messageId);

  // Extra: Phone-app edit/revoke skipped, and phone-app echo to non-lead saves conversation without creating lead
  await processWhatsAppWebhookPayload(sb, {
    object: 'whatsapp_business_account',
    entry: [{
      id: 'WABA_1',
      changes: [{
        field: 'smb_message_echoes',
        value: {
          metadata: { phone_number_id: '1049882438210789' },
          message_echoes: [
            { id: 'wamid.echo.edit', to: '919855550001', timestamp: '1766663000', type: 'edit', edit: { body: 'Edited' } },
            { id: 'wamid.echo.real', to: '919855550001', timestamp: '1766663100', type: 'text', text: { body: 'Personal chat from phone' } }
          ]
        }
      }]
    }]
  }, { expectedPhoneNumberId: '1049882438210789' });

  const nonLeadEcho = await sb.from('leads').select('*').eq('phone', '+919855550001');
  assert.equal(nonLeadEcho.data.length, 0);
  const convEcho = await sb.from('whatsapp_conversations').select('*').eq('phone', '+919855550001').single();
  assert.equal(convEcho.data.lead_id, null);
  assert.equal(convEcho.data.automation_status, 'paused');
  const msgsEcho = await sb.from('whatsapp_messages').select('*').eq('conversation_id', convEcho.data.id);
  assert.equal(msgsEcho.data.length, 1);
  assert.equal(msgsEcho.data[0].wa_message_id, 'wamid.echo.real');
});

test('Fix 11: sales users can only set unread_count=0 on visible chats; protected fields, outsider/anon, and prevent_overlapping_call_bookings() locked', async () => {
  const { db, ADMIN_UID, YAMEEN_UID, HARI_UID, OUTSIDER_UID } = await setupLocalTestDb();
  await db.exec(`
    INSERT INTO public.leads (id, full_name, phone, assigned_salesperson) VALUES
      ('l-rbac-y', 'Yameen Lead', '+919866660001', 'Yameen'),
      ('l-rbac-h', 'Hari Lead', '+919866660002', 'Hari');
    INSERT INTO public.whatsapp_conversations (id, phone, lead_id, unread_count, automation_status, assignee) VALUES
      ('c-rbac-y', '+919866660001', 'l-rbac-y', 3, 'active', 'Yameen'),
      ('c-rbac-h', '+919866660002', 'l-rbac-h', 2, 'active', 'Hari');
  `);

  // Signed-out (anon): permission denied (0 access)
  await db.exec(`BEGIN; SET LOCAL ROLE anon; SELECT set_config('request.jwt.claim.sub', '', true);`);
  await assert.rejects(
    db.query(`SELECT * FROM public.whatsapp_conversations`),
    /permission denied/
  );
  await db.exec(`ROLLBACK;`);

  // Non-roster (outsider): 0 rows
  await db.exec(`BEGIN; SET LOCAL ROLE authenticated; SELECT set_config('request.jwt.claim.sub', '${OUTSIDER_UID}', true);`);
  assert.equal((await db.query(`SELECT * FROM public.whatsapp_conversations`)).rows.length, 0);
  await db.exec(`ROLLBACK;`);

  // Yameen: can set unread_count = 0 on visible chat, blocked on protected fields, cannot see Hari's chat
  await db.exec(`BEGIN; SET LOCAL ROLE authenticated; SELECT set_config('request.jwt.claim.sub', '${YAMEEN_UID}', true);`);
  assert.equal((await db.query(`SELECT * FROM public.whatsapp_conversations`)).rows.length, 1);
  await db.query(`UPDATE public.whatsapp_conversations SET unread_count = 0 WHERE id = 'c-rbac-y'`);
  await db.exec('SAVEPOINT sp1;');
  await assert.rejects(
    db.query(`UPDATE public.whatsapp_conversations SET automation_status = 'paused' WHERE id = 'c-rbac-y'`),
    /Sales users may only set unread_count = 0/
  );
  await db.exec('ROLLBACK TO SAVEPOINT sp1; SAVEPOINT sp2;');
  await assert.rejects(
    db.query(`UPDATE public.whatsapp_conversations SET unread_count = 5 WHERE id = 'c-rbac-y'`),
    /Sales users may only set unread_count = 0/
  );
  await db.exec(`ROLLBACK;`);

  // Hari: sees only Hari's chat, can set unread_count = 0 on Hari's chat, blocked on protected fields
  await db.exec(`BEGIN; SET LOCAL ROLE authenticated; SELECT set_config('request.jwt.claim.sub', '${HARI_UID}', true);`);
  const hariRows = await db.query(`SELECT id FROM public.whatsapp_conversations`);
  assert.deepEqual(hariRows.rows.map((r) => r.id), ['c-rbac-h']);
  await db.query(`UPDATE public.whatsapp_conversations SET unread_count = 0 WHERE id = 'c-rbac-h'`);
  await db.exec('SAVEPOINT sp3;');
  await assert.rejects(
    db.query(`UPDATE public.whatsapp_conversations SET assignee = 'Yameen' WHERE id = 'c-rbac-h'`),
    /Sales users may only set unread_count = 0/
  );
  await db.exec(`ROLLBACK;`);

  // Admin: can update protected fields
  await db.exec(`BEGIN; SET LOCAL ROLE authenticated; SELECT set_config('request.jwt.claim.sub', '${ADMIN_UID}', true);`);
  await db.query(`UPDATE public.whatsapp_conversations SET automation_status = 'paused', assignee = 'Hari' WHERE id = 'c-rbac-y'`);
  await db.exec(`COMMIT;`);

  // service_role: can update protected fields
  await db.exec(`BEGIN; SET LOCAL ROLE service_role; SELECT set_config('request.jwt.claim.sub', '', true);`);
  await db.query(`UPDATE public.whatsapp_conversations SET automation_status = 'active' WHERE id = 'c-rbac-y'`);
  await db.exec(`COMMIT;`);

  // prevent_overlapping_call_bookings() execute revoked from PUBLIC, anon, authenticated
  const privs = await db.query(`
    SELECT
      has_function_privilege('anon', 'public.prevent_overlapping_call_bookings()', 'EXECUTE') AS anon_exec,
      has_function_privilege('authenticated', 'public.prevent_overlapping_call_bookings()', 'EXECUTE') AS auth_exec
  `);
  assert.equal(privs.rows[0].anon_exec, false);
  assert.equal(privs.rows[0].auth_exec, false);
});


test('Part A1: foreign numbers (SG/UK/US/NZ) and Indian formats match JS/SQL identically and send exact Meta "to" value', async () => {
  const { db, sb } = await setupLocalTestDb();

  const storedCases = [
    ['+65 9123 4567', '+6591234567'],
    ['00447700900123', '+447700900123'],
    ['+1 (415) 555-0123', '+14155550123'],
    ['+64 21 123 4567', '+64211234567'],
    ['9876543210', '+919876543210'],
    ['09876543210', '+919876543210'],
    ['+91 98765 43210', '+919876543210'],
    ['00919876543210', '+919876543210'],
    ['91234567', ''],       // Unclear stored 8-digit number -> never guessed
    ['1234567890', ''],     // Unclear stored 10-digit not starting with 6-9
    ['447700900123', '']    // Unclear stored 12-digit without + or 00
  ];

  for (const [input, expected] of storedCases) {
    assert.equal(normalizeWhatsAppPhone(input), expected, `JS stored ${input}`);
    const r = await db.query('SELECT public.normalize_whatsapp_phone($1) AS v', [input]);
    assert.equal(r.rows[0].v || '', expected, `SQL stored ${input}`);
  }

  // Meta numbers always become +digits (e.g. Singapore 6591234567 -> +6591234567)
  assert.equal(normalizeWhatsAppPhone('6591234567', { fromMeta: true }), '+6591234567');

  // ingest_leados_lead keeps Singapore +6591234567 separate from Indian 06591234567 / +919876543210
  await sb.rpc('ingest_leados_lead', {
    lead_payload: { id: 'l-sg-1', full_name: 'SG Lead', phone: '+65 9123 4567', email: 'sg@example.test' }
  }).single();
  await sb.rpc('ingest_leados_lead', {
    lead_payload: { id: 'l-nz-1', full_name: 'NZ Lead', phone: '+64 21 123 4567', email: 'nz@example.test' }
  }).single();

  // Incoming Meta webhook from Singapore, UK, US, NZ -> matches/creates lead & sends exact `to` without +91
  const sentPayloads = [];
  const captureFetch = async (_url, opts) => {
    sentPayloads.push(JSON.parse(opts.body));
    return new Response(JSON.stringify({ messages: [{ id: `wamid.fgn.${sentPayloads.length}` }] }), { status: 200 });
  };

  await db.exec(`
    UPDATE public.whatsapp_settings
    SET test_mode = true,
        test_numbers = ARRAY['+6591234567', '+447700900123', '+14155550123', '+64211234567']
    WHERE id = 'default';
  `);

  for (const [metaNum, expectedPhone] of [
    ['6591234567', '+6591234567'],
    ['447700900123', '+447700900123'],
    ['14155550123', '+14155550123'],
    ['64211234567', '+64211234567']
  ]) {
    await processWhatsAppWebhookPayload(sb, {
      object: 'whatsapp_business_account',
      entry: [{
        id: 'WABA_1',
        changes: [{
          field: 'messages',
          value: {
            metadata: { phone_number_id: '1049882438210789' },
            contacts: [{ wa_id: metaNum, profile: { name: `User ${metaNum}` } }],
            messages: [{ id: `wamid.in.${metaNum}`, from: metaNum, timestamp: String(Math.floor(Date.now() / 1000)), type: 'text', text: { body: 'Hi' } }]
          }
        }]
      }]
    }, { expectedPhoneNumberId: '1049882438210789' });

    const conv = await sb.from('whatsapp_conversations').select('*').eq('phone', expectedPhone).single();
    assert.equal(conv.data.phone, expectedPhone);
    const s = await sendWhatsAppMessage(sb, { conversationId: conv.data.id, textBody: 'Reply' }, { fetchImpl: captureFetch, accessToken: 'tok', retryDelayMs: 0 });
    assert.equal(s.sent, true);
    assert.equal(sentPayloads[sentPayloads.length - 1].to, metaNum);
  }
});

test('Part A2: phone-app chats without lead_id run matching on reply, stay paused, and do not repeat on multiple-match flag', async () => {
  const { db, sb } = await setupLocalTestDb();
  await db.exec(`
    INSERT INTO public.leads (id, full_name, phone, assigned_salesperson) VALUES
      ('l-a2-one', 'Existing Match', '+919877770001', 'Yameen'),
      ('l-a2-d1', 'Dup 1', '+919877770003', 'Yameen'),
      ('l-a2-d2', 'Dup 2', '09877770003', 'Yameen');
  `);

  // 1. Phone-app echo creates conversation without lead_id, paused
  await processWhatsAppWebhookPayload(sb, {
    object: 'whatsapp_business_account',
    entry: [{
      id: 'WABA_1',
      changes: [{
        field: 'smb_message_echoes',
        value: {
          metadata: { phone_number_id: '1049882438210789' },
          message_echoes: [
            { id: 'wamid.a2.echo.one', to: '919877770001', timestamp: '1766670000', type: 'text', text: { body: 'Hi from phone' } },
            { id: 'wamid.a2.echo.none', to: '919877770002', timestamp: '1766670010', type: 'text', text: { body: 'Hi new from phone' } },
            { id: 'wamid.a2.echo.dup', to: '919877770003', timestamp: '1766670020', type: 'text', text: { body: 'Hi dup from phone' } }
          ]
        }
      }]
    }]
  }, { expectedPhoneNumberId: '1049882438210789' });

  // Inbound reply to each:
  for (const [n, num] of [['one', '919877770001'], ['none', '919877770002'], ['dup', '919877770003']]) {
    await processWhatsAppWebhookPayload(sb, {
      object: 'whatsapp_business_account',
      entry: [{
        id: 'WABA_1',
        changes: [{
          field: 'messages',
          value: {
            metadata: { phone_number_id: '1049882438210789' },
            contacts: [{ wa_id: num, profile: { name: `User ${n}` } }],
            messages: [{ id: `wamid.a2.in.${n}`, from: num, timestamp: '1766670100', type: 'text', text: { body: 'Replying back' } }]
          }
        }]
      }]
    }, { expectedPhoneNumberId: '1049882438210789' });
  }

  // One match -> linked, stays paused
  const cOne = await sb.from('whatsapp_conversations').select('*').eq('phone', '+919877770001').single();
  assert.equal(cOne.data.lead_id, 'l-a2-one');
  assert.equal(cOne.data.automation_status, 'paused');

  // No match -> created lead, linked, stays paused
  const cNone = await sb.from('whatsapp_conversations').select('*').eq('phone', '+919877770002').single();
  assert.ok(cNone.data.lead_id);
  assert.equal(cNone.data.automation_status, 'paused');

  // Multiple matches -> paused & flagged; second inbound reply must NOT create new admin notifications
  const cDup = await sb.from('whatsapp_conversations').select('*').eq('phone', '+919877770003').single();
  assert.equal(cDup.data.lead_id, null);
  assert.equal(cDup.data.needs_review, true);
  assert.equal(cDup.data.automation_status, 'paused');

  const notifsBefore = (await sb.from('notifications').select('*')).data.length;
  await processWhatsAppWebhookPayload(sb, {
    object: 'whatsapp_business_account',
    entry: [{
      id: 'WABA_1',
      changes: [{
        field: 'messages',
        value: {
          metadata: { phone_number_id: '1049882438210789' },
          messages: [{ id: 'wamid.a2.in.dup.2', from: '919877770003', timestamp: '1766670200', type: 'text', text: { body: 'Second reply' } }]
        }
      }]
    }]
  }, { expectedPhoneNumberId: '1049882438210789' });
  const notifsAfter = (await sb.from('notifications').select('*')).data.length;
  assert.equal(notifsAfter, notifsBefore);
});

test('Part A3 & A4 & A5: pending claim returns retryable/503, atomic finalize_whatsapp_send + uncertain on save failure, exclusion dedupe/errors, raw_payload redaction, cleanup >7d, server updated_at', async () => {
  const { db, sb, YAMEEN_UID } = await setupLocalTestDb();
  const nowMs = Date.now();
  const recentIso = new Date(nowMs - 60000).toISOString();

  // A3: An event currently pending (fresh) returns EVENT_PENDING_RETRY (retryable: true)
  const pendingPayload = {
    object: 'whatsapp_business_account',
    entry: [{ id: 'WABA_1', changes: [{ field: 'messages', value: { metadata: { phone_number_id: '1049882438210789' }, messages: [] } }] }]
  };
  await sb.from('whatsapp_events').insert({
    id: 'evt-still-pending',
    event_key: crypto.createHash('sha256').update(JSON.stringify(pendingPayload)).digest('hex'),
    phone_number_id: '1049882438210789',
    event_type: 'messages',
    payload: pendingPayload,
    processing_status: 'pending',
    received_at: new Date().toISOString(),
    processing_started_at: new Date().toISOString()
  });
  const pendingRes = await processWhatsAppWebhookPayload(sb, pendingPayload, { expectedPhoneNumberId: '1049882438210789', staleAfterSeconds: 300 });
  assert.equal(pendingRes.retryable, true);
  assert.equal(pendingRes.status, 'EVENT_PENDING_RETRY');

  // A4: finalize_whatsapp_send saves ID, applies pending status without moving backwards, deletes pending row, and marks uncertain if saving ID fails
  await db.exec(`
    INSERT INTO public.leads (id, full_name, phone, assigned_salesperson) VALUES ('l-a4', 'A4 Lead', '+919888880001', 'Yameen');
    INSERT INTO public.whatsapp_conversations (id, phone, lead_id, last_incoming_at, unread_count, updated_at)
    VALUES ('c-a4', '+919888880001', 'l-a4', '${recentIso}', 2, '2020-01-01T00:00:00Z');
    UPDATE public.whatsapp_settings SET test_mode = true, test_numbers = ARRAY['+919888880001'] WHERE id = 'default';
  `);

  // A4 case 1: pending 'delivered' arrives BEFORE send finishes
  const sendWithEarlyDelivery = async () => {
    const { error: psInsErr } = await sb.from('whatsapp_pending_statuses').insert({
      wa_message_id: 'wamid.a4.1',
      status: 'delivered',
      status_at: new Date().toISOString(),
      raw_payload: {}
    });
    assert.equal(psInsErr, null);
    return new Response(JSON.stringify({ messages: [{ id: 'wamid.a4.1' }], debug_token: 'SECRET_TOK_999' }), { status: 200 });
  };
  const rA4 = await sendWhatsAppMessage(sb, { conversationId: 'c-a4', textBody: 'Hi A4', nowMs }, { fetchImpl: sendWithEarlyDelivery, accessToken: 'SECRET_TOK_999', retryDelayMs: 0 });
  assert.equal(rA4.sent, true);
  assert.equal(rA4.deliveryStatus, 'delivered');
  const pendingAfter = await sb.from('whatsapp_pending_statuses').select('*').eq('wa_message_id', 'wamid.a4.1');
  assert.equal(pendingAfter.data.length, 0);
  // A5: raw_payload has token redacted
  const msgA4 = await sb.from('whatsapp_messages').select('*').eq('id', rA4.messageId).single();
  assert.equal(JSON.stringify(msgA4.data.raw_payload).includes('SECRET_TOK_999'), false);
  assert.equal(JSON.stringify(msgA4.data.raw_payload).includes('[REDACTED_WHATSAPP_TOKEN]'), true);

  // A4 case 2: if finalize_whatsapp_send fails after Meta returned 200, mark uncertain & do NOT resend
  let metaCallsOnFinFail = 0;
  const mockSbFinFail = {
    from: (t) => sb.from(t),
    rpc: (fn, args) => {
      if (fn === 'finalize_whatsapp_send') {
        return { single: async () => ({ data: null, error: { message: 'DB error saving ID with SECRET_TOK_999' } }) };
      }
      return sb.rpc(fn, args);
    }
  };
  const rFinFail = await sendWhatsAppMessage(
    mockSbFinFail,
    { conversationId: 'c-a4', textBody: 'Fin fail', nowMs },
    {
      fetchImpl: async () => {
        metaCallsOnFinFail++;
        return new Response(JSON.stringify({ messages: [{ id: 'wamid.a4.finfail' }] }), { status: 200 });
      },
      accessToken: 'SECRET_TOK_999',
      retryDelayMs: 0
    }
  );
  assert.equal(metaCallsOnFinFail, 1);
  assert.equal(rFinFail.uncertain, true);

  // A5: Exclusions duplicate in another format gives clear error
  const ex1 = await addWhatsAppExclusion(sb, { phone: '9888880009', reason: 'Stop' });
  assert.equal(ex1.ok, true);
  const ex2 = await addWhatsAppExclusion(sb, { phone: '+91 98888 80009', reason: 'Dup' });
  assert.equal(ex2.ok, false);
  assert.equal(ex2.duplicate, true);
  assert.match(ex2.error, /already in the WhatsApp exclusion list/);

  // A5: Pending status cleanup deletes >7d rows and keeps recent rows
  await db.exec(`
    INSERT INTO public.whatsapp_pending_statuses (wa_message_id, status, status_at, updated_at) VALUES
      ('wamid.old.8d', 'delivered', now() - interval '8 days', now() - interval '8 days'),
      ('wamid.new.1d', 'delivered', now() - interval '1 day', now() - interval '1 day');
  `);
  const cleaned = await cleanupOldPendingStatuses(sb);
  assert.equal(cleaned, 1);
  const remainingPs = await sb.from('whatsapp_pending_statuses').select('wa_message_id');
  assert.deepEqual(remainingPs.data.map((r) => r.wa_message_id), ['wamid.new.1d']);

  // A5: Sales user setting unread_count = 0 gets server-side updated_at
  await db.exec(`BEGIN; SET LOCAL ROLE authenticated; SELECT set_config('request.jwt.claim.sub', '${YAMEEN_UID}', true);`);
  await db.query(`UPDATE public.whatsapp_conversations SET unread_count = 0, updated_at = '2020-01-01T00:00:00Z' WHERE id = 'c-a4'`);
  const cA4After = await db.query(`SELECT updated_at FROM public.whatsapp_conversations WHERE id = 'c-a4'`);
  assert.equal(new Date(cA4After.rows[0].updated_at).getFullYear() >= 2026, true);
  await db.exec('COMMIT;');
});
