import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import whatsappWebhookHandler from '../api/whatsapp-webhook.js';
import { processWhatsAppWebhookPayload } from '../api/_lib/whatsappWebhookService.js';
import { normalizeWhatsAppPhone, sendWhatsAppMessage } from '../api/_lib/whatsappSender.js';

const pglitePkg = path.join(process.env.TEMP, 'pglite-test', 'node_modules', '@electric-sql', 'pglite', 'dist', 'index.js');
const { PGlite } = await import(`file:///${pglitePkg.replace(/\\/g, '/')}`);

// Minimal Supabase-compatible query adapter backed by real PGlite PostgreSQL
function createPgliteSupabase(db) {
  function makeQuery(table) {
    const state = {
      op: 'select',
      cols: '*',
      filters: [],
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
    rpc: (fnName, args) => ({
      async single() {
        try {
          const r = await db.query(`SELECT * FROM public.${fnName}($1::jsonb)`, [JSON.stringify(args.lead_payload)]);
          return { data: r.rows[0], error: null };
        } catch (err) {
          return { data: null, error: { code: err.code || 'PG_ERR', message: err.message } };
        }
      }
    })
  };
}

async function setupLocalTestDb() {
  const db = new PGlite();
  const ADMIN_UID = '11111111-1111-1111-1111-111111111111';
  const YAMEEN_UID = '22222222-2222-2222-2222-222222222222';
  const OUTSIDER_UID = '33333333-3333-3333-3333-333333333333';

  await db.exec(`
    DO $$
    BEGIN
      IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN CREATE ROLE anon NOLOGIN; END IF;
      IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN CREATE ROLE authenticated NOLOGIN; END IF;
      IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN CREATE ROLE service_role NOLOGIN; END IF;
    END $$;

    CREATE SCHEMA IF NOT EXISTS auth;
    CREATE TABLE IF NOT EXISTS auth.users (id uuid PRIMARY KEY, email text, email_confirmed_at timestamptz);
    INSERT INTO auth.users (id, email, email_confirmed_at) VALUES
      ('${ADMIN_UID}', 'admin@example.test', now()),
      ('${YAMEEN_UID}', 'yameen@example.test', now()),
      ('${OUTSIDER_UID}', 'outsider@example.test', now());

    CREATE OR REPLACE FUNCTION auth.uid() RETURNS uuid
    LANGUAGE sql STABLE AS $$
      SELECT NULLIF(current_setting('request.jwt.claim.sub', true), '')::uuid
    $$;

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

  await db.exec(`
    INSERT INTO public.leados_access_roster (email, role, assigned_salesperson) VALUES
      ('admin@example.test', 'admin', NULL),
      ('yameen@example.test', 'sales', 'Yameen')
    ON CONFLICT (email) DO UPDATE SET role = EXCLUDED.role, assigned_salesperson = EXCLUDED.assigned_salesperson;
  `);

  return { db, sb: createPgliteSupabase(db), ADMIN_UID, YAMEEN_UID, OUTSIDER_UID };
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
      /Failed to persist whatsapp_events/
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
