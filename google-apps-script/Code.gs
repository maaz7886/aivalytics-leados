/**
 * =========================================================================
 * AIValytics LeadOS — Google Sheet to LeadOS Automated Sync
 * =========================================================================
 *
 * Features:
 * - Requires explicit LEADOS_SHEET_TAB_IDS in Script Properties for syncing
 * - Read-only previewLeadOSSync() works even without LEADOS_SHEET_TAB_IDS
 * - LockService to prevent overlapping sync executions
 * - Skips "Synced", "Duplicate - in review", and "Needs attention:" rows
 * - Exponential + 6h backoff (1m, 5m, 15m, 60m, then every 6h for 3 days)
 * - Batch failures fall back to single-row sends in the same run
 * - Stops after 3 consecutive single-row failures with no success (outage mode),
 *   saving a per-tab cursor so the next run rotates past those rows
 * - Respects Apps Script 6-minute run limit and daily UrlFetch quota
 */

var DEFAULT_API_URL = 'https://aivalytics-leados.vercel.app/api/integrations/sheet-leads';

// Retry backoff in minutes: 1m, 5m, 15m, 60m, then every 6h (360m) for 3 days (12 x 6h = 72h)
var RETRY_DELAYS_MINUTES = [
  1, 5, 15, 60,
  360, 360, 360, 360,
  360, 360, 360, 360,
  360, 360, 360, 360
];
var MAX_RETRY_ATTEMPTS = RETRY_DELAYS_MINUTES.length;
var BATCH_LIMIT = 30;
var MAX_FETCHES_PER_RUN = 35;
var MAX_RUN_DURATION_MS = 240000; // 4 minutes (safely under 6-minute Apps Script limit)
var WHATSAPP_LEADS_TAB_NAME = 'WhatsApp leads';
var WHATSAPP_LEADS_HEADERS = [
  'Lead ID',
  'Name',
  'Phone',
  'Start time',
  'Payment choice',
  'Experience',
  'AI use',
  'Call slot (IST)',
  'Status',
  'Assigned to',
  'Last message at',
  'Updated at'
];

// Matches by tab name, and by header row so a renamed export tab is still excluded
function isExcludedOutboundTab_(sheet) {
  var name = String(sheet && sheet.getName ? sheet.getName() : '').trim().replace(/\s+/g, ' ').toLowerCase();
  if (name === WHATSAPP_LEADS_TAB_NAME.toLowerCase()) return true;
  try {
    if (!sheet.getLastRow() || !sheet.getLastColumn()) return false;
    var headers = sheet.getRange(1, 1, 1, sheet.getLastColumn()).getValues()[0].map(function (h) {
      return String(h).trim().toLowerCase();
    });
    return ['lead id', 'payment choice', 'call slot (ist)'].every(function (h) {
      return headers.indexOf(h) !== -1;
    });
  } catch (err) {
    return false;
  }
}

function sanitizeSheetCell_(val) {
  var str = val === null || val === undefined ? '' : String(val);
  if (/^[=+\-@\t\r]/.test(str)) {
    return "'" + str;
  }
  return str;
}

function formatSheetPhoneText_(phone) {
  var str = String(phone || '').trim();
  if (!str) return '';
  return "'" + str;
}

function getLeadOSApiKey_(props) {
  return (
    props.getProperty('LEADOS_API_KEY') ||
    props.getProperty('LEADOS_SYNC_API_KEY') ||
    ''
  ).trim();
}

function getCursorKey_(sheetId) {
  return 'LEADOS_CURSOR_' + String(sheetId);
}

