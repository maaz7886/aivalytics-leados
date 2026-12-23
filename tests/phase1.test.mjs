import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import path from 'node:path';
import {
  buildDuplicateReviewId,
  recordDuplicateLeadReview
} from '../api/_lib/metaLeadService.js';
import {
  AI_PM_PROGRAM_FEE,
  calculateAiPmCommission,
  summarizeRecordedRevenue
} from '../src/utils/offeringTemplates.ts';

function createMockAppsScriptEnv(
  initialRows,
  apiHandler,
  { tabIds = '1', initialTimeMs = Date.UTC(2026, 11, 24, 3, 0, 0) } = {}
) {
  const rows = initialRows.map((r) => [...r]);
  const apiCalls = [];
  const logs = [];
  let nowMs = initialTimeMs;

  const RealDate = Date;
  class FakeDate extends RealDate {
    constructor(...args) {
      if (args.length === 0) super(nowMs);
      else super(...args);
    }
    static now() {
      return nowMs;
    }
  }

  const mockSheet = {
    getSheetId: () => 1,
    getName: () => 'Leads',
    getLastColumn: () => rows[0].length,
    getDataRange: () => ({
      getValues: () => rows.map((r) => [...r])
    }),
    getRange: (row, col, numRows = 1, numCols = 1) => ({
      getValues: () =>
        rows.slice(row - 1, row - 1 + numRows).map((r) => r.slice(col - 1, col - 1 + numCols)),
      setValue: (val) => {
        while (rows[row - 1].length < col) rows[row - 1].push('');
        rows[row - 1][col - 1] = val;
      }
    })
  };

  const sandbox = {
    console,
    Date: FakeDate,
    Object,
    String,
    Number,
    Array,
    Math,
    JSON,
    parseInt,
    isNaN,
    PropertiesService: {
      getScriptProperties: () => ({
        getProperty: (k) => {
          if (k === 'LEADOS_API_URL') return 'https://mock.leados/api/integrations/sheet-leads';
          if (k === 'LEADOS_API_KEY') return 'test-key';
          if (k === 'LEADOS_SHEET_TAB_IDS') return tabIds;
          return '';
        },
        setProperty: () => {}
      })
    },
    LockService: {
      getScriptLock: () => ({
        tryLock: () => true,
        releaseLock: () => {}
      })
    },
    SpreadsheetApp: {
      getActiveSpreadsheet: () => ({
        getSheets: () => [mockSheet],
        getActiveSheet: () => mockSheet
      })
    },
    UrlFetchApp: {
      fetch: (_url, opts) => {
        const body = JSON.parse(opts.payload);
        apiCalls.push(body);
        const res = apiHandler(body, apiCalls.length);
        const code = res.code ?? 200;
        const payload = res.body ?? res;
        return {
          getResponseCode: () => code,
          getContentText: () => (typeof payload === 'string' ? payload : JSON.stringify(payload))
        };
      }
    },
    Utilities: {
      formatDate: () => '2026-12-24 10:00:00'
    },
    Session: {
      getScriptTimeZone: () => 'Asia/Kolkata'
    },
    Logger: {
      log: (msg) => logs.push(String(msg))
    }
  };

  const code = fs.readFileSync(path.resolve('google-apps-script/Code.gs'), 'utf8');
  vm.runInNewContext(code, sandbox);
  return {
    sandbox,
    rows,
    apiCalls,
    logs,
    advanceMinutes: (mins) => {
      nowMs += mins * 60 * 1000;
    }
  };
}

test('Item 1: Code.gs marks DuplicateReview as "Duplicate - in review" and skips on subsequent runs', () => {
  const initialRows = [
    ['Full Name', 'Phone', 'Email', 'LeadOS Sync Status', 'LeadOS Synced At'],
    ['Test Lead 1', '9876543210', 'dup1@example.com', '', '']
  ];

  const { sandbox, rows, apiCalls } = createMockAppsScriptEnv(initialRows, (batch) => ({
    successCount: 1,
    results: batch.map((r) => ({ rowId: r.rowId, status: 'DuplicateReview' }))
  }));

  sandbox.syncLeadsToLeadOS();
  assert.equal(apiCalls.length, 1);
  assert.equal(rows[1][3], 'Duplicate - in review');
  assert.equal(rows[1][4], '2026-12-24 10:00:00');

  sandbox.syncLeadsToLeadOS();
  assert.equal(apiCalls.length, 1);
});

