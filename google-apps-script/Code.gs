/**
 * =========================================================================
 * AIValytics LeadOS — Google Sheet to LeadOS Automated Sync
 * =========================================================================
 *
 * Features:
 * - Requires explicit LEADOS_SHEET_TAB_IDS in Script Properties (no guessing tabs)
 * - Read-only previewLeadOSSync() to inspect tabs & queued rows safely
 * - Dynamic column detection (handles Meta Lead Ads output automatically)
 * - LockService to prevent overlapping sync executions
 * - Skips "Synced", "Duplicate - in review", and "Needs attention:" rows
 * - Exponential + 6h backoff (1m, 5m, 15m, 60m, then every 6h for 3 days)
 * - Whole-request non-200 failures never count against individual rows
 * - Longest-waiting retry rows are prioritized fairly after new rows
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

function getLeadOSApiKey_(props) {
  return (
    props.getProperty('LEADOS_API_KEY') ||
    props.getProperty('LEADOS_SYNC_API_KEY') ||
    ''
  ).trim();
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
      matched.push(found);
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

  // Legacy "Error: ..." or "Error [n/5]: ..." format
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

function collectTabCandidates_(sheet, nowMs, createMissingStatusCols) {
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
      currentStatus.indexOf('Needs attention') === 0
    ) {
      continue;
    }

    var retryState = parseRetryState_(currentStatus);
    if (retryState) {
      var delayIdx = Math.min(Math.max(retryState.attempt - 1, 0), RETRY_DELAYS_MINUTES.length - 1);
      var waitMs = RETRY_DELAYS_MINUTES[delayIdx] * 60 * 1000;
      if (retryState.lastAttemptMs > 0 && nowMs - retryState.lastAttemptMs < waitMs) {
        continue; // still in backoff wait window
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
      createdTime: getVal(currentRow, ['createdtime', 'date', 'timestamp', 'created_at']) || new Date(nowMs).toISOString()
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

  // Retry rows that have waited longest first so the same rows are not picked every run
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

/**
 * 1. Initial Setup: Run this ONCE to store credentials in Script Properties
 * and create the 1-minute automated time-driven trigger.
 */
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

/**
 * 2. Helper to set custom API credentials in Script Properties if needed
 */
function configureCredentials(apiUrl, apiKey, tabIds) {
  var props = PropertiesService.getScriptProperties();
  if (apiUrl) props.setProperty('LEADOS_API_URL', apiUrl);
  if (apiKey) props.setProperty('LEADOS_API_KEY', apiKey);
  if (tabIds) props.setProperty('LEADOS_SHEET_TAB_IDS', tabIds);
  Logger.log('✓ Credentials updated successfully.');
}

/**
 * 2b. Read-only Preview: Logs each tab's name, ID, and number of rows that would be sent,
 * without sending anything or modifying the sheet.
 */