function getConfiguredTabs_(spreadsheet, props) {
  var rawTabIds = (props.getProperty('LEADOS_SHEET_TAB_IDS') || '').trim();
  if (!rawTabIds) {
    throw new Error(
      'LEADOS_SHEET_TAB_IDS is required in Script Properties (comma-separated Google Sheet gid values). Sync stopped; nothing was sent.'
    );
  }

  var tabIds = rawTabIds.split(',').map(function (id) {
    return id.trim();
  }).filter(Boolean);

  if (!tabIds.length) {
    throw new Error(
      'LEADOS_SHEET_TAB_IDS is empty in Script Properties. Sync stopped; nothing was sent.'
    );
  }

  var allSheets = spreadsheet.getSheets();
  var matched = [];
  var missing = [];

  tabIds.forEach(function (targetId) {
    var found = null;
    for (var i = 0; i < allSheets.length; i++) {
      if (String(allSheets[i].getSheetId()) === targetId) {
        found = allSheets[i];
        break;
      }
    }
    if (found) {
      if (isExcludedOutboundTab_(found)) {
        Logger.log('Skipping excluded outbound tab "' + found.getName() + '" (' + targetId + ') to prevent sync loop.');
      } else {
        matched.push(found);
      }
    } else {
      missing.push(targetId);
    }
  });

  if (missing.length > 0) {
    throw new Error(
      'Configured LEADOS_SHEET_TAB_IDS not found in spreadsheet: ' + missing.join(', ')
    );
  }

  return matched;
}

function parseRetryState_(statusText) {
  var text = String(statusText || '').trim();
  if (!text) return null;

  var m = text.match(/^Error \[(\d+)\/(\d+)\s*@\s*([^\]]+)\]:\s*(.*)$/);
  if (m) {
    var attempt = parseInt(m[1], 10) || 1;
    var lastMs = Date.parse(m[3].trim());
    return {
      attempt: attempt,
      lastAttemptMs: isNaN(lastMs) ? 0 : lastMs,
      reason: m[4] || 'Failed'
    };
  }

  var legacy = text.match(/^Error(?:\s*\[\d+\/\d+\])?:\s*(.*)$/);
  if (legacy) {
    return {
      attempt: 1,
      lastAttemptMs: 0,
      reason: legacy[1] || 'Failed'
    };
  }

  return null;
}

function formatRetryStatus_(attempt, nowIso, reason) {
  if (attempt >= MAX_RETRY_ATTEMPTS) {
    return 'Needs attention: ' + (reason || 'Failed after 3 days of retries');
  }
  return 'Error [' + attempt + '/' + MAX_RETRY_ATTEMPTS + ' @ ' + nowIso + ']: ' + (reason || 'Failed');
}

function rotateByCursor_(candidates, cursorRow) {
  if (!cursorRow || cursorRow <= 1 || candidates.length <= 1) return candidates;
  var head = [];
  var tail = [];
  for (var i = 0; i < candidates.length; i++) {
    if (candidates[i].rowNumber >= cursorRow) {
      head.push(candidates[i]);
    } else {
      tail.push(candidates[i]);
    }
  }
  return head.concat(tail);
}

