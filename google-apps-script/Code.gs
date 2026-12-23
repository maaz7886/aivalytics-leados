/**
 * =========================================================================
 * AIValytics LeadOS — Google Sheet to LeadOS Automated Sync
 * =========================================================================
 * 
 * Features:
 * - Dynamic column detection (handles Meta Lead Ads output automatically)
 * - LockService to prevent overlapping sync executions
 * - Automatic "LeadOS Sync Status" & "LeadOS Synced At" columns
 * - Retries failed rows automatically
 * - Config stored in Script Properties (API Key & URL never exposed in sheet)
 * - 1-Click trigger setup for 1-minute automated background execution
 */

// Production Configuration Defaults (Stored in Script Properties)
var DEFAULT_API_URL = 'https://aivalytics-leados.vercel.app/api/integrations/sheet-leads';

function getLeadOSApiKey_(props) {
  return (
    props.getProperty('LEADOS_API_KEY') ||
    props.getProperty('LEADOS_SYNC_API_KEY') ||
    ''
  ).trim();
}

function sheetLooksLikeLeadTab_(sheet) {
  var lastCol = sheet.getLastColumn();
  if (lastCol < 1) return false;
  var headers = sheet.getRange(1, 1, 1, lastCol).getValues()[0] || [];
  var contactHeaders = {
    phone: true,
    phonenumber: true,
    mobile: true,
    mobilenumber: true,
    whatsapp: true,
    whatsappnumber: true,
    contact: true,
    contactnumber: true,
    yourphone: true,
    email: true,
    emailaddress: true,
    workemail: true,
    fullname: true,
    name: true,
    firstname: true,
    yourname: true,
    candidatename: true
  };
  for (var i = 0; i < headers.length; i++) {
    var normalized = String(headers[i] || '').trim().toLowerCase().replace(/[\s_\-]/g, '');
    if (contactHeaders[normalized]) return true;
  }
  return false;
}

/**
 * 1. Initial Setup: Run this ONCE to store credentials in Script Properties
 * and create the 1-minute automated time-driven trigger.
 */