test('Item 1: 10-minute outage (10x HTTP 500) does not count against rows, and recovery syncs every lead', () => {
  const initialRows = [
    ['Full Name', 'Phone', 'Email', 'LeadOS Sync Status', 'LeadOS Synced At'],
    ['Outage Lead 1', '9876500001', 'out1@example.com', '', ''],
    ['Outage Lead 2', '9876500002', 'out2@example.com', '', '']
  ];

  let outageActive = true;
  const { sandbox, rows, advanceMinutes } = createMockAppsScriptEnv(initialRows, (batch) => {
    if (outageActive) {
      return { code: 503, body: 'Database unavailable' };
    }
    return {
      code: 200,
      body: {
        successCount: batch.length,
        results: batch.map((r) => ({ rowId: r.rowId, status: 'Synced' }))
      }
    };
  });

  // Simulate 10 consecutive 1-minute triggers during outage
  for (let i = 0; i < 10; i++) {
    sandbox.syncLeadsToLeadOS();
    advanceMinutes(1);
  }
  // Status must still be blank (outage never counted against individual rows)
  assert.equal(rows[1][3], '');
  assert.equal(rows[2][3], '');

  // Recover and run
  outageActive = false;
  sandbox.syncLeadsToLeadOS();
  assert.equal(rows[1][3], 'Synced');
  assert.equal(rows[2][3], 'Synced');
});

test('Item 1: failing rows do not block new rows, and longest-waiting retries rotate fairly', () => {
  const initialRows = [['Full Name', 'Phone', 'Email', 'LeadOS Sync Status', 'LeadOS Synced At']];
  for (let i = 1; i <= 35; i++) {
    // Rows 2..36 already failed once at staggered times (row 2 oldest, row 36 newest)
    const ts = new Date(Date.UTC(2026, 11, 24, 1, 0, 0) + i * 1000).toISOString();
    initialRows.push([
      `Failing Lead ${i}`,
      `90000000${String(i).padStart(2, '0')}`,
      `fail${i}@example.com`,
      `Error [1/16 @ ${ts}]: row error`,
      ''
    ]);
  }
  initialRows.push(['Fresh Lead A', '9999988881', 'fresha@example.com', '', '']);
  initialRows.push(['Fresh Lead B', '9999988882', 'freshb@example.com', '', '']);

  const { sandbox, rows, apiCalls } = createMockAppsScriptEnv(initialRows, (batch) => ({
    successCount: 2,
    results: batch.map((r) =>
      r.email.startsWith('fresh')
        ? { rowId: r.rowId, status: 'Synced' }
        : { rowId: r.rowId, status: 'Error', error: 'still bad' }
    )
  }));

  sandbox.syncLeadsToLeadOS();
  assert.equal(apiCalls.length, 1);
  const sentEmails = apiCalls[0].map((r) => r.email);
  // Both fresh leads synced despite 35 failing rows ahead of them
  assert.ok(sentEmails.includes('fresha@example.com'));
  assert.ok(sentEmails.includes('freshb@example.com'));
  assert.equal(rows[36][3], 'Synced');
  assert.equal(rows[37][3], 'Synced');
  // First 28 oldest-waiting failing rows got retried (leaving 7), and next run will pick those 7 first
  assert.ok(sentEmails.includes('fail1@example.com'));
  assert.equal(sentEmails.includes('fail35@example.com'), false);
});

test('Item 1: permanently bad row ends as "Needs attention" after 16 attempts', () => {
  const ts = new Date(Date.UTC(2026, 11, 20, 0, 0, 0)).toISOString();
  const initialRows = [
    ['Full Name', 'Phone', 'Email', 'LeadOS Sync Status', 'LeadOS Synced At'],
    ['Bad Lead', '9999900000', 'bad@example.com', `Error [15/16 @ ${ts}]: invalid payload`, '']
  ];

  const { sandbox, rows } = createMockAppsScriptEnv(initialRows, (batch) => ({
    successCount: 0,
    results: batch.map((r) => ({ rowId: r.rowId, status: 'Error', error: 'invalid payload' }))
  }));

  sandbox.syncLeadsToLeadOS();
  assert.equal(rows[1][3], 'Needs attention: invalid payload');
});

test('Item 2: missing LEADOS_SHEET_TAB_IDS stops without sending, and previewLeadOSSync is read-only', () => {
  const initialRows = [
    ['Full Name', 'Phone', 'Email', 'LeadOS Sync Status', 'LeadOS Synced At'],
    ['Preview Lead', '9876543219', 'prev@example.com', '', '']
  ];

  const missingEnv = createMockAppsScriptEnv(initialRows, () => ({ results: [] }), { tabIds: '' });
  assert.throws(() => missingEnv.sandbox.syncLeadsToLeadOS(), /LEADOS_SHEET_TAB_IDS is required/);
  assert.equal(missingEnv.apiCalls.length, 0);

  const previewEnv = createMockAppsScriptEnv(initialRows, () => ({ results: [] }), { tabIds: '1' });
  const preview = previewEnv.sandbox.previewLeadOSSync();
  assert.equal(previewEnv.apiCalls.length, 0);
  assert.equal(preview.length, 1);
  assert.equal(preview[0].name, 'Leads');
  assert.equal(preview[0].id, '1');
  assert.equal(preview[0].wouldSendNow, 1);
  assert.equal(previewEnv.rows[1][3], '');
});