function collectTabCandidates_(sheet, nowMs, createMissingStatusCols, cursorRow) {
  var data = sheet.getDataRange().getValues();
  if (data.length < 2) {
    return { newCandidates: [], retryCandidates: [], statusColIdx: -1, syncedAtColIdx: -1, headers: [] };
  }

  var headers = data[0].slice();
  var statusColIdx = -1;
  var syncedAtColIdx = -1;

  for (var j = 0; j < headers.length; j++) {
    var h = String(headers[j]).trim().toLowerCase();
    if (h === 'leados sync status' || h === 'sync status' || h === 'sync_status') {
      statusColIdx = j;
    }
    if (h === 'leados synced at' || h === 'synced at' || h === 'synced_at') {
      syncedAtColIdx = j;
    }
  }

  if (createMissingStatusCols) {
    if (statusColIdx === -1) {
      statusColIdx = headers.length;
      sheet.getRange(1, statusColIdx + 1).setValue('LeadOS Sync Status');
      headers.push('LeadOS Sync Status');
    }
    if (syncedAtColIdx === -1) {
      syncedAtColIdx = headers.length;
      sheet.getRange(1, syncedAtColIdx + 1).setValue('LeadOS Synced At');
      headers.push('LeadOS Synced At');
    }
  }

  var colMap = {};
  for (var k = 0; k < headers.length; k++) {
    var headerKey = String(headers[k]).trim().toLowerCase().replace(/[\s_\-]/g, '');
    colMap[headerKey] = k;
  }

  function getVal(row, possibleNames) {
    for (var p = 0; p < possibleNames.length; p++) {
      var key = possibleNames[p].toLowerCase().replace(/[\s_\-]/g, '');
      if (colMap[key] !== undefined) {
        var val = row[colMap[key]];
        if (val !== undefined && val !== null) return String(val).trim();
      }
    }
    return '';
  }

  var newCandidates = [];
  var retryCandidates = [];

  for (var r = 1; r < data.length; r++) {
    var currentRow = data[r];
    var currentStatus = statusColIdx >= 0 ? String(currentRow[statusColIdx] || '').trim() : '';

    if (
      currentStatus === 'Synced' ||
      currentStatus === 'Duplicate - in review' ||
      currentStatus === 'Skipped - old lead' ||
      currentStatus.indexOf('Needs attention') === 0
    ) {
      continue;
    }

    var retryState = parseRetryState_(currentStatus);
    if (retryState) {
      var delayIdx = Math.min(Math.max(retryState.attempt - 1, 0), RETRY_DELAYS_MINUTES.length - 1);
      var waitMs = RETRY_DELAYS_MINUTES[delayIdx] * 60 * 1000;
      if (retryState.lastAttemptMs > 0 && nowMs - retryState.lastAttemptMs < waitMs) {
        continue;
      }
    }

    var phone = getVal(currentRow, ['phone', 'phonenumber', 'phone_number', 'mobile', 'mobilenumber', 'whatsapp', 'whatsappnumber', 'contact', 'contactnumber', 'yourphone']);
    var email = getVal(currentRow, ['email', 'emailaddress', 'email_address', 'workemail', 'work_email']);
    var firstName = getVal(currentRow, ['firstname', 'first_name']);
    var lastName = getVal(currentRow, ['lastname', 'last_name']);
    var name = getVal(currentRow, ['fullname', 'full_name', 'name', 'yourname', 'candidatename']) ||
      [firstName, lastName].filter(Boolean).join(' ').trim();

    if (!phone && !email && !name) {
      continue;
    }

    var leadPayload = {
      rowId: r + 1,
      fullName: name || 'Meta Lead Applicant',
      phone: phone,
      email: email,
      city: getVal(currentRow, ['city', 'location']),
      state: getVal(currentRow, ['state']),
      programName: getVal(currentRow, ['program', 'programname', 'targetprogram', 'programinterested', 'course']),
      metaLeadId: getVal(currentRow, ['leadid', 'metaleadid', 'id', 'meta_id']),
      formId: getVal(currentRow, ['formid', 'form_id']),
      campaignName: getVal(currentRow, ['campaign', 'campaignname', 'meta_campaign', 'campaign_name']),
      adSetName: getVal(currentRow, ['adset', 'adsetname', 'ad_set_name']),
      adName: getVal(currentRow, ['ad', 'adname', 'ad_name']),
      formName: getVal(currentRow, ['form', 'formname', 'form_name']),
      currentRole: getVal(currentRow, ['role', 'jobtitle', 'designation', 'currentrole']),
      currentCompany: getVal(currentRow, ['company', 'currentcompany', 'organization']),
      yearsOfExperience: getVal(currentRow, ['experience', 'yearsofexperience', 'workexperience', 'exp']),
      primaryGoal: getVal(currentRow, ['goal', 'primarygoal', 'maingoal', 'objective']),
      createdTime: getVal(currentRow, ['createdtime', 'date', 'timestamp', 'created_at'])
    };

    for (var c = 0; c < headers.length; c++) {
      if (c !== statusColIdx && c !== syncedAtColIdx) {
        var colName = String(headers[c] || '').trim();
        if (colName && !Object.prototype.hasOwnProperty.call(leadPayload, colName)) {
          leadPayload[colName] = currentRow[c];
        }
      }
    }

    if (retryState) {
      retryCandidates.push({
        rowNumber: r + 1,
        payload: leadPayload,
        priorAttempt: retryState.attempt,
        lastAttemptMs: retryState.lastAttemptMs,
        isRetry: true
      });
    } else {
      newCandidates.push({
        rowNumber: r + 1,
        payload: leadPayload,
        priorAttempt: 0,
        lastAttemptMs: 0,
        isRetry: false
      });
    }
  }

  newCandidates = rotateByCursor_(newCandidates, cursorRow);
  retryCandidates.sort(function (a, b) {
    if (a.lastAttemptMs !== b.lastAttemptMs) return a.lastAttemptMs - b.lastAttemptMs;
    return a.rowNumber - b.rowNumber;
  });

  return {
    newCandidates: newCandidates,
    retryCandidates: retryCandidates,
    statusColIdx: statusColIdx,
    syncedAtColIdx: syncedAtColIdx,
    headers: headers
  };
}