function previewLeadOSSync() {
  var props = PropertiesService.getScriptProperties();
  var spreadsheet = SpreadsheetApp.getActiveSpreadsheet();
  var sheets = getConfiguredTabs_(spreadsheet, props);
  var nowMs = Date.now();
  var summary = [];

  sheets.forEach(function (sheet) {
    var collected = collectTabCandidates_(sheet, nowMs, false);
    var totalReady = collected.newCandidates.length + collected.retryCandidates.length;
    var info = {
      name: sheet.getName(),
      id: String(sheet.getSheetId()),
      newRows: collected.newCandidates.length,
      readyRetryRows: collected.retryCandidates.length,
      wouldSendNow: Math.min(30, totalReady)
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

/**
 * 2c. Optional Diagnostic: Run manually to verify API reachability & API key config.
 */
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

/**
 * 3. Main Sync Function: Executed every 1 minute by the time trigger
 */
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

    sheets.forEach(function (sheet) {
      try {
        syncLeadOSTab(sheet, apiUrl, apiKey);
      } catch (err) {
        Logger.log('LeadOS sync failed for tab ' + sheet.getName() + ' (' + sheet.getSheetId() + '): ' + err.message);
      }
    });
  } finally {
    lock.releaseLock();
  }
}

function syncLeadOSTab(sheet, apiUrl, apiKey) {
  var nowDate = new Date();
  var nowMs = nowDate.getTime();
  var nowIso = nowDate.toISOString();
  var collected = collectTabCandidates_(sheet, nowMs, true);

  if (collected.statusColIdx === -1) {
    Logger.log('Sheet is empty or has only headers.');
    return;
  }

  var BATCH_LIMIT = 30;
  var selectedCandidates = collected.newCandidates.slice(0, BATCH_LIMIT);
  if (selectedCandidates.length < BATCH_LIMIT && collected.retryCandidates.length > 0) {
    var remainingSlots = BATCH_LIMIT - selectedCandidates.length;
    selectedCandidates = selectedCandidates.concat(collected.retryCandidates.slice(0, remainingSlots));
  }

  var rowsToSync = selectedCandidates.map(function (item) { return item.payload; });
  var rowIndices = selectedCandidates.map(function (item) { return item.rowNumber; });
  var candidateByRow = {};
  selectedCandidates.forEach(function (item) {
    candidateByRow[item.rowNumber] = item;
  });

  if (rowsToSync.length === 0) {
    Logger.log('All rows are already synced or waiting in backoff.');
    return;
  }

  Logger.log('Sending ' + rowsToSync.length + ' rows to LeadOS API: ' + apiUrl);

  var options = {
    method: 'post',
    contentType: 'application/json',
    headers: {
      'x-api-key': apiKey
    },
    payload: JSON.stringify(rowsToSync),
    muteHttpExceptions: true
  };

  var response = UrlFetchApp.fetch(apiUrl, options);
  var responseCode = response.getResponseCode();
  var responseText = response.getContentText();
  var nowFormatted = Utilities.formatDate(nowDate, Session.getScriptTimeZone(), 'yyyy-MM-dd HH:mm:ss');

  // Whole-request failure (non-200): do NOT count against individual rows
  if (responseCode !== 200) {
    Logger.log('HTTP Error ' + responseCode + ' (whole request failed; row retry counts unchanged): ' + responseText);
    return;
  }

  var json = JSON.parse(responseText);
  var resultMap = {};
  (json.results || []).forEach(function (res) {
    resultMap[res.rowId] = res;
  });

  var statusColIdx = collected.statusColIdx;
  var syncedAtColIdx = collected.syncedAtColIdx;

  for (var m = 0; m < rowIndices.length; m++) {
    var sheetRow = rowIndices[m];
    var resObj = resultMap[sheetRow];
    var cand = candidateByRow[sheetRow];
    var nextAttempt = (cand ? cand.priorAttempt : 0) + 1;

    if (resObj && resObj.status === 'Synced') {
      sheet.getRange(sheetRow, statusColIdx + 1).setValue('Synced');
      sheet.getRange(sheetRow, syncedAtColIdx + 1).setValue(nowFormatted);
    } else if (resObj && resObj.status === 'DuplicateReview') {
      sheet.getRange(sheetRow, statusColIdx + 1).setValue('Duplicate - in review');
      sheet.getRange(sheetRow, syncedAtColIdx + 1).setValue(nowFormatted);
    } else if (resObj && resObj.status === 'Error') {
      sheet.getRange(sheetRow, statusColIdx + 1).setValue(
        formatRetryStatus_(nextAttempt, nowIso, resObj.error || 'Failed')
      );
    } else {
      sheet.getRange(sheetRow, statusColIdx + 1).setValue(
        formatRetryStatus_(nextAttempt, nowIso, 'No row acknowledgement from LeadOS')
      );
    }
  }

  Logger.log('Successfully synced ' + (json.successCount || 0) + ' rows.');
}
```