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
  { tabIds = '1', extraSheets = [], initialTimeMs = Date.UTC(2026, 11, 24, 3, 0, 0) } = {}
) {
  const rows = initialRows.map((r) => [...r]);
  const apiCalls = [];
  const logs = [];
  let nowMs = initialTimeMs;
  const propsStore = new Map([
    ['LEADOS_API_URL', 'https://mock.leados/api/integrations/sheet-leads'],
    ['LEADOS_API_KEY', 'test-key'],
    ['LEADOS_SHEET_TAB_IDS', tabIds]
  ]);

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

  function makeSheet(id, name, sheetRows) {
    return {
      getSheetId: () => id,
      getName: () => name,
      getLastColumn: () => sheetRows[0].length,
      getDataRange: () => ({
        getValues: () => sheetRows.map((r) => [...r])
      }),
      getRange: (row, col, numRows = 1, numCols = 1) => ({
        getValues: () =>
          sheetRows.slice(row - 1, row - 1 + numRows).map((r) => r.slice(col - 1, col - 1 + numCols)),
        setValue: (val) => {
          while (sheetRows[row - 1].length < col) sheetRows[row - 1].push('');
          sheetRows[row - 1][col - 1] = val;
        }
      })
    };
  }

  const primarySheet = makeSheet(1, 'Leads', rows);
  const allSheets = [primarySheet, ...extraSheets.map((s) => makeSheet(s.id, s.name, s.rows))];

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
        getProperty: (k) => propsStore.get(k) ?? '',
        setProperty: (k, v) => propsStore.set(k, String(v)),
        deleteProperty: (k) => propsStore.delete(k)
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
        getSheets: () => allSheets,
        getActiveSheet: () => primarySheet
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

function make40Rows() {
  const initialRows = [['Full Name', 'Phone', 'Email', 'LeadOS Sync Status', 'LeadOS Synced At']];
  for (let i = 1; i <= 40; i++) {
    initialRows.push([
      `Lead ${i}`,
      `98765400${String(i).padStart(2, '0')}`,
      `lead${i}@example.com`,
      '',
      ''
    ]);
  }
  return initialRows;
}

test('Item 1: 40 new rows where any request containing row 2 returns 500 -> other 39 sync, row 2 goes into retry', () => {
  const { sandbox, rows } = createMockAppsScriptEnv(make40Rows(), (batch) => {
    if (batch.some((r) => r.rowId === 2)) {
      return { code: 500, body: 'Bad row 2' };
    }
    return {
      code: 200,
      body: {
        successCount: batch.length,
        results: batch.map((r) => ({ rowId: r.rowId, status: 'Synced' }))
      }
    };
  });

  sandbox.syncLeadsToLeadOS();
  sandbox.syncLeadsToLeadOS();

  assert.match(rows[1][3], /^Error \[1\/16 @ /);
  for (let r = 2; r <= 40; r++) {
    assert.equal(rows[r][3], 'Synced');
  }
});

test('Item 1: 40 new rows where any request with >20 rows returns 504 -> all 40 sync', () => {
  const { sandbox, rows } = createMockAppsScriptEnv(make40Rows(), (batch) => {
    if (batch.length > 20) {
      return { code: 504, body: 'Gateway Timeout' };
    }
    return {
      code: 200,
      body: {
        successCount: batch.length,
        results: batch.map((r) => ({ rowId: r.rowId, status: 'Synced' }))
      }
    };
  });

  sandbox.syncLeadsToLeadOS();
  sandbox.syncLeadsToLeadOS();

  for (let r = 1; r <= 40; r++) {
    assert.equal(rows[r][3], 'Synced');
  }
});

test('Item 1: first 3 rows always fail (500) -> cursor advances and the other 37 still sync', () => {
  const { sandbox, rows } = createMockAppsScriptEnv(make40Rows(), (batch) => {
    if (batch.some((r) => r.rowId === 2 || r.rowId === 3 || r.rowId === 4)) {
      return { code: 500, body: 'Permanent bad first 3 rows' };
    }
    return {
      code: 200,
      body: {
        successCount: batch.length,
        results: batch.map((r) => ({ rowId: r.rowId, status: 'Synced' }))
      }
    };
  });

  // Run 1 hits rows 2,3,4 -> outage abort + cursor=5
  // Run 2 syncs 5..34 (30 rows) & clears cursor
  // Run 3 hits 2,3,4 again -> outage abort + cursor=35
  // Run 4 starts at 35 -> single-row fallback syncs 35..41 & marks 2,3,4 as Error [1/16]
  sandbox.syncLeadsToLeadOS();
  sandbox.syncLeadsToLeadOS();
  sandbox.syncLeadsToLeadOS();
  sandbox.syncLeadsToLeadOS();

  assert.match(rows[1][3], /^Error \[1\/16 @ /);
  assert.match(rows[2][3], /^Error \[1\/16 @ /);
  assert.match(rows[3][3], /^Error \[1\/16 @ /);
  for (let r = 4; r <= 40; r++) {
    assert.equal(rows[r][3], 'Synced');
  }
});

test('Item 1: full outage of 10 minutes and of 24 hours -> no row counted, all sync afterwards', () => {
  for (const outageMinutes of [10, 24 * 60]) {
    let outage = true;
    const initialRows = [
      ['Full Name', 'Phone', 'Email', 'LeadOS Sync Status', 'LeadOS Synced At'],
      ['Lead 1', '9876500001', 'a@example.com', '', ''],
      ['Lead 2', '9876500002', 'b@example.com', '', ''],
      ['Lead 3', '9876500003', 'c@example.com', '', ''],
      ['Lead 4', '9876500004', 'd@example.com', '', '']
    ];
    const { sandbox, rows, advanceMinutes } = createMockAppsScriptEnv(initialRows, (batch) => {
      if (outage) return { code: 503, body: 'Outage' };
      return {
        code: 200,
        body: {
          successCount: batch.length,
          results: batch.map((r) => ({ rowId: r.rowId, status: 'Synced' }))
        }
      };
    });

    const stepMinutes = outageMinutes <= 10 ? 1 : 60;
    const steps = outageMinutes / stepMinutes;
    for (let i = 0; i < steps; i++) {
      sandbox.syncLeadsToLeadOS();
      advanceMinutes(stepMinutes);
    }

    for (let r = 1; r <= 4; r++) {
      assert.equal(rows[r][3], '', `Outage (${outageMinutes}m) must not count against row ${r + 1}`);
    }

    outage = false;
    sandbox.syncLeadsToLeadOS();
    for (let r = 1; r <= 4; r++) {
      assert.equal(rows[r][3], 'Synced');
    }
  }
});

test('Item 1: fetch throwing an exception does not corrupt rows and recovers when network returns', () => {
  let throwNet = true;
  const initialRows = [
    ['Full Name', 'Phone', 'Email', 'LeadOS Sync Status', 'LeadOS Synced At'],
    ['Net Lead 1', '9876511111', 'n1@example.com', '', ''],
    ['Net Lead 2', '9876511112', 'n2@example.com', '', ''],
    ['Net Lead 3', '9876511113', 'n3@example.com', '', '']
  ];
  const { sandbox, rows } = createMockAppsScriptEnv(initialRows, (batch) => {
    if (throwNet) {
      throw new Error('DNS resolution failed');
    }
    return {
      code: 200,
      body: {
        successCount: batch.length,
        results: batch.map((r) => ({ rowId: r.rowId, status: 'Synced' }))
      }
    };
  });

  sandbox.syncLeadsToLeadOS();
  assert.equal(rows[1][3], '');
  assert.equal(rows[2][3], '');
  assert.equal(rows[3][3], '');

  throwNet = false;
  sandbox.syncLeadsToLeadOS();
  assert.equal(rows[1][3], 'Synced');
  assert.equal(rows[2][3], 'Synced');
  assert.equal(rows[3][3], 'Synced');
});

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

test('Item 2: previewLeadOSSync with no LEADOS_SHEET_TAB_IDS lists every tab name and ID without sending or changing anything', () => {
  const initialRows = [
    ['Full Name', 'Phone', 'Email', 'LeadOS Sync Status', 'LeadOS Synced At'],
    ['Preview Lead', '9876543219', 'prev@example.com', '', '']
  ];
  const extraSheets = [
    {
      id: 4242,
      name: 'WhatsApp leads',
      rows: [
        ['Lead ID', 'Name', 'Phone'],
        ['lead-1', 'Sample', '9876500000']
      ]
    }
  ];

  const env = createMockAppsScriptEnv(initialRows, () => ({ results: [] }), {
    tabIds: '',
    extraSheets
  });

  // syncLeadsToLeadOS must still stop
  assert.throws(() => env.sandbox.syncLeadsToLeadOS(), /LEADOS_SHEET_TAB_IDS is required/);
  assert.equal(env.apiCalls.length, 0);

  // previewLeadOSSync lists every tab's name and ID without sending or changing anything
  const preview = env.sandbox.previewLeadOSSync();
  assert.equal(env.apiCalls.length, 0);
  assert.equal(preview.length, 2);
  assert.deepStrictEqual(
    JSON.parse(JSON.stringify(preview.map((p) => ({ name: p.name, id: p.id })))),
    [
      { name: 'Leads', id: '1' },
      { name: 'WhatsApp leads', id: '4242' }
    ]
  );
  assert.equal(env.rows[1][3], '');
  assert.ok(env.logs.some((l) => l.includes('Leads') && l.includes('1')));
  assert.ok(env.logs.some((l) => l.includes('WhatsApp leads') && l.includes('4242')));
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