function postLeadPayload_(apiUrl, apiKey, payloads, fetchBudget) {
  if (fetchBudget.count >= MAX_FETCHES_PER_RUN) {
    return { ok: false, budgetExceeded: true, error: 'Per-run fetch limit reached' };
  }
  fetchBudget.count += 1;

  try {
    var response = UrlFetchApp.fetch(apiUrl, {
      method: 'post',
      contentType: 'application/json',
      headers: { 'x-api-key': apiKey },
      payload: JSON.stringify(payloads),
      muteHttpExceptions: true
    });
    var code = response.getResponseCode();
    var text = response.getContentText();
    if (code !== 200) {
      return { ok: false, code: code, error: 'HTTP ' + code };
    }
    try {
      var json = JSON.parse(text);
      return { ok: true, code: 200, json: json };
    } catch (parseErr) {
      return { ok: false, code: 200, error: 'Invalid JSON response: ' + parseErr.message };
    }
  } catch (err) {
    return { ok: false, code: 0, error: err && err.message ? err.message : 'Network fetch error' };
  }
}

function applyRowResult_(sheet, statusColIdx, syncedAtColIdx, cand, resObj, nowFormatted, nowIso) {
  var sheetRow = cand.rowNumber;
  var nextAttempt = (cand.priorAttempt || 0) + 1;

  if (resObj && resObj.status === 'Synced') {
    sheet.getRange(sheetRow, statusColIdx + 1).setValue('Synced');
    sheet.getRange(sheetRow, syncedAtColIdx + 1).setValue(nowFormatted);
    return true;
  }
  if (resObj && resObj.status === 'DuplicateReview') {
    sheet.getRange(sheetRow, statusColIdx + 1).setValue('Duplicate - in review');
    sheet.getRange(sheetRow, syncedAtColIdx + 1).setValue(nowFormatted);
    return true;
  }
  if (resObj && (resObj.status === 'Skipped - old lead' || resObj.status === 'SkippedOld')) {
    sheet.getRange(sheetRow, statusColIdx + 1).setValue('Skipped - old lead');
    sheet.getRange(sheetRow, syncedAtColIdx + 1).setValue(nowFormatted);
    return true;
  }
  if (resObj && resObj.status === 'NeedsAttention') {
    sheet.getRange(sheetRow, statusColIdx + 1).setValue(
      'Needs attention: ' + (resObj.error || 'No readable created date')
    );
    return false;
  }
  if (resObj && resObj.status === 'Error') {
    sheet.getRange(sheetRow, statusColIdx + 1).setValue(
      formatRetryStatus_(nextAttempt, nowIso, resObj.error || 'Failed')
    );
    return false;
  }
  sheet.getRange(sheetRow, statusColIdx + 1).setValue(
    formatRetryStatus_(nextAttempt, nowIso, 'No row acknowledgement from LeadOS')
  );
  return false;
}

function setupLeadOSSync() {
  var props = PropertiesService.getScriptProperties();

  if (!props.getProperty('LEADOS_API_URL')) {
    props.setProperty('LEADOS_API_URL', DEFAULT_API_URL);
  }
  if (!getLeadOSApiKey_(props)) {
    throw new Error('Set LEADOS_API_KEY (or LEADOS_SYNC_API_KEY) in Script Properties before installing the trigger.');
  }
  getConfiguredTabs_(SpreadsheetApp.getActiveSpreadsheet(), props);

  var triggers = ScriptApp.getProjectTriggers();
  for (var i = 0; i < triggers.length; i++) {
    if (triggers[i].getHandlerFunction() === 'syncLeadsToLeadOS') {
      ScriptApp.deleteTrigger(triggers[i]);
    }
  }

  ScriptApp.newTrigger('syncLeadsToLeadOS')
    .timeBased()
    .everyMinutes(1)
    .create();

  Logger.log('✓ Successfully configured LeadOS Sync trigger (every 1 minute).');
  Logger.log('✓ API Endpoint: ' + props.getProperty('LEADOS_API_URL'));
}

