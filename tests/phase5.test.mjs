import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import crypto from 'node:crypto';
import whatsappWebhookHandler from '../api/whatsapp-webhook.js';
import { PGlite } from '@electric-sql/pglite';
import sheetLeadsHandler, { exportWhatsAppLeadsForSheet } from '../api/integrations/sheet-leads.js';
import { runWhatsAppTick } from '../api/_lib/whatsappTickService.js';
import { sendPendingFormTemplates } from '../api/_lib/whatsappFormTemplateService.js';
import { processWhatsAppWebhookPayload } from '../api/_lib/whatsappWebhookService.js';
import { generateFreeSlots, istDateMinuteToUtcMs } from '../api/_lib/whatsappBookingService.js';
import { handleWhatsAppSendAction } from '../api/whatsapp-send.js';

function makeMockSheet(name, id, initialRows = [], maxRows = 1000) {
  const data = initialRows.map((r) => r.slice());
  const sheet = {
    failWrites: false,
    maxRows,
    getName: () => name,
    getSheetId: () => id,
    getLastRow: () => data.length,
    getLastColumn: () => (data[0] ? data[0].length : 0),
    getMaxRows: () => sheet.maxRows,
    insertRowsAfter: (_after, n) => { sheet.maxRows += n; },
    getDataRange: () => ({ getValues: () => data.map((r) => r.slice()) }),
    getRange: (r, c, nr = 1, nc = 1) => {
      if (r + nr - 1 > sheet.maxRows) throw new Error('Range is outside the sheet');
      const range = {
        getValues: () =>
          Array.from({ length: nr }, (_, i) =>
            Array.from({ length: nc }, (_, j) => (data[r - 1 + i]?.[c - 1 + j] ?? ''))),
        setValues: (vals) => {
          if (sheet.failWrites) throw new Error('Simulated sheet write failure');
          vals.forEach((row, i) => {
            data[r - 1 + i] ||= [];
            row.forEach((v, j) => { data[r - 1 + i][c - 1 + j] = v; });
          });
        },
        setValue: (v) => range.setValues([[v]])
      };
      return range;
    },
    _data: data
  };
  return sheet;
}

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
      gte(col, val) { state.filters.push({ op: '>=', col, val }); return builder; },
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
            if (v !== null && typeof v === 'object' && !Array.isArray(v)) {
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

async function setupPhase5Db() {
  const db = new PGlite();
  await db.exec(`
    DO $$ BEGIN
      IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN CREATE ROLE anon NOLOGIN; END IF;
      IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN CREATE ROLE authenticated NOLOGIN; END IF;
      IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN CREATE ROLE service_role NOLOGIN; END IF;
    END $$;
    CREATE SCHEMA IF NOT EXISTS auth;
    CREATE TABLE auth.users (id uuid primary key, email text, email_confirmed_at timestamptz);
    CREATE FUNCTION auth.uid() returns uuid language sql stable as $$ SELECT NULLIF(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
    CREATE TABLE public.programs(id text primary key, name text);
    CREATE TABLE public.leads(id text primary key, full_name text, email text, phone text, source text, program_id text default 'ai-pm', program_name text, assigned_salesperson text, crm_stage text default 'New Lead', status text default 'New Lead', payment_status text, enrollment_status text, amount_paid numeric default 0, lead_temperature text, temperature text, last_contacted text, meta_lead_id text, campaign_name text, adset_name text, ad_name text, meta_campaign text, meta_ad_set text, meta_ad text, form_id text, is_qualified boolean, qualification_reason text, answers jsonb default '{}'::jsonb, form_answers jsonb default '{}'::jsonb, next_step text, next_step_at timestamptz, next_step_type text, journey_entered_at timestamptz, first_call_at timestamptz, date_captured timestamptz default now(), created_at timestamptz default now(), updated_at timestamptz default now());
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
    'supabase/migrations/20261228_whatsapp_phase3.sql',
    'supabase/migrations/20261229_phase3_review_fixes.sql'
  ]) {
    await db.exec(fs.readFileSync(f, 'utf8'));
  }

  const sql30 = fs.readFileSync('supabase/migrations/20261230_whatsapp_phase5.sql', 'utf8');
  await db.exec(sql30);
  await db.exec(sql30); // Idempotent

  await db.exec(`GRANT ALL ON ALL TABLES IN SCHEMA public TO service_role; GRANT ALL ON ALL SEQUENCES IN SCHEMA public TO service_role; GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA public TO service_role;`);
  return { db, sb: createPgliteSupabase(db) };
}

test('Phase 5 Sheet Export & Code.gs: exports WhatsApp leads, sanitizes formulas, stores phone as text, updates in place, and excludes WhatsApp leads from inbound sync', async () => {
  const { db, sb } = await setupPhase5Db();
  const slotIso = new Date(istDateMinuteToUtcMs(2026, 11, 26, 11 * 60)).toISOString();
  const slotEndIso = new Date(istDateMinuteToUtcMs(2026, 11, 26, 11 * 60 + 30)).toISOString();

  await db.exec(`
    INSERT INTO public.leads (id, full_name, phone, assigned_salesperson, answers, form_answers) VALUES
      ('l-wa-1', '=CMD("calc")', '+919800005001', 'Yameen', '{"experience":"5 years","ai_use":"Daily"}'::jsonb, '{"experience":"5 years","ai_use":"Daily"}'::jsonb);
    INSERT INTO public.whatsapp_conversations (id, phone, lead_id, step, answers, automation_status, assignee, last_incoming_at, updated_at)
    VALUES ('c-wa-1', '+919800005001', 'l-wa-1', 'booked', '{"start_timeline":"This month","payment_preference":"Pay in full"}'::jsonb, 'completed', 'Yameen', '2026-12-25T10:00:00Z', '2026-12-25T10:05:00Z');
    INSERT INTO public.call_bookings (id, lead_id, conversation_id, call_owner, slot_start, slot_end, status)
    VALUES ('bk-wa-1', 'l-wa-1', 'c-wa-1', 'Maaz', '${slotIso}', '${slotEndIso}', 'booked');
    UPDATE public.whatsapp_conversations SET booking_id = 'bk-wa-1' WHERE id = 'c-wa-1';
  `);

  const exported = await exportWhatsAppLeadsForSheet(sb);
  assert.equal(exported.rows.length, 1);
  assert.equal(exported.rows[0].leadId, 'l-wa-1');
  assert.equal(exported.rows[0].experience, '5 years');
  assert.equal(exported.rows[0].aiUse, 'Daily');
  assert.match(exported.rows[0].callSlotIst, /IST$/);

  // Run Code.gs in a lightweight Apps Script VM to verify loop exclusion, formula sanitization, phone text prefix, and in-place update
  const sheetsMap = {};
  const inboundSheet = makeMockSheet('ANPM Leads', 101, [
    ['Full Name', 'Phone', 'Created Time', 'LeadOS Status'],
    ['Test', '9800001111', '2026-12-25T10:00:00+05:30', '']
  ]);
  const waSheet = makeMockSheet('WhatsApp leads', 999, []);
  sheetsMap['ANPM Leads'] = inboundSheet;
  sheetsMap['WhatsApp leads'] = waSheet;

  const propsStore = {
    LEADOS_API_KEY: 'test-key',
    LEADOS_SHEET_TAB_IDS: '101,999' // Even if 999 is listed, it MUST be excluded!
  };
  let postCount = 0;
  const ctx = {
    Date,
    Logger: { log: () => {} },
    Utilities: { formatDate: () => '2026-12-25 10:00:00' },
    Session: { getScriptTimeZone: () => 'Asia/Kolkata' },
    LockService: { getScriptLock: () => ({ tryLock: () => true, releaseLock: () => {} }) },
    PropertiesService: {
      getScriptProperties: () => ({
        getProperty: (k) => propsStore[k] || null,
        setProperty: (k, v) => { propsStore[k] = v; },
        deleteProperty: (k) => { delete propsStore[k]; }
      })
    },
    SpreadsheetApp: {
      flush: () => {},
      getActiveSpreadsheet: () => ({
        getSheets: () => [inboundSheet, waSheet],
        getSheetByName: (n) => sheetsMap[n] || null,
        insertSheet: (n) => {
          const s = makeMockSheet(n, 888, []);
          sheetsMap[n] = s;
          return s;
        }
      })
    },
    UrlFetchApp: {
      fetch: (url, opts) => {
        if ((opts.method || 'get').toLowerCase() === 'post') {
          postCount++;
          return { getResponseCode: () => 200, getContentText: () => JSON.stringify({ results: [{ rowId: 2, status: 'Synced' }], successCount: 1 }) };
        }
        return { getResponseCode: () => 200, getContentText: () => JSON.stringify(exported) };
      }
    }
  };

  vm.runInNewContext(fs.readFileSync('google-apps-script/Code.gs', 'utf8'), ctx);
  const preview = ctx.previewLeadOSSync();
  assert.equal(preview.length, 1); // 999 ('WhatsApp leads') was excluded by getConfiguredTabs_!

  ctx.syncLeadsToLeadOS();
  assert.equal(postCount, 1); // Only inboundSheet posted
  assert.equal(waSheet._data.length, 2); // Header + 1 row
  assert.equal(waSheet._data[1][1], "'=CMD(\"calc\")"); // Formula sanitized!
  assert.equal(waSheet._data[1][2], "'+919800005001"); // Phone stored as text!

  // Update in place on second run (row count stays 2)
  exported.rows[0].status = 'booked';
  ctx.syncWhatsAppLeadsToSheet();
  assert.equal(waSheet._data.length, 2);
});

test('Phase 5 Form-Only Template: off by default, ignores older leads, enforces 10m wait & daily limit, and button tap continues from Step 2', async () => {
  const { db, sb } = await setupPhase5Db();
  const baseNowMs = istDateMinuteToUtcMs(2026, 11, 25, 12 * 60);

  // Off by default -> sends 0
  const offRes = await sendPendingFormTemplates(sb, { nowMs: baseNowMs });
  assert.equal(offRes.sent, 0);
  assert.equal(offRes.skipped, 'form_template_disabled');

  // Enable automation + form_template_enabled
  await db.exec(`UPDATE public.whatsapp_settings SET automation_enabled = true, test_mode = false, form_template_enabled = true, daily_first_message_limit = 1 WHERE id = 'default'`);
  // Fixed daytime clock: templates only go out 10 AM to 9 PM IST
  await db.exec(`UPDATE public.whatsapp_settings SET form_template_enabled_at = '2026-01-15T06:00:00Z'`);
  const enabledAtMs = Date.parse((await sb.from('whatsapp_settings').select('form_template_enabled_at').eq('id', 'default').single()).data.form_template_enabled_at);

  const oldLeadIso = new Date(enabledAtMs - 60 * 60 * 1000).toISOString();
  const newDueIso = new Date(enabledAtMs + 60 * 1000).toISOString();
  const newTooFreshIso = new Date(enabledAtMs + 15 * 60 * 1000).toISOString();
  const runAtMs = enabledAtMs + 20 * 60 * 1000;

  await db.exec(`
    INSERT INTO public.leads (id, full_name, phone, crm_stage, date_captured, created_at) VALUES
      ('l-old-form', 'Old Form', '+919800006001', 'New Lead', '${oldLeadIso}', '${oldLeadIso}'),
      ('l-due-1', 'Riya Patel', '+919800006002', 'New Lead', '${newDueIso}', '${newDueIso}'),
      ('l-due-2', 'Limit Blocked', '+919800006003', 'New Lead', '${newDueIso}', '${newDueIso}'),
      ('l-fresh', 'Too Fresh', '+919800006004', 'New Lead', '${newTooFreshIso}', '${newTooFreshIso}');
    UPDATE public.leads SET source = 'Meta Ads', form_id = 'form-test';
  `);

  const sentBodies = [];
  const mockFetch = async (_u, opts) => {
    sentBodies.push(JSON.parse(opts.body));
    return new Response(JSON.stringify({ messages: [{ id: `wamid.tpl.${sentBodies.length}` }] }), { status: 200 });
  };
  const sendOpts = { fetchImpl: mockFetch, accessToken: 'tok', retryDelayMs: 0, nowMs: runAtMs };

  const res = await sendPendingFormTemplates(sb, { nowMs: runAtMs, sendOpts });
  assert.equal(res.sent, 1); // 1 sent, 2nd blocked by daily_first_message_limit=1, old & fresh skipped!
  assert.equal(sentBodies[0].type, 'template');
  assert.equal(sentBodies[0].to, '919800006002');
  assert.equal(sentBodies[0].template.components[0].parameters[0].text, 'Riya');

  // Tapping a Step 1 button on the template continues directly from Step 2!
  const tapTs = Math.floor(runAtMs / 1000) + 30;
  await processWhatsAppWebhookPayload(sb, {
    object: 'whatsapp_business_account',
    entry: [{
      id: 'W',
      changes: [{
        field: 'messages',
        value: {
          metadata: { phone_number_id: '1049882438210789' },
          messages: [{
            id: 'w.tpl.tap',
            from: '919800006002',
            timestamp: String(tapTs),
            type: 'button',
            button: { payload: 'step1:this_month', text: 'This month' }
          }]
        }
      }]
    }]
  }, { sendOpts: { ...sendOpts, nowMs: tapTs * 1000 } });

  assert.equal(sentBodies.length, 2);
  assert.match(sentBodies[1].interactive.body.text, /₹68,999/);
});

function appsScript({ sheets, props, fetch }) {
  const logs = [];
  const ctx = {
    Date,
    Logger: { log: (m) => logs.push(m) },
    Utilities: { formatDate: () => '2026-12-25 10:00:00' },
    Session: { getScriptTimeZone: () => 'Asia/Kolkata' },
    LockService: { getScriptLock: () => ({ tryLock: () => true, releaseLock: () => {} }) },
    PropertiesService: {
      getScriptProperties: () => ({
        getProperty: (k) => props[k] ?? null,
        setProperty: (k, v) => { props[k] = v; },
        deleteProperty: (k) => { delete props[k]; }
      })
    },
    SpreadsheetApp: {
      flush: () => {},
      getActiveSpreadsheet: () => ({
        getSheets: () => sheets,
        getSheetByName: (n) => sheets.find((s) => s.getName() === n) || null,
        insertSheet: (n) => { const s = makeMockSheet(n, 888); sheets.push(s); return s; }
      })
    },
    UrlFetchApp: { fetch }
  };
  vm.runInNewContext(fs.readFileSync('google-apps-script/Code.gs', 'utf8'), ctx);
  return { ctx, logs };
}

const reply = (code, body) => ({ getResponseCode: () => code, getContentText: () => JSON.stringify(body) });
const sheetRow = (n, extra = {}) => ({ leadId: `lead-${n}`, name: `Test ${n}`, phone: '+919800000000', status: 'active', ...extra });
const inboundRows = () => [['Full Name', 'Phone'], ['Test Person', '9800001111']];

test('Phase 5 Code.gs: a failed export keeps the cursor, never stops the import, and retries without duplicates', () => {
  const inbound = makeMockSheet('ANPM Leads', 101, inboundRows());
  const wa = makeMockSheet('WhatsApp leads', 999);
  const props = { LEADOS_API_KEY: 'test-key', LEADOS_SHEET_TAB_IDS: '101' };
  let exportMode = 'ok';
  const urls = [];
  const rows = [sheetRow(1), sheetRow(2)];
  const { ctx } = appsScript({
    sheets: [inbound, wa],
    props,
    fetch: (url, opts) => {
      if (opts.method === 'post') return reply(200, { results: [{ rowId: 2, status: 'Synced' }], successCount: 1 });
      urls.push(url);
      if (exportMode === 'http') return reply(500, {});
      if (exportMode === 'network') throw new Error('offline');
      return reply(200, { rows, syncCursor: 'cursor-2' });
    }
  });

  for (const mode of ['http', 'network']) {
    exportMode = mode;
    ctx.syncLeadsToLeadOS();
    assert.equal(props.LEADOS_WA_LEADS_CURSOR, undefined);
  }
  assert.equal(inbound._data[1][2], 'Synced');

  exportMode = 'ok';
  wa.failWrites = true;
  ctx.syncLeadsToLeadOS();
  assert.equal(props.LEADOS_WA_LEADS_CURSOR, undefined);
  wa.failWrites = false;
  ctx.syncLeadsToLeadOS();
  ctx.syncLeadsToLeadOS();
  assert.equal(wa._data.length, 3);
  assert.equal(props.LEADOS_WA_LEADS_CURSOR, 'cursor-2');
  assert.match(urls.at(-1), /since=cursor-2/);
});

test('Phase 5 Code.gs: export tab never syncs back (even renamed), formulas are text, rows grow, other data is not overwritten', () => {
  const props = { LEADOS_API_KEY: 'test-key', LEADOS_SHEET_TAB_IDS: '999' };
  const wa = makeMockSheet('WhatsApp leads', 999, [], 2);
  let posts = 0;
  const nasty = ['=1+1', '+SUM(A1)', '-2+3', '@cmd', '\t=1'];
  const { ctx } = appsScript({
    sheets: [wa],
    props,
    fetch: (_url, opts) => {
      if (opts.method === 'post') { posts++; return reply(200, { results: [] }); }
      return reply(200, { rows: nasty.map((v, i) => sheetRow(i, { name: v, assignedTo: v })), syncCursor: 'c' });
    }
  });
  ctx.syncLeadsToLeadOS();
  assert.equal(wa._data.length, 6);
  nasty.forEach((v, i) => assert.equal(wa._data[i + 1][1], `'${v}`));

  // Renamed export tab is still recognised by its headers
  const renamed = makeMockSheet('Team view', 999, wa._data);
  const second = appsScript({ sheets: [renamed], props, fetch: () => reply(200, { rows: [] }) });
  second.ctx.syncLeadsToLeadOS();
  assert.equal(second.ctx.previewLeadOSSync().length, 0);
  assert.equal(posts, 0);

  const foreign = makeMockSheet('WhatsApp leads', 999, [['My notes'], ['keep me']]);
  const third = appsScript({ sheets: [foreign], props, fetch: () => reply(200, { rows: [sheetRow(1)], syncCursor: 'd' }) });
  third.ctx.syncLeadsToLeadOS();
  assert.deepEqual(foreign._data, [['My notes'], ['keep me']]);
  assert.match(third.logs.join('\n'), /nothing was written/);
});

test('Phase 5 export: picks up lead and booking changes, pages with a cursor, and the endpoint needs the key', async () => {
  const { db, sb } = await setupPhase5Db();
  const slot = new Date(istDateMinuteToUtcMs(2026, 11, 26, 11 * 60)).toISOString();
  const slotEnd = new Date(istDateMinuteToUtcMs(2026, 11, 26, 11 * 60 + 30)).toISOString();
  await db.exec(`
    INSERT INTO public.leads (id, full_name, phone, form_answers) VALUES
      ('l-a', 'Asha Test', '+919800007001', '{"How are you using AI tools today?":"Weekly","Years of experience":"3"}'::jsonb),
      ('l-b', 'Bala Test', '+919800007002', '{}'::jsonb);
    INSERT INTO public.whatsapp_conversations (id, phone, lead_id) VALUES
      ('c-a', '+919800007001', 'l-a'), ('c-b', '+919800007002', 'l-b'), ('c-none', '+919800007003', NULL);
  `);
  const age = () => db.exec(`
    ALTER TABLE public.whatsapp_conversations DISABLE TRIGGER trg_wa_conv_sheet_changed;
    UPDATE public.whatsapp_conversations SET sheet_changed_at = sheet_changed_at - interval '1 hour';
    ALTER TABLE public.whatsapp_conversations ENABLE TRIGGER trg_wa_conv_sheet_changed;`);
  await age();

  const first = await exportWhatsAppLeadsForSheet(sb);
  assert.deepEqual(first.rows.map((r) => r.leadId), ['l-a', 'l-b']);
  assert.equal(first.rows[0].aiUse, 'Weekly');
  assert.equal(first.rows[0].experience, '3');
  assert.equal((await exportWhatsAppLeadsForSheet(sb, first.syncCursor)).count, 0);

  // Lead edit and new booking each bring back only that row
  await db.exec(`UPDATE public.leads SET assigned_salesperson = 'Hari' WHERE id = 'l-b'`);
  const edited = await exportWhatsAppLeadsForSheet(sb, first.syncCursor);
  assert.deepEqual(edited.rows.map((r) => r.leadId), ['l-b']);
  // Recent changes are offered again until they are two minutes old
  assert.equal((await exportWhatsAppLeadsForSheet(sb, edited.syncCursor)).count, 1);

  await db.exec(`
    INSERT INTO public.call_bookings (id, lead_id, conversation_id, call_owner, slot_start, slot_end, status)
    VALUES ('bk-a', 'l-a', 'c-a', 'Maaz', '${slot}', '${slotEnd}', 'booked');
    UPDATE public.whatsapp_conversations SET booking_id = 'bk-a' WHERE id = 'c-a';`);
  const booked = (await exportWhatsAppLeadsForSheet(sb, first.syncCursor)).rows.find((r) => r.leadId === 'l-a');
  assert.equal(booked.status, 'booked');
  assert.match(booked.callSlotIst, /IST$/);
  await db.exec(`UPDATE public.call_bookings SET status = 'cancelled' WHERE id = 'bk-a'`);
  const cancelled = (await exportWhatsAppLeadsForSheet(sb, first.syncCursor)).rows.find((r) => r.leadId === 'l-a');
  assert.equal(cancelled.status, 'call cancelled');
  assert.equal(cancelled.callSlotIst, '');

  const call = async (headers) => {
    const res = { code: 0, body: null, setHeader() {}, status(c) { this.code = c; return this; }, json(b) { this.body = b; return this; }, end() { return this; } };
    await sheetLeadsHandler({ method: 'GET', query: { mode: 'whatsapp_leads' }, headers }, res);
    return res;
  };
  const prev = [process.env.LEADOS_SYNC_API_KEY, process.env.SUPABASE_SERVICE_ROLE_KEY];
  process.env.LEADOS_SYNC_API_KEY = 'test-sync-key';
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'test-service-key';
  assert.equal((await call({})).code, 401);
  assert.equal((await call({ 'x-api-key': 'wrong' })).code, 401);
  delete process.env.LEADOS_SYNC_API_KEY;
  assert.equal((await call({})).code, 503);
  [['LEADOS_SYNC_API_KEY', prev[0]], ['SUPABASE_SERVICE_ROLE_KEY', prev[1]]].forEach(([k, v]) => {
    if (v === undefined) delete process.env[k]; else process.env[k] = v;
  });
});

async function setupFormDb({ testMode = false, numbers = [] } = {}) {
  const { db, sb } = await setupPhase5Db();
  await db.query(
    `UPDATE public.whatsapp_settings SET automation_enabled = true, test_mode = $1, test_numbers = $2, form_template_enabled = true WHERE id = 'default'`,
    [testMode, numbers]
  );
  // Fixed daytime clock: templates only go out 10 AM to 9 PM IST
  await db.exec(`UPDATE public.whatsapp_settings SET form_template_enabled_at = '2026-01-15T06:00:00Z'`);
  const enabledAt = (await db.query(`SELECT form_template_enabled_at AS at FROM public.whatsapp_settings`)).rows[0].at.getTime();
  const nowMs = enabledAt + 20 * 60 * 1000;
  const sent = [];
  const sendOpts = {
    accessToken: 'tok',
    retryDelayMs: 0,
    nowMs,
    fetchImpl: async (_u, opts) => {
      sent.push(JSON.parse(opts.body));
      return new Response(JSON.stringify({ messages: [{ id: `wamid.f.${sent.length}` }] }), { status: 200 });
    }
  };
  const addLead = (id, phone, extra = {}) => {
    const row = {
      id, phone, full_name: 'Test Person', source: 'Meta Ads', form_id: 'form-test',
      date_captured: new Date(enabledAt + 60_000).toISOString(), ...extra
    };
    const cols = Object.keys(row);
    return db.query(
      `INSERT INTO public.leads (${cols.join(',')}) VALUES (${cols.map((_, i) => `$${i + 1}`).join(',')})`,
      Object.values(row)
    );
  };
  const run = (over = {}, client = sb) => sendPendingFormTemplates(client, { nowMs, sendOpts: { ...sendOpts, ...over } });
  const conv = async (phone) =>
    (await db.query(`SELECT * FROM public.whatsapp_conversations WHERE phone = $1`, [phone])).rows[0];
  const tap = (from, button, id) => processWhatsAppWebhookPayload(sb, {
    object: 'whatsapp_business_account',
    entry: [{ id: 'W', changes: [{ field: 'messages', value: {
      metadata: { phone_number_id: '1049882438210789' },
      messages: [{ id, from, timestamp: String(Math.floor(nowMs / 1000) + 30), type: 'button', button }]
    } }] }]
  }, { sendOpts: { ...sendOpts, nowMs: nowMs + 30_000 } });
  return { db, sb, sent, sendOpts, addLead, run, conv, tap, enabledAt, nowMs };
}

test('Phase 5 template: never sends to blocked, already-contacted or non-form leads', async () => {
  const t = await setupFormDb();
  await t.addLead('x-excluded', '+919800008001');
  await t.db.exec(`INSERT INTO public.whatsapp_exclusions (id, phone) VALUES ('ex1', '+919800008001')`);
  await t.addLead('x-optout', '+919800008002');
  await t.db.exec(`INSERT INTO public.whatsapp_conversations (id, phone, opted_out, automation_status) VALUES ('c-o', '+919800008002', true, 'stopped')`);
  await t.addLead('x-paid', '+919800008003', { payment_status: 'Paid' });
  await t.addLead('x-enrolled', '+919800008004', { enrollment_status: 'Enrolled' });
  await t.addLead('x-enrolment-row', '+919800008005');
  await t.db.exec(`INSERT INTO public.enrollments (id, lead_id) VALUES ('en1', 'x-enrolment-row')`);
  await t.addLead('x-payment-row', '+919800008006');
  await t.db.exec(`INSERT INTO public.payments (id, lead_id, amount, status) VALUES ('p1', 'x-payment-row', 1, 'Paid')`);
  await t.addLead('x-messaged-by-staff', '+919800008007', { journey_whatsapp_count: 1 });
  await t.addLead('x-manual', '+919800008008', { source: 'Direct Manual Entry' });
  await t.addLead('x-csv', '+919800008009', { source: 'CSV import' });
  await t.addLead('x-stage', '+919800008010', { crm_stage: 'Demo Scheduled' });
  await t.addLead('x-older', '+919800008011', { date_captured: new Date(t.enabledAt - 60_000).toISOString() });
  await t.addLead('x-no-phone', '12345');

  assert.equal((await t.run()).sent, 0);
  assert.equal(t.sent.length, 0);
});

test('Phase 5 template: once per person across overlapping runs, two lead records and an uncertain result', async () => {
  const t = await setupFormDb();
  await t.addLead('d-1', '+919800008101');
  await t.addLead('d-2', '9800008101');
  await Promise.all([t.run(), t.run()]);
  await t.run();
  assert.equal(t.sent.length, 1);

  await t.addLead('u-1', '+919800008102');
  let calls = 0;
  const timeout = { fetchImpl: async () => { calls++; throw new Error('timeout'); } };
  await t.run(timeout);
  await t.run(timeout);
  await t.run();
  assert.equal(calls, 1);
  assert.equal(t.sent.length, 1);
  assert.equal((await t.conv('+919800008102')).needs_review, true);
});

test('Phase 5 template: any check that cannot load sends nothing, and the tick carries on', async () => {
  const t = await setupFormDb();
  await t.addLead('f-1', '+919800008201');
  const broken = (fn) => ({
    from: (name) => t.sb.from(name),
    rpc: (name, args) => (name === fn
      ? Promise.resolve({ data: null, error: { message: 'down' } })
      : t.sb.rpc(name, args))
  });
  for (const fn of ['count_whatsapp_daily_first_messages', 'whatsapp_form_template_candidates']) {
    await assert.rejects(() => t.run({}, broken(fn)));
  }
  await t.db.exec(`ALTER TABLE public.enrollments RENAME TO enrollments_gone`);
  await assert.rejects(() => t.run());
  assert.equal(t.sent.length, 0);
  const tick = await runWhatsAppTick(t.sb, { nowMs: t.nowMs, sendOpts: t.sendOpts });
  assert.equal(tick.skipped, false);
  assert.ok(tick.formTemplateError);
});

test('Phase 5 template: test mode, main switch and re-enabling never queue up old leads', async () => {
  const t = await setupFormDb({ testMode: true, numbers: ['+919800008302'] });
  await t.addLead('m-real', '+919800008301');
  await t.addLead('m-test', '+919800008302');
  await t.run();
  assert.deepEqual(t.sent.map((b) => b.to), ['919800008302']);
  assert.equal(await t.conv('+919800008301'), undefined);

  const cutoff = async () => (await t.db.query(`SELECT form_template_enabled_at AS at FROM public.whatsapp_settings`)).rows[0].at.getTime();
  for (const [off, on] of [
    ['test_mode = true', 'test_mode = false'],
    ['automation_enabled = false', 'automation_enabled = true'],
    ['form_template_enabled = false', 'form_template_enabled = true']
  ]) {
    const before = await cutoff();
    await t.db.exec(`UPDATE public.whatsapp_settings SET ${off}`);
    await new Promise((r) => setTimeout(r, 20));
    await t.db.exec(`UPDATE public.whatsapp_settings SET ${on}`);
    assert.ok((await cutoff()) > before, on);
  }
  const limit = await t.db.query(`SELECT daily_first_message_limit AS n FROM public.whatsapp_settings`);
  assert.equal(limit.rows[0].n, 200);
});

test('Phase 5 template: safe name, button payloads, no reminder tasks, curriculum for free learners, repeat tap ignored', async () => {
  const t = await setupFormDb();
  await t.addLead('n-1', '+919800008401', {
    full_name: 'Applicant',
    form_answers: JSON.stringify({ goal: 'Only exploring free learning' })
  });
  await t.run();
  const parts = t.sent[0].template.components;
  assert.equal(parts[0].parameters[0].text, 'there');
  assert.deepEqual(parts.slice(1).map((c) => c.parameters[0].payload), ['step1:this_month', 'step1:1_3_months', 'step1:just_exploring']);

  // Four hours of silence: no reminder and no call task
  await runWhatsAppTick(t.sb, { nowMs: t.nowMs + 4 * 3600_000, sendOpts: t.sendOpts });
  assert.equal((await t.db.query(`SELECT count(*)::int AS n FROM public.tasks`)).rows[0].n, 0);

  // A tap that carries only the button text still works, and skips question 2
  await t.tap('919800008401', { text: 'In 1–3 months' }, 'w.free.1');
  assert.equal(t.sent.length, 2);
  assert.doesNotMatch(JSON.stringify(t.sent[1]), /68,999/);
  assert.equal((await t.conv('+919800008401')).step, 'step3b');

  await t.tap('919800008401', { payload: 'step1:this_month', text: 'This month' }, 'w.free.2');
  assert.equal(t.sent.length, 2);
  assert.equal((await t.conv('+919800008401')).automation_status, 'active');
});

test('Phase 5 template: a rejected send is not retried and the normal flow still asks question 1', async () => {
  const t = await setupFormDb();
  await t.addLead('r-1', '+919800008501');
  const rejected = { fetchImpl: async () => new Response(JSON.stringify({ error: { code: 132001, message: 'Template not found' } }), { status: 404 }) };
  assert.equal((await t.run(rejected)).sent, 0);
  assert.equal((await t.conv('+919800008501')).step, 'new');
  assert.equal((await t.run()).sent, 0);
  assert.equal(t.sent.length, 0);
});

test('Phase 5 export: the live form headers fill AI use and Experience only', async () => {
  const { db, sb } = await setupPhase5Db();
  const answers = {
    'what_is_your_main_goal_for_the_next_6_months?': 'made-up goal',
    'how_do_you_currently_use_ai_in_your_work?': 'made-up AI answer',
    'the_programme_fee_is_₹68,999._which_best_describes_your_readiness?': 'made-up fee answer',
    'which_option_best_describes_your_current_role_and_professional_experience?': 'made-up role answer'
  };
  await db.query(`INSERT INTO public.leads (id, full_name, phone, form_answers) VALUES ('l-h', 'Header Test', '+919800009001', $1)`, [JSON.stringify(answers)]);
  await db.exec(`INSERT INTO public.whatsapp_conversations (id, phone, lead_id) VALUES ('c-h', '+919800009001', 'l-h')`);
  const [row] = (await exportWhatsAppLeadsForSheet(sb)).rows;
  assert.equal(row.aiUse, 'made-up AI answer');
  assert.equal(row.experience, 'made-up role answer');
  const filled = Object.values(row).join('|');
  assert.doesNotMatch(filled, /made-up goal|made-up fee answer/);
});

// ---- Review fixes -------------------------------------------------------

const T0 = Date.parse('2026-01-15T06:00:00Z'); // 11:30 AM IST

function webhook(sb, from, message, sendOpts, atMs) {
  return processWhatsAppWebhookPayload(sb, {
    object: 'whatsapp_business_account',
    entry: [{ id: 'W', changes: [{ field: 'messages', value: {
      metadata: { phone_number_id: '1049882438210789' },
      messages: [{ from, timestamp: String(Math.floor(atMs / 1000)), ...message }]
    } }] }]
  }, { sendOpts: { ...sendOpts, nowMs: atMs } });
}

function fakeMeta() {
  const sent = [];
  const fetchImpl = async (_u, opts) => {
    sent.push(JSON.parse(opts.body));
    return new Response(JSON.stringify({ messages: [{ id: `wamid.x.${sent.length}.${Math.random()}` }] }), { status: 200 });
  };
  return { sent, sendOpts: { fetchImpl, accessToken: 'tok', retryDelayMs: 0 } };
}

const bookedTexts = (sent) => sent.filter((b) => /You're booked/.test(b.text?.body || ''));

async function setupSlotChat() {
  const { db, sb } = await setupPhase5Db();
  await db.exec(`
    UPDATE public.whatsapp_settings SET automation_enabled = true, test_mode = false;
    INSERT INTO public.leads (id, full_name, phone) VALUES ('l-s', 'Slot Test', '+919800009101');
    INSERT INTO public.whatsapp_conversations (id, phone, lead_id, step, step_version, automation_status, last_incoming_at)
    VALUES ('c-s', '+919800009101', 'l-s', 'step3a', 2, 'active', '${new Date(T0).toISOString()}');
  `);
  const slot = new Date(istDateMinuteToUtcMs(2026, 0, 16, 11 * 60)).toISOString();
  const tapSlot = (client, meta, id) => webhook(client, '919800009101', {
    id, type: 'interactive',
    interactive: { type: 'list_reply', list_reply: { id: `step3a:slot:${slot}`, title: '11:00 AM IST' } }
  }, meta.sendOpts, T0);
  return { db, sb, tapSlot };
}

test('Fix 1: two taps at the same moment send one booking confirmation', async () => {
  const { sb, tapSlot, db } = await setupSlotChat();
  const meta = fakeMeta();
  await Promise.all([tapSlot(sb, meta, 'w.tap.1'), tapSlot(sb, meta, 'w.tap.2')]);
  assert.equal(bookedTexts(meta.sent).length, 1);
  assert.equal((await db.query(`SELECT count(*)::int AS n FROM public.call_bookings`)).rows[0].n, 1);
});

for (const [when, isCrashPoint] of [
  ['before the chat is updated', (table, obj) => table === 'whatsapp_conversations' && obj.step === 'booked'],
  ['after the chat is marked booked', (table, obj) => table === 'whatsapp_messages' && 'flow_client_send_id' in obj]
]) {
  test(`Fix 1: a crash ${when}, then a retry, sends exactly one confirmation`, async () => {
    const { sb, tapSlot } = await setupSlotChat();
    const meta = fakeMeta();
    let crashed = false;
    const flaky = {
      rpc: sb.rpc,
      from: (table) => {
        const builder = sb.from(table);
        const update = builder.update;
        builder.update = (obj) => {
          if (!crashed && isCrashPoint(table, obj)) { crashed = true; throw new Error('simulated crash'); }
          return update(obj);
        };
        return builder;
      }
    };
    await assert.rejects(() => tapSlot(flaky, meta, 'w.crash'), /simulated crash/);
    await tapSlot(sb, meta, 'w.crash');
    await tapSlot(sb, meta, 'w.crash');
    await tapSlot(sb, meta, 'w.tap.again');
    assert.equal(bookedTexts(meta.sent).length, 1);
  });
}

test('Fix 2: a staff reply pauses automation until a person resumes it', async () => {
  const { db, sb } = await setupPhase5Db();
  await db.exec(`UPDATE public.whatsapp_settings SET automation_enabled = true, test_mode = false`);
  const meta = fakeMeta();
  const admin = { role: 'admin', displayName: 'Maaz', user: { email: 'admin@example.test' } };
  const prevFetch = globalThis.fetch;
  const prevToken = process.env.WHATSAPP_ACCESS_TOKEN;
  globalThis.fetch = meta.sendOpts.fetchImpl;
  process.env.WHATSAPP_ACCESS_TOKEN = 'tok';
  try {
    const from = '919800009201';
    const now = Date.now();
    const status = async () => (await db.query(`SELECT id, automation_status, step FROM public.whatsapp_conversations`)).rows[0];
    await webhook(sb, from, { id: 'w.hi', type: 'text', text: { body: 'Hi' } }, meta.sendOpts, now);
    assert.equal(meta.sent.length, 1); // question 1
    assert.equal((await status()).automation_status, 'active'); // automatic messages never pause

    const { id } = await status();
    await handleWhatsAppSendAction(sb, admin, { action: 'send_reply', conversationId: id, textBody: 'A person here' });
    assert.equal((await status()).automation_status, 'paused');

    const tap = (wamid) => webhook(sb, from, {
      id: wamid, type: 'interactive',
      interactive: { type: 'button_reply', button_reply: { id: 'step1:this_month', title: 'This month' } }
    }, meta.sendOpts, now + 60_000);
    await tap('w.tap.paused');
    assert.equal(meta.sent.length, 2);

    await handleWhatsAppSendAction(sb, admin, { action: 'resume', conversationId: id });
    await tap('w.tap.resumed');
    assert.equal(meta.sent.length, 3);
    assert.equal((await status()).step, 'step2');

    // Stopped or completed chats are not reopened as "paused"
    for (const closed of ['completed', 'stopped']) {
      await db.query(`UPDATE public.whatsapp_conversations SET automation_status = $1`, [closed]);
      await handleWhatsAppSendAction(sb, admin, { action: 'send_reply', conversationId: id, textBody: 'Follow up' });
      assert.equal((await status()).automation_status, closed);
    }

    // A rejected reply does not pause; an uncertain one does
    await db.exec(`UPDATE public.whatsapp_conversations SET automation_status = 'active'`);
    globalThis.fetch = async () => new Response(JSON.stringify({ error: { message: 'bad' } }), { status: 400 });
    await handleWhatsAppSendAction(sb, admin, { action: 'send_reply', conversationId: id, textBody: 'Rejected' });
    assert.equal((await status()).automation_status, 'active');
    globalThis.fetch = async () => { throw new Error('timeout'); };
    await handleWhatsAppSendAction(sb, admin, { action: 'send_reply', conversationId: id, textBody: 'Unsure' });
    assert.equal((await status()).automation_status, 'paused');
  } finally {
    globalThis.fetch = prevFetch;
    if (prevToken === undefined) delete process.env.WHATSAPP_ACCESS_TOKEN;
    else process.env.WHATSAPP_ACCESS_TOKEN = prevToken;
  }
});

test('Fix 3: admin can manage calls, sales cannot, and a failed reschedule keeps the booking', async () => {
  const { db, sb } = await setupPhase5Db();
  await db.exec(`
    INSERT INTO public.leados_access_roster (email, role, assigned_salesperson) VALUES
      ('admin@example.test', 'admin', NULL), ('sales@example.test', 'sales', 'Yameen') ON CONFLICT (email) DO NOTHING;
    INSERT INTO public.leads (id, full_name, phone) VALUES ('l-c', 'Call Test', '+919800009301');
  `);
  const client = {
    ...sb,
    auth: { getUser: async (token) => ({ data: { user: { email: `${token}@example.test`, email_confirmed_at: '2026-01-01' } } }) }
  };
  const act = (who, body) => handleWhatsAppSendAction(client, { accessToken: who, role: who }, body);
  const day = (h) => new Date(Date.now() + 2 * 86400_000 + h * 3600_000).toISOString();
  const row = async (id) => (await db.query(`SELECT * FROM public.call_bookings WHERE id = $1`, [id])).rows[0];
  const lead = async () => (await db.query(`SELECT next_step_at, next_step_type FROM public.leads`)).rows[0];

  await db.exec(`INSERT INTO public.call_bookings (id, lead_id, call_owner, slot_start, slot_end, status)
    VALUES ('bk-1', 'l-c', 'Maaz', '${day(0)}', '${day(0.5)}', 'booked')`);
  await db.query(`UPDATE public.leads SET next_step_at = $1, next_step_type = 'Call with Maaz'`, [day(0)]);

  for (const body of [
    { action: 'booking_block', slotStart: day(5), slotEnd: day(6) },
    { action: 'booking_reschedule', bookingId: 'bk-1', newSlotStart: day(8), newSlotEnd: day(8.5) },
    { action: 'booking_cancel', bookingId: 'bk-1' },
    { action: 'booking_outcome', bookingId: 'bk-1', outcome: 'completed' }
  ]) {
    await assert.rejects(() => act('sales', body), (e) => e.statusCode === 403);
  }

  const { booking: block } = await act('admin', { action: 'booking_block', slotStart: day(5), slotEnd: day(6) });
  assert.equal(block.status, 'blocked');

  // Taken time and past time are refused clearly, original booking untouched
  for (const [from, to] of [[day(5), day(5.5)], [day(-100), day(-99.5)]]) {
    await assert.rejects(
      () => act('admin', { action: 'booking_reschedule', bookingId: 'bk-1', newSlotStart: from, newSlotEnd: to }),
      (e) => e.statusCode === 409 && /not available/i.test(e.message)
    );
    assert.equal((await row('bk-1')).status, 'booked');
  }

  const { booking: moved } = await act('admin', { action: 'booking_reschedule', bookingId: 'bk-1', newSlotStart: day(8), newSlotEnd: day(8.5) });
  assert.equal((await row('bk-1')).status, 'cancelled');
  assert.equal((await lead()).next_step_at.getTime(), (await row(moved.id)).slot_start.getTime());

  // An old booking can't be rescheduled or closed a second time
  await assert.rejects(() => act('admin', { action: 'booking_cancel', bookingId: 'bk-1' }), (e) => e.statusCode === 409);

  await act('admin', { action: 'booking_cancel', bookingId: moved.id });
  assert.equal((await row(moved.id)).status, 'cancelled');
  assert.equal((await lead()).next_step_at, null);

  await act('admin', { action: 'booking_cancel', bookingId: block.id }); // remove the block
  assert.equal((await row(block.id)).status, 'cancelled');

  for (const [id, outcome] of [['bk-done', 'completed'], ['bk-miss', 'missed']]) {
    await db.exec(`INSERT INTO public.call_bookings (id, call_owner, slot_start, slot_end, status)
      VALUES ('${id}', 'Maaz', '${day(id === 'bk-done' ? 10 : 12)}', '${day(id === 'bk-done' ? 10.5 : 12.5)}', 'booked')`);
    await act('admin', { action: 'booking_outcome', bookingId: id, outcome });
    assert.equal((await row(id)).status, outcome);
  }
});

test('Fix 3: the calls view lists upcoming, unmarked and blocked times in IST with names', async () => {
  const { buildCallLists, istInputToIso } = await import('../src/services/whatsappAdmin.ts');
  assert.equal(istInputToIso('2026-01-16T11:00'), '2026-01-16T05:30:00.000Z');
  assert.equal(istInputToIso(''), '');
  const at = (h) => new Date(T0 + h * 3600_000).toISOString();
  const b = (id, status, h, lead_id = 'l1') => ({ id, status, lead_id, slot_start: at(h), slot_end: at(h + 0.5) });
  const lists = buildCallLists(
    [b('later', 'booked', 30), b('soon', 'booked', 2), b('past', 'booked', -5), b('gone', 'cancelled', 3),
     b('block', 'blocked', 4, null), b('oldblock', 'blocked', -9, null), b('done', 'completed', -2)],
    [{ id: 'l1', full_name: 'Call Test' }],
    T0
  );
  assert.deepEqual(lists.upcoming.map((c) => c.id), ['soon', 'block', 'later']);
  assert.deepEqual(lists.needsOutcome.map((c) => c.id), ['past']);
  assert.equal(lists.upcoming[0].leadName, 'Call Test');
});

test('Fix 4: the form template only goes out from 10 AM to before 9 PM IST', async () => {
  const t = await setupFormDb();
  const ist = (day, h, m = 0) => istDateMinuteToUtcMs(2026, 0, day, h * 60 + m);
  const runAt = (ms) => sendPendingFormTemplates(t.sb, { nowMs: ms, sendOpts: { ...t.sendOpts, nowMs: ms } });
  await t.addLead('n-night', '+919800009401', { date_captured: new Date(ist(16, 2)).toISOString() });

  await runAt(ist(16, 2, 15));
  await runAt(ist(16, 9, 59));
  assert.equal(t.sent.length, 0);
  assert.equal(await t.conv('+919800009401'), undefined); // nothing created while waiting
  await runAt(ist(16, 10));
  await runAt(ist(16, 10, 5));
  assert.equal(t.sent.length, 1);

  await t.addLead('n-evening', '+919800009402', { date_captured: new Date(ist(16, 20)).toISOString() });
  await runAt(ist(16, 21));
  assert.equal(t.sent.length, 1);
  await runAt(ist(16, 20, 59));
  assert.equal(t.sent.length, 2);

  // Someone who writes to us while waiting gets no template
  await t.addLead('n-wrote', '+919800009403', { date_captured: new Date(ist(17, 2)).toISOString() });
  await webhook(t.sb, '919800009403', { id: 'w.8am', type: 'text', text: { body: 'Hi' } }, t.sendOpts, ist(17, 8));
  await runAt(ist(17, 10));
  assert.equal(t.sent.filter((m) => m.type === 'template' && m.to === '919800009403').length, 0);

  // Still nothing after 24 hours
  await t.addLead('n-stale', '+919800009404', { date_captured: new Date(ist(17, 21, 30)).toISOString() });
  const before = t.sent.length;
  await runAt(ist(18, 21, 45));
  await runAt(ist(19, 10));
  assert.equal(t.sent.length, before);
});

test('Fix 5: only an admin can switch the form template, and other saves leave it alone', async () => {
  const { db } = await setupPhase5Db();
  const { buildSettingsFormPatch, FORM_TEMPLATE_CONFIRM_TEXT } = await import('../src/services/whatsappAdmin.ts');
  assert.match(FORM_TEMPLATE_CONFIRM_TEXT, /approved by Meta/);
  assert.match(FORM_TEMPLATE_CONFIRM_TEXT, /paid/i);
  await db.exec(`
    INSERT INTO auth.users VALUES
      ('11111111-1111-1111-1111-111111111111', 'admin@example.test', now()),
      ('22222222-2222-2222-2222-222222222222', 'sales@example.test', now());
    INSERT INTO public.leados_access_roster (email, role, assigned_salesperson) VALUES
      ('admin@example.test', 'admin', NULL), ('sales@example.test', 'sales', 'Yameen') ON CONFLICT (email) DO NOTHING;
    UPDATE public.whatsapp_settings SET automation_enabled = true;
  `);
  const settings = async () => (await db.query(`SELECT * FROM public.whatsapp_settings`)).rows[0];
  assert.equal((await settings()).form_template_enabled, false);
  const updateAs = async (uid, patch) => {
    const keys = Object.keys(patch);
    await db.exec(`SELECT set_config('request.jwt.claim.sub', '${uid}', false); SET ROLE authenticated;`);
    try {
      return (await db.query(
        `UPDATE public.whatsapp_settings SET ${keys.map((k, i) => `${k} = $${i + 1}`).join(', ')} WHERE id = 'default' RETURNING id`,
        Object.values(patch)
      )).rows.length;
    } finally {
      await db.exec(`RESET ROLE`);
    }
  };
  const admin = '11111111-1111-1111-1111-111111111111';
  const sales = '22222222-2222-2222-2222-222222222222';

  assert.equal(await updateAs(sales, { form_template_enabled: true }), 0);
  assert.equal(await updateAs(admin, { form_template_enabled: true }), 1);
  const on = await settings();
  assert.ok(on.form_template_enabled && on.form_template_enabled_at);

  const patch = buildSettingsFormPatch({ ...on, curriculum_link: 'https://example.test/c' }, '+919800009500');
  assert.ok(!('form_template_enabled' in patch) && !('form_template_enabled_at' in patch));
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(await updateAs(admin, patch), 1);
  const after = await settings();
  assert.equal(after.form_template_enabled, true);
  assert.equal(after.form_template_enabled_at.getTime(), on.form_template_enabled_at.getTime());

  assert.equal(await updateAs(admin, { form_template_enabled: false }), 1);
  assert.equal((await settings()).form_template_enabled, false);

  const screen = fs.readFileSync('src/components/WhatsAppAdminSettings.tsx', 'utf8');
  assert.match(screen, /form_template_enabled/);
  assert.match(screen, /form_template_name/);
});

test("Fix 6: a 'Stop promotions' button tap opts out; a sentence with 'stop' does not", async () => {
  const { db, sb } = await setupPhase5Db();
  await db.exec(`UPDATE public.whatsapp_settings SET automation_enabled = true, test_mode = false`);
  const meta = fakeMeta();
  const optedOut = async (phone) =>
    (await db.query(`SELECT opted_out FROM public.whatsapp_conversations WHERE phone = $1`, [phone])).rows[0].opted_out;
  const button = (id, text) => ({ id, type: 'button', button: { text, payload: text } });

  await webhook(sb, '919800009601', button('w.stop', '  STOP   Promotions '), meta.sendOpts, T0);
  assert.equal(await optedOut('+919800009601'), true);
  assert.equal(meta.sent.length, 1); // only the existing opt-out confirmation
  await webhook(sb, '919800009601', { id: 'w.after', type: 'text', text: { body: 'Hello' } }, meta.sendOpts, T0 + 60_000);
  assert.equal(meta.sent.length, 1);

  const sentence = "Please don't stop the program updates";
  await webhook(sb, '919800009602', { id: 'w.s1', type: 'text', text: { body: sentence } }, meta.sendOpts, T0);
  await webhook(sb, '919800009602', button('w.s2', sentence), meta.sendOpts, T0 + 60_000);
  assert.equal(await optedOut('+919800009602'), false);
});

// ---- Phase 6: gaps in the final test list -------------------------------

const textMsg = (id, body) => ({ id, type: 'text', text: { body } });
const tapMsg = (id, buttonId) => ({ id, type: 'interactive', interactive: { type: 'button_reply', button_reply: { id: buttonId, title: buttonId } } });
const listMsg = (id, rowId) => ({ id, type: 'interactive', interactive: { type: 'list_reply', list_reply: { id: rowId, title: rowId } } });
const rows = async (db, sql, params) => (await db.query(sql, params)).rows;

test('Phase 6: the webhook accepts a correct signature and refuses a changed body', async () => {
  const prev = [process.env.WHATSAPP_APP_SECRET, process.env.META_APP_SECRET];
  const post = async (body, signature) => {
    const res = { code: 0, status(c) { this.code = c; return this; }, json() { return this; }, send() { return this; }, setHeader() {} };
    await whatsappWebhookHandler({ method: 'POST', headers: { 'x-hub-signature-256': signature }, body }, res);
    return res.code;
  };
  const sign = (body, secret) => `sha256=${crypto.createHmac('sha256', secret).update(body).digest('hex')}`;
  try {
    const body = Buffer.from(JSON.stringify({ object: 'made-up-object' }));
    process.env.WHATSAPP_APP_SECRET = 'made-up-wa-secret';
    delete process.env.META_APP_SECRET;
    assert.equal(await post(body, sign(body, 'made-up-wa-secret')), 200);
    assert.equal(await post(Buffer.from(body.toString() + ' '), sign(body, 'made-up-wa-secret')), 401);
    assert.equal(await post(body, sign(body, 'some-other-secret')), 401);
    delete process.env.WHATSAPP_APP_SECRET;
    process.env.META_APP_SECRET = 'made-up-meta-secret';
    assert.equal(await post(body, sign(body, 'made-up-meta-secret')), 200);
  } finally {
    [['WHATSAPP_APP_SECRET', prev[0]], ['META_APP_SECRET', prev[1]]].forEach(([k, v]) => {
      if (v === undefined) delete process.env[k]; else process.env[k] = v;
    });
  }
});

test('Phase 6: all nine answer combinations go to the right next step', async () => {
  const { db, sb } = await setupPhase5Db();
  await db.exec(`UPDATE public.whatsapp_settings SET automation_enabled = true, test_mode = false`);
  const meta = fakeMeta();
  let n = 0;
  for (const [when, whenLabel] of [['this_month', 'This month'], ['1_3_months', 'In 1–3 months'], ['just_exploring', 'Just exploring']]) {
    for (const [pay, payLabel] of [['full', 'Pay in full'], ['installments', 'Pay in installments'], ['not_budget', 'Not in my budget']]) {
      n += 1;
      const from = `91980000920${n}`;
      await webhook(sb, from, textMsg(`m${n}.a`, 'Hi'), meta.sendOpts, T0);
      await webhook(sb, from, tapMsg(`m${n}.b`, `step1:${when}`), meta.sendOpts, T0 + 20_000);
      await webhook(sb, from, tapMsg(`m${n}.c`, `step2:${pay}`), meta.sendOpts, T0 + 40_000);
      const ready = when !== 'just_exploring' && pay !== 'not_budget';
      const [conv] = await rows(db, `SELECT step, answers, lead_id FROM public.whatsapp_conversations WHERE phone = $1`, [`+${from}`]);
      assert.equal(conv.step, ready ? 'step3a' : 'step3b', `${whenLabel} + ${payLabel}`);
      assert.equal(meta.sent.at(-1).interactive.type, ready ? 'list' : 'button');
      const [lead] = await rows(db, `SELECT bant_timeline, bant_budget, crm_stage FROM public.leads WHERE id = $1`, [conv.lead_id]);
      assert.deepEqual(lead, { bant_timeline: whenLabel, bant_budget: payLabel, crm_stage: 'New Lead' });
    }
  }
});

test('Phase 6: the last call slot of the day is 9:30 PM IST', async () => {
  const { sb } = await setupPhase5Db();
  const settings = (await sb.from('whatsapp_settings').select('*').eq('id', 'default').single()).data;
  const slots = await generateFreeSlots(sb, settings, T0);
  const day = slots.filter((s) => s.dateKey === '2026-01-16');
  assert.equal(day[0].timeLabel, '10:00 AM');
  assert.equal(day.at(-1).timeLabel, '9:30 PM');
  assert.equal(day.length, 24);
});

test('Phase 6: main switch off saves messages and sends nothing, including from the tick', async () => {
  const { db, sb } = await setupPhase5Db();
  const meta = fakeMeta();
  await db.exec(`UPDATE public.whatsapp_settings SET form_template_enabled = true`);
  await webhook(sb, '919800009301', textMsg('off.1', 'Hi'), meta.sendOpts, T0);
  await webhook(sb, '919800009302', textMsg('off.2', 'STOP'), meta.sendOpts, T0);
  await db.exec(`UPDATE public.whatsapp_conversations SET step = 'step1', last_auto_message_at = '${new Date(T0).toISOString()}' WHERE phone = '+919800009301'`);
  await runWhatsAppTick(sb, { nowMs: T0 + 5 * 3600_000, sendOpts: meta.sendOpts });
  assert.equal(meta.sent.length, 0);
  assert.equal((await rows(db, `SELECT id FROM public.whatsapp_messages WHERE direction = 'inbound'`)).length, 2);
});

test('Phase 6: test mode sends nothing at all to a number that is not listed', async () => {
  const { db, sb } = await setupPhase5Db();
  const meta = fakeMeta();
  await db.exec(`UPDATE public.whatsapp_settings SET automation_enabled = true, test_mode = true, test_numbers = ARRAY['+919800009999']`);
  await webhook(sb, '919800009401', textMsg('tm.1', 'Hi'), meta.sendOpts, T0);
  await webhook(sb, '919800009402', textMsg('tm.2', 'STOP'), meta.sendOpts, T0);
  await db.exec(`UPDATE public.whatsapp_conversations SET step = 'step1', automation_status = 'active', last_auto_message_at = '${new Date(T0).toISOString()}' WHERE phone = '+919800009401'`);
  await runWhatsAppTick(sb, { nowMs: T0 + 5 * 3600_000, sendOpts: meta.sendOpts });
  assert.equal(meta.sent.length, 0);
});

test('Phase 6: a signed-out visitor cannot read any WhatsApp table', async () => {
  const { db } = await setupPhase5Db();
  for (const table of ['whatsapp_conversations', 'whatsapp_messages', 'whatsapp_settings', 'whatsapp_exclusions', 'whatsapp_events', 'call_bookings']) {
    await db.exec('BEGIN; SET LOCAL ROLE anon;');
    await assert.rejects(() => db.query(`SELECT * FROM public.${table}`), /permission denied/, table);
    await db.exec('ROLLBACK;');
  }
});

// Chat, lead card data, next step and sheet row after a completed booking
async function assertBooked({ db, sb }, phone, outbound) {
  const [conv] = await rows(db, `SELECT * FROM public.whatsapp_conversations WHERE phone = $1`, [phone]);
  assert.equal(conv.step, 'booked');
  assert.equal(conv.automation_status, 'completed');
  const chat = await rows(db, `SELECT direction, sender_kind, delivery_status, lead_id FROM public.whatsapp_messages WHERE conversation_id = $1`, [conv.id]);
  const sent = chat.filter((m) => m.direction === 'outbound');
  assert.equal(sent.length, outbound);
  assert.ok(sent.every((m) => m.sender_kind === 'automation' && m.delivery_status === 'sent' && m.lead_id === conv.lead_id));
  const [booking] = await rows(db, `SELECT * FROM public.call_bookings WHERE conversation_id = $1`, [conv.id]);
  assert.equal(booking.status, 'booked');
  assert.equal(booking.lead_id, conv.lead_id);
  const [lead] = await rows(db, `SELECT * FROM public.leads WHERE id = $1`, [conv.lead_id]);
  assert.equal(lead.next_step_type, 'Call with Maaz');
  assert.equal(lead.next_step_at.getTime(), booking.slot_start.getTime());
  assert.equal(lead.journey_whatsapp_count || 0, 0);
  assert.equal(lead.crm_stage, 'New Lead');
  const row = (await exportWhatsAppLeadsForSheet(sb)).rows.find((r) => r.leadId === lead.id);
  assert.equal(row.phone, phone);
  assert.equal(row.startTime, 'This month');
  assert.equal(row.paymentChoice, 'Pay in full');
  assert.equal(row.status, 'booked');
  assert.match(row.callSlotIst, /IST$/);
}

test('Phase 6 full run: "Hi" to a booked call', async () => {
  const ctx = await setupPhase5Db();
  await ctx.db.exec(`UPDATE public.whatsapp_settings SET automation_enabled = true, test_mode = false`);
  const meta = fakeMeta();
  const say = (m, at) => webhook(ctx.sb, '919800009501', m, meta.sendOpts, T0 + at);
  await say(textMsg('r.1', 'Hi'), 0);
  await say(tapMsg('r.2', 'step1:this_month'), 20_000);
  await say(tapMsg('r.3', 'step2:full'), 40_000);
  await say(listMsg('r.4', meta.sent.at(-1).interactive.action.sections[0].rows[0].id), 60_000);
  assert.equal(bookedTexts(meta.sent).length, 1);
  await assertBooked(ctx, '+919800009501', 4);
});

test('Phase 6 full run: silent form lead, template, button tap, booked call', async () => {
  const f = await setupFormDb();
  await f.addLead('l-run', '+919800009601');
  assert.equal((await f.run()).sent, 1);
  assert.equal(f.sent[0].type, 'template');
  await f.tap('919800009601', { payload: 'step1:this_month', text: 'This month' }, 'r2.1');
  await webhook(f.sb, '919800009601', tapMsg('r2.2', 'step2:full'), f.sendOpts, f.nowMs + 60_000);
  await webhook(f.sb, '919800009601', listMsg('r2.3', f.sent.at(-1).interactive.action.sections[0].rows[0].id), f.sendOpts, f.nowMs + 90_000);
  assert.equal(bookedTexts(f.sent).length, 1);
  await assertBooked(f, '+919800009601', 4);
});