function setupLeadOSSync() {
  var props = PropertiesService.getScriptProperties();

  // Set default properties if not already configured
  if (!props.getProperty('LEADOS_API_URL')) {
    props.setProperty('LEADOS_API_URL', DEFAULT_API_URL);
  }
  if (!getLeadOSApiKey_(props)) {
    throw new Error('Set LEADOS_API_KEY (or LEADOS_SYNC_API_KEY) in Script Properties before installing the trigger.');
  }

  // Clear any existing triggers to prevent duplicates
  var triggers = ScriptApp.getProjectTriggers();
  for (var i = 0; i < triggers.length; i++) {
    if (triggers[i].getHandlerFunction() === 'syncLeadsToLeadOS') {
      ScriptApp.deleteTrigger(triggers[i]);
    }
  }

  // Create time-driven trigger running every 1 minute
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
function configureCredentials(apiUrl, apiKey) {
  var props = PropertiesService.getScriptProperties();
  if (apiUrl) props.setProperty('LEADOS_API_URL', apiUrl);
  if (apiKey) props.setProperty('LEADOS_API_KEY', apiKey);
  Logger.log('✓ Credentials updated successfully.');
}

/**
 * 2b. Optional Diagnostic: Run manually to verify API reachability & API key config.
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
  // Prevent overlapping runs using LockService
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
    var tabIds = (props.getProperty('LEADOS_SHEET_TAB_IDS') || '').split(',').map(function (id) {
      return id.trim();
    }).filter(Boolean);
    var tabNames = (props.getProperty('LEADOS_SHEET_NAMES') || '').split(',').map(function (name) {
      return name.trim().toLowerCase();
    }).filter(Boolean);

    var sheets;
    if (tabIds.length) {
      sheets = spreadsheet.getSheets().filter(function (sheet) {
        return tabIds.indexOf(String(sheet.getSheetId())) !== -1;
      });
      if (sheets.length !== tabIds.length) {
        throw new Error('One or more configured LEADOS_SHEET_TAB_IDS could not be found.');
      }
    } else if (tabNames.length) {
      sheets = spreadsheet.getSheets().filter(function (sheet) {
        return tabNames.indexOf(sheet.getName().trim().toLowerCase()) !== -1;
      });
      if (sheets.length === 0) {
        throw new Error('No matching sheets found for LEADOS_SHEET_NAMES.');
      }
    } else {
      var candidateSheets = spreadsheet.getSheets().filter(sheetLooksLikeLeadTab_);
      sheets = candidateSheets.length ? candidateSheets : [spreadsheet.getActiveSheet()];
    }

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
  var data = sheet.getDataRange().getValues();

  if (data.length < 2) {
    Logger.log('Sheet is empty or has only headers.');
    return;
  }

  var headers = data[0];

  // Ensure "LeadOS Sync Status" and "LeadOS Synced At" columns exist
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

  // Append columns if missing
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

  // Dynamic header lookup map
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

  // Collect rows to sync: ALWAYS prioritize new (empty-status) rows before retrying Error rows
  // so persistently failing rows can never starve the 30-row batch and block new leads.
  var BATCH_LIMIT = 30;
  var MAX_RETRIES = 5;
  var newCandidates = [];
  var retryCandidates = [];

  for (var r = 1; r < data.length; r++) {
    var currentRow = data[r];
    var currentStatus = String(currentRow[statusColIdx] || '').trim();

    // Skip already Synced, Duplicate - in review, or permanently failed rows
    if (
      currentStatus === 'Synced' ||
      currentStatus === 'Duplicate - in review' ||
      currentStatus.indexOf('Error (max retries)') === 0
    ) {
      continue;
    }

    var retryCount = 0;
    var retryMatch = currentStatus.match(/^Error \[(\d+)\/\d+\]:/);
    if (retryMatch) {
      retryCount = parseInt(retryMatch[1], 10) || 0;
      if (retryCount >= MAX_RETRIES) {
        continue;
      }
    }

    // Check if row has at least a phone or email or name
    var phone = getVal(currentRow, ['phone', 'phonenumber', 'phone_number', 'mobile', 'mobilenumber', 'whatsapp', 'whatsappnumber', 'contact', 'contactnumber', 'yourphone']);
    var email = getVal(currentRow, ['email', 'emailaddress', 'email_address', 'workemail', 'work_email']);
    var firstName = getVal(currentRow, ['firstname', 'first_name']);
    var lastName = getVal(currentRow, ['lastname', 'last_name']);
    var name = getVal(currentRow, ['fullname', 'full_name', 'name', 'yourname', 'candidatename']) ||
      [firstName, lastName].filter(Boolean).join(' ').trim();

    if (!phone && !email && !name) {
      continue; // empty row
    }

    // Build structured payload
    var leadPayload = {
      rowId: r + 1, // Store 1-based row number for easy callback mapping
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
      createdTime: getVal(currentRow, ['createdtime', 'date', 'timestamp', 'created_at']) || new Date().toISOString()
    };

    // Also capture all other custom form questions as key-value pairs without overwriting normalized keys
    for (var c = 0; c < headers.length; c++) {
      if (c !== statusColIdx && c !== syncedAtColIdx) {
        var colName = String(headers[c] || '').trim();
        if (colName && !Object.prototype.hasOwnProperty.call(leadPayload, colName)) {
          leadPayload[colName] = currentRow[c];
        }
      }
    }

    var candidate = { rowNumber: r + 1, payload: leadPayload, priorRetries: retryCount, isRetry: currentStatus.indexOf('Error') === 0 };
    if (candidate.isRetry) {
      retryCandidates.push(candidate);
    } else {
      newCandidates.push(candidate);
    }
  }

  var selectedCandidates = newCandidates.slice(0, BATCH_LIMIT);
  if (selectedCandidates.length < BATCH_LIMIT && retryCandidates.length > 0) {
    var remainingSlots = BATCH_LIMIT - selectedCandidates.length;
    selectedCandidates = selectedCandidates.concat(retryCandidates.slice(0, Math.min(remainingSlots, 5)));
  }

  var rowsToSync = selectedCandidates.map(function (item) { return item.payload; });
  var rowIndices = selectedCandidates.map(function (item) { return item.rowNumber; });
  var retryCountByRow = {};
  selectedCandidates.forEach(function (item) {
    retryCountByRow[item.rowNumber] = item.isRetry ? item.priorRetries + 1 : 1;
  });

  if (rowsToSync.length === 0) {
    Logger.log('All rows are already synced to LeadOS.');
    return;
  }

  Logger.log('Sending ' + rowsToSync.length + ' unsynced rows to LeadOS API: ' + apiUrl);

  // Call LeadOS Secure Endpoint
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

  var nowFormatted = Utilities.formatDate(new Date(), Session.getScriptTimeZone(), 'yyyy-MM-dd HH:mm:ss');

  if (responseCode === 200) {
    var json = JSON.parse(responseText);
    var resultMap = {};

    (json.results || []).forEach(function (res) {
      resultMap[res.rowId] = res;
    });

    // Update Sheet status for each row
    for (var m = 0; m < rowIndices.length; m++) {
      var sheetRow = rowIndices[m];
      var resObj = resultMap[sheetRow];

      if (resObj && resObj.status === 'Synced') {
        sheet.getRange(sheetRow, statusColIdx + 1).setValue('Synced');
        sheet.getRange(sheetRow, syncedAtColIdx + 1).setValue(nowFormatted);
      } else if (resObj && resObj.status === 'DuplicateReview') {
        sheet.getRange(sheetRow, statusColIdx + 1).setValue('Duplicate - in review');
        sheet.getRange(sheetRow, syncedAtColIdx + 1).setValue(nowFormatted);
      } else if (resObj && resObj.status === 'Error') {
        var nextRetry = retryCountByRow[sheetRow] || 1;
        var errPrefix = nextRetry >= MAX_RETRIES ? 'Error (max retries): ' : 'Error [' + nextRetry + '/' + MAX_RETRIES + ']: ';
        sheet.getRange(sheetRow, statusColIdx + 1).setValue(errPrefix + (resObj.error || 'Failed'));
      } else {
        var missRetry = retryCountByRow[sheetRow] || 1;
        var missPrefix = missRetry >= MAX_RETRIES ? 'Error (max retries): ' : 'Error [' + missRetry + '/' + MAX_RETRIES + ']: ';
        sheet.getRange(sheetRow, statusColIdx + 1).setValue(missPrefix + 'No row acknowledgement from LeadOS');
      }
    }
    Logger.log('Successfully synced ' + (json.successCount || 0) + ' rows.');
  } else {
    Logger.log('HTTP Error ' + responseCode + ': ' + responseText);
    // Mark rows with HTTP error
    for (var e = 0; e < rowIndices.length; e++) {
      sheet.getRange(rowIndices[e], statusColIdx + 1).setValue('Error: HTTP ' + responseCode);
    }
  }
}