function configureCredentials(apiUrl, apiKey, tabIds) {
  var props = PropertiesService.getScriptProperties();
  if (apiUrl) props.setProperty('LEADOS_API_URL', apiUrl);
  if (apiKey) props.setProperty('LEADOS_API_KEY', apiKey);
  if (tabIds) props.setProperty('LEADOS_SHEET_TAB_IDS', tabIds);
  Logger.log('✓ Credentials updated successfully.');
}

/**
 * Read-only preview:
 * - When LEADOS_SHEET_TAB_IDS is set, previews those configured tabs.
 * - When LEADOS_SHEET_TAB_IDS is empty, lists every tab's name and ID and sends/changes nothing.
 */
function previewLeadOSSync() {
  var props = PropertiesService.getScriptProperties();
  var spreadsheet = SpreadsheetApp.getActiveSpreadsheet();
  var rawTabIds = (props.getProperty('LEADOS_SHEET_TAB_IDS') || '').trim();
  var sheets = rawTabIds ? getConfiguredTabs_(spreadsheet, props) : spreadsheet.getSheets();
  var nowMs = Date.now();
  var summary = [];

  if (!rawTabIds) {
    Logger.log('[Preview] LEADOS_SHEET_TAB_IDS is empty. Listing all tabs in spreadsheet (read-only):');
  }

  sheets.forEach(function (sheet) {
    if (isExcludedOutboundTab_(sheet)) {
      var excludedInfo = {
        name: sheet.getName(),
        id: String(sheet.getSheetId()),
        newRows: 0,
        readyRetryRows: 0,
        wouldSendNow: 0,
        excluded: true
      };
      summary.push(excludedInfo);
      Logger.log('[Preview] Tab "' + excludedInfo.name + '" (ID: ' + excludedInfo.id + '): EXCLUDED outbound WhatsApp leads tab (0 rows sent)');
      return;
    }
    var cursorRow = parseInt(props.getProperty(getCursorKey_(sheet.getSheetId())) || '0', 10) || 0;
    var collected = collectTabCandidates_(sheet, nowMs, false, cursorRow);
    var totalReady = collected.newCandidates.length + collected.retryCandidates.length;
    var info = {
      name: sheet.getName(),
      id: String(sheet.getSheetId()),
      newRows: collected.newCandidates.length,
      readyRetryRows: collected.retryCandidates.length,
      wouldSendNow: Math.min(BATCH_LIMIT, totalReady)
    };
    summary.push(info);
    Logger.log(
      '[Preview] Tab "' + info.name + '" (ID: ' + info.id + '): ' +
      info.wouldSendNow + ' rows would be sent (' +
      info.newRows + ' new, ' + info.readyRetryRows + ' ready retries)'
    );
  });

  return summary;
}

function testLeadOSConnection() {
  var props = PropertiesService.getScriptProperties();
  var apiUrl = props.getProperty('LEADOS_API_URL') || DEFAULT_API_URL;
  var apiKey = getLeadOSApiKey_(props);
  var healthRes = UrlFetchApp.fetch(apiUrl, { method: 'get', muteHttpExceptions: true });
  Logger.log('Health GET HTTP ' + healthRes.getResponseCode() + ': ' + healthRes.getContentText());
  if (!apiKey) {
    Logger.log('WARNING: LEADOS_API_KEY / LEADOS_SYNC_API_KEY is missing in Script Properties.');
    return;
  }
  var authRes = UrlFetchApp.fetch(apiUrl, {
    method: 'post',
    contentType: 'application/json',
    headers: { 'x-api-key': apiKey },
    payload: JSON.stringify([]),
    muteHttpExceptions: true
  });
  Logger.log('Auth POST probe HTTP ' + authRes.getResponseCode() + ' (400 = API key accepted; 401 = invalid key): ' + authRes.getContentText());
}