function createMockSupabase({ failReviewInsert = false, initialReviews = [] } = {}) {
  const reviews = new Map(initialReviews.map((r) => [r.id, { ...r }]));
  const notifications = [];

  return {
    reviews,
    notifications,
    from: (table) => {
      if (table === 'leads') {
        return {
          select: () => ({
            or: () => ({
              limit: async () => ({ data: [{ id: 'lead-1' }, { id: 'lead-2' }], error: null })
            })
          })
        };
      }
      if (table === 'duplicate_lead_reviews') {
        return {
          select: () => ({
            eq: (_col, val) => ({
              maybeSingle: async () => ({ data: reviews.get(val) || null, error: null })
            })
          }),
          insert: async (row) => {
            if (failReviewInsert) {
              return { error: { code: '42501', message: 'permission denied for duplicate_lead_reviews' } };
            }
            if (reviews.has(row.id)) {
              return { error: { code: '23505', message: 'duplicate key value violates unique constraint' } };
            }
            reviews.set(row.id, { ...row });
            return { error: null };
          }
        };
      }
      if (table === 'notifications') {
        return {
          insert: async (row) => {
            notifications.push(row);
            return { error: null };
          }
        };
      }
      throw new Error(`Unexpected table: ${table}`);
    }
  };
}

test('Item 2 & 3: same duplicate sent twice creates one review and one notification (using content, no type)', async () => {
  const sb = createMockSupabase();
  const payload = {
    meta_lead_id: 'l:123456789',
    full_name: 'Test Candidate',
    email: 'cand@example.com',
    phone: '+919876543210',
    form_id: '31093985700191503'
  };

  const first = await recordDuplicateLeadReview(sb, { source: 'meta_lead_ads', row: payload });
  const second = await recordDuplicateLeadReview(sb, { source: 'meta_lead_ads', row: payload });

  assert.equal(first.reviewId, 'dup-meta-123456789');
  assert.equal(first.alreadyRecorded, false);
  assert.equal(second.alreadyRecorded, true);
  assert.equal(sb.reviews.size, 1);
  assert.equal(sb.notifications.length, 1);
  assert.ok(typeof sb.notifications[0].content === 'string' && sb.notifications[0].content.length > 0);
  assert.equal('type' in sb.notifications[0], false);
  assert.equal('message' in sb.notifications[0], false);
});

test('Item 2: resolved review is not reopened on repeat duplicate submission', async () => {
  const reviewId = buildDuplicateReviewId('google_sheet', {
    phone: '+91 98765 43210',
    email: 'resolved@example.com'
  });
  const sb = createMockSupabase({
    initialReviews: [{ id: reviewId, status: 'resolved', matched_lead_ids: ['lead-1', 'lead-2'] }]
  });

  const res = await recordDuplicateLeadReview(sb, {
    source: 'google_sheet',
    row: { phone: '9876543210', email: 'resolved@example.com', full_name: 'Resolved Lead' }
  });

  assert.equal(res.alreadyRecorded, true);
  assert.equal(sb.reviews.get(reviewId).status, 'resolved');
  assert.equal(sb.notifications.length, 0);
});

test('Item 3: failed duplicate_lead_reviews save throws an error instead of returning success', async () => {
  const sb = createMockSupabase({ failReviewInsert: true });

  await assert.rejects(
    () =>
      recordDuplicateLeadReview(sb, {
        source: 'meta_lead_ads',
        row: { meta_lead_id: '999888', full_name: 'Fail Lead' }
      }),
    /Failed to save duplicate_lead_reviews/
  );
});

test('Item 4: revenue counts only recorded payments, tracks missing amounts, and Payouts ignores new fee on past enrollments', () => {
  assert.equal(AI_PM_PROGRAM_FEE, 68999);

  const leads = [
    { crmStage: 'Converted', paymentStatus: 'Paid', amountPaid: 35000 },
    { crmStage: 'Converted', paymentStatus: 'Paid', amountPaid: 0 },
    { crmStage: 'Converted', paymentStatus: 'Paid', amountPaid: undefined },
    { crmStage: 'New Lead', paymentStatus: 'Unpaid', amountPaid: 0 }
  ];

  const rev = summarizeRecordedRevenue(leads);
  assert.equal(rev.totalRecorded, 35000);
  assert.equal(rev.recordedCount, 1);
  assert.equal(rev.unrecordedEnrolledCount, 2);

  assert.equal(calculateAiPmCommission(35000), 3500);
  assert.equal(calculateAiPmCommission(0), 0);
  assert.equal(calculateAiPmCommission(undefined), 0);
});