function syncLeadsToLeadOS() {
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(15000)) {
    Logger.log('Previous sync execution is still running. Skipping this cycle.');
    return;
  }

  try {
    var props = PropertiesService.getScriptProperties();
    var apiUrl = props.getProperty('LEADOS_API_URL') || DEFAULT_API_URL;
    var apiKey = getLeadOSApiKey_(props);
    if (!apiKey) throw new Error('Set LEADOS_API_KEY (or LEADOS_SYNC_API_KEY) in Script Properties.');

    var spreadsheet = SpreadsheetApp.getActiveSpreadsheet();
    var sheets = getConfiguredTabs_(spreadsheet, props);
    var runStartMs = Date.now();
    var fetchBudget = { count: 0 };

    for (var s = 0; s < sheets.length; s++) {
      if (Date.now() - runStartMs >= MAX_RUN_DURATION_MS || fetchBudget.count >= MAX_FETCHES_PER_RUN) {
        Logger.log('Stopping run early to stay within Apps Script time/fetch limits.');
        break;
      }
      try {
        syncLeadOSTab(sheets[s], apiUrl, apiKey, props, runStartMs, fetchBudget);
      } catch (err) {
        Logger.log('LeadOS sync failed for tab ' + sheets[s].getName() + ' (' + sheets[s].getSheetId() + '): ' + err.message);
      }
    }

    // The export runs after the import, and its failures stay in the export
    if (Date.now() - runStartMs < MAX_RUN_DURATION_MS) {
      try {
        syncWhatsAppLeadsTab_(spreadsheet, apiUrl, apiKey, props, fetchBudget);
      } catch (waErr) {
        Logger.log('WhatsApp leads tab sync failed: ' + waErr.message);
      }
    }
  } finally {
    lock.releaseLock();
  }
}

function syncWhatsAppLeadsToSheet() {
  var props = PropertiesService.getScriptProperties();
  var apiUrl = props.getProperty('LEADOS_API_URL') || DEFAULT_API_URL;
  var apiKey = getLeadOSApiKey_(props);
  if (!apiKey) throw new Error('Set LEADOS_API_KEY (or LEADOS_SYNC_API_KEY) in Script Properties.');
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(15000)) {
    Logger.log('A sync is already running. Try again in a minute.');
    return 0;
  }
  try {
    var spreadsheet = SpreadsheetApp.getActiveSpreadsheet();
    return syncWhatsAppLeadsTab_(spreadsheet, apiUrl, apiKey, props, { count: 0 });
  } finally {
    lock.releaseLock();
  }
}

function syncWhatsAppLeadsTab_(spreadsheet, apiUrl, apiKey, props, fetchBudget) {
  var budget = fetchBudget || { count: 0 };
  if (budget.count >= MAX_FETCHES_PER_RUN) return 0;

  var sheet = spreadsheet.getSheetByName(WHATSAPP_LEADS_TAB_NAME);
  // A missing or emptied tab is refilled from the start
  var since = sheet && sheet.getLastRow() > 0 ? (props.getProperty('LEADOS_WA_LEADS_CURSOR') || '').trim() : '';
  var sep = apiUrl.indexOf('?') === -1 ? '?' : '&';
  var url = apiUrl + sep + 'mode=whatsapp_leads' + (since ? '&since=' + encodeURIComponent(since) : '');

  budget.count += 1;
  var response = UrlFetchApp.fetch(url, {
    method: 'get',
    headers: { 'x-api-key': apiKey },
    muteHttpExceptions: true
  });

  if (response.getResponseCode() !== 200) {
    throw new Error('HTTP ' + response.getResponseCode() + ': ' + String(response.getContentText() || '').slice(0, 200));
  }

  var parsed = JSON.parse(response.getContentText() || '{}');
  var rows = parsed.rows || [];
  if (rows.length === 0) return 0;

  if (!sheet) {
    sheet = spreadsheet.insertSheet(WHATSAPP_LEADS_TAB_NAME);
  }

  var existingLastRow = sheet.getLastRow();
  if (existingLastRow === 0) {
    sheet.getRange(1, 1, 1, WHATSAPP_LEADS_HEADERS.length).setValues([WHATSAPP_LEADS_HEADERS]);
    existingLastRow = 1;
  } else if (String(sheet.getRange(1, 1, 1, 1).getValues()[0][0]).trim() !== WHATSAPP_LEADS_HEADERS[0]) {
    throw new Error('The "' + WHATSAPP_LEADS_TAB_NAME + '" tab has other data in it. Rename that tab; nothing was written.');
  }

  // A sheet has a fixed number of rows; add enough for any new leads first
  var neededRows = existingLastRow + rows.length;
  if (neededRows > sheet.getMaxRows()) {
    sheet.insertRowsAfter(sheet.getMaxRows(), neededRows - sheet.getMaxRows());
  }

  // Build Lead ID -> 1-based row index map for in-place updates
  var rowIndexByLeadId = {};
  if (existingLastRow > 1) {
    var idValues = sheet.getRange(2, 1, existingLastRow - 1, 1).getValues();
    for (var i = 0; i < idValues.length; i++) {
      var idStr = String(idValues[i][0] || '').trim();
      if (idStr) rowIndexByLeadId[idStr] = i + 2;
    }
  }

  var nextAppendRow = existingLastRow + 1;
  for (var r = 0; r < rows.length; r++) {
    var item = rows[r];
    var leadId = String(item.leadId || '').trim();
    if (!leadId) continue;

    var rowValues = [
      sanitizeSheetCell_(leadId),
      sanitizeSheetCell_(item.name),
      formatSheetPhoneText_(item.phone),
      sanitizeSheetCell_(item.startTime),
      sanitizeSheetCell_(item.paymentChoice),
      sanitizeSheetCell_(item.experience),
      sanitizeSheetCell_(item.aiUse),
      sanitizeSheetCell_(item.callSlotIst),
      sanitizeSheetCell_(item.status),
      sanitizeSheetCell_(item.assignedTo),
      sanitizeSheetCell_(item.lastMessageAt),
      sanitizeSheetCell_(item.updatedAt)
    ];

    var targetRow = rowIndexByLeadId[leadId];
    if (targetRow) {
      sheet.getRange(targetRow, 1, 1, rowValues.length).setValues([rowValues]);
    } else {
      sheet.getRange(nextAppendRow, 1, 1, rowValues.length).setValues([rowValues]);
      rowIndexByLeadId[leadId] = nextAppendRow;
      nextAppendRow++;
    }
  }

  // Make sure the rows are really written before moving the cursor
  SpreadsheetApp.flush();
  if (parsed.syncCursor) {
    props.setProperty('LEADOS_WA_LEADS_CURSOR', String(parsed.syncCursor));
  }
  return rows.length;
}

function syncLeadOSTab(sheet, apiUrl, apiKey, props, runStartMs, fetchBudget) {
  if (isExcludedOutboundTab_(sheet)) {
    Logger.log('Skipping excluded tab "' + sheet.getName() + '" to prevent loop.');
    return;
  }
  var nowDate = new Date();
  var nowMs = nowDate.getTime();
  var nowIso = nowDate.toISOString();
  var nowFormatted = Utilities.formatDate(nowDate, Session.getScriptTimeZone(), 'yyyy-MM-dd HH:mm:ss');
  var sheetId = sheet.getSheetId();
  var cursorKey = getCursorKey_(sheetId);
  var cursorRow = props ? (parseInt(props.getProperty(cursorKey) || '0', 10) || 0) : 0;

  var collected = collectTabCandidates_(sheet, nowMs, true, cursorRow);
  if (collected.statusColIdx === -1) {
    Logger.log('Sheet is empty or has only headers.');
    return;
  }

  var selectedCandidates = collected.newCandidates.slice(0, BATCH_LIMIT);
  if (selectedCandidates.length < BATCH_LIMIT && collected.retryCandidates.length > 0) {
    var remainingSlots = BATCH_LIMIT - selectedCandidates.length;
    selectedCandidates = selectedCandidates.concat(collected.retryCandidates.slice(0, remainingSlots));
  }

  if (selectedCandidates.length === 0) {
    Logger.log('All rows are already synced or waiting in backoff.');
    return;
  }

  var rowsToSync = selectedCandidates.map(function (item) { return item.payload; });
  var candidateByRow = {};
  selectedCandidates.forEach(function (item) {
    candidateByRow[item.rowNumber] = item;
  });

  var budget = fetchBudget || { count: 0 };
  var startMs = runStartMs || nowMs;
  var statusColIdx = collected.statusColIdx;
  var syncedAtColIdx = collected.syncedAtColIdx;

  // 1. Try batch request first
  var batchRes = postLeadPayload_(apiUrl, apiKey, rowsToSync, budget);
  if (batchRes.ok) {
    var resultMap = {};
    (batchRes.json.results || []).forEach(function (res) {
      resultMap[res.rowId] = res;
    });
    for (var m = 0; m < selectedCandidates.length; m++) {
      var cand = selectedCandidates[m];
      applyRowResult_(sheet, statusColIdx, syncedAtColIdx, cand, resultMap[cand.rowNumber], nowFormatted, nowIso);
    }
    if (props && props.deleteProperty) {
      props.deleteProperty(cursorKey);
    } else if (props && props.setProperty) {
      props.setProperty(cursorKey, '');
    }
    Logger.log('Successfully synced ' + (batchRes.json.successCount || 0) + ' rows.');
    return;
  }

  // 2. Batch failed (non-200 or exception): resend one row at a time without counting the batch failure
  Logger.log('Batch failed (' + batchRes.error + '). Falling back to single-row sends...');
  var anySingleSuccess = false;
  var consecutiveSingleFailures = 0;
  var failedSingleEntries = [];
  var outageAborted = false;
  var lastProbedRow = 0;

  for (var idx = 0; idx < selectedCandidates.length; idx++) {
    if (Date.now() - startMs >= MAX_RUN_DURATION_MS || budget.count >= MAX_FETCHES_PER_RUN) {
      Logger.log('Stopping single-row fallback early to stay within time/fetch limits.');
      break;
    }

    var singleCand = selectedCandidates[idx];
    lastProbedRow = singleCand.rowNumber;
    var singleRes = postLeadPayload_(apiUrl, apiKey, [singleCand.payload], budget);

    if (singleRes.budgetExceeded) {
      break;
    }

    if (singleRes.ok) {
      anySingleSuccess = true;
      consecutiveSingleFailures = 0;
      var firstResult = (singleRes.json.results || [])[0];
      applyRowResult_(sheet, statusColIdx, syncedAtColIdx, singleCand, firstResult, nowFormatted, nowIso);
    } else {
      failedSingleEntries.push({ cand: singleCand, error: singleRes.error });
      if (!anySingleSuccess) {
        consecutiveSingleFailures += 1;
        if (consecutiveSingleFailures >= 3) {
          outageAborted = true;
          Logger.log('3 consecutive single-row failures with no success — treating as outage and saving cursor.');
          break;
        }
      }
    }
  }

  if (anySingleSuccess) {
    // Server is working: count each failed single row as a normal row failure
    for (var f = 0; f < failedSingleEntries.length; f++) {
      var entry = failedSingleEntries[f];
      applyRowResult_(
        sheet,
        statusColIdx,
        syncedAtColIdx,
        entry.cand,
        { status: 'Error', error: entry.error },
        nowFormatted,
        nowIso
      );
    }
    if (props && props.deleteProperty) {
      props.deleteProperty(cursorKey);
    } else if (props && props.setProperty) {
      props.setProperty(cursorKey, '');
    }
  } else if (outageAborted && props && props.setProperty) {
    // Outage: leave row statuses/counts untouched and save cursor after those 3 rows (wrapping if needed)
    var totalPool = collected.newCandidates.concat(collected.retryCandidates);
    var nextCursor = 0;
    for (var pIdx = 0; pIdx < totalPool.length; pIdx++) {
      if (totalPool[pIdx].rowNumber === lastProbedRow) {
        var nextItem = totalPool[(pIdx + 1) % totalPool.length];
        nextCursor = nextItem ? nextItem.rowNumber : 0;
        break;
      }
    }
    props.setProperty(cursorKey, nextCursor ? String(nextCursor) : '');
  }
}