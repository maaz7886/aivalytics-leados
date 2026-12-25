// api/_lib/metaLeadService.js
// Shared Meta Lead Ads (Graph API v23.0) ingestion, option-label normalization,
// qualification evaluation, and Supabase upsert service.

import crypto from 'node:crypto';
import { createClient } from '@supabase/supabase-js';

export const GRAPH_API_VERSION = 'v23.0';
export const GRAPH_BASE_URL = `https://graph.facebook.com/${GRAPH_API_VERSION}`;
export const META_AD_ACCOUNT_ID = 'act_1594915960650392';
export const META_PAGE_ID = '1207671689106611';

export const DEFAULT_ALLOWED_FORM_IDS = [
  '1071146909171296', // Main AI-Native PM (120252942971300763) & Image Test (120253883038020763)
  '1018919600692546', // ₹15k Off Qualified (120253890925720763)
  '31093985700191503' // AI-Native Professionals | PM goals | ₹68,999 | Dec 2026
];

export function getAllowedFormIds() {
  const raw = process.env.META_ALLOWED_FORM_IDS;
  if (!raw || !raw.trim()) return [...DEFAULT_ALLOWED_FORM_IDS];
  const parsed = raw
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  return parsed.length > 0 ? parsed : [...DEFAULT_ALLOWED_FORM_IDS];
}

export const ALLOWED_FORM_IDS = getAllowedFormIds();

export const QUALIFIED_FORM_ID = '1018919600692546';
// Every new Sheet and Meta form lead is assigned to this salesperson.
export const NEW_LEAD_ASSIGNEE = 'Maaz Sales';
export const DEFAULT_IMPORT_LEADS_FROM = '2026-12-24T00:00:00+05:30';
const SCHEMA_CACHE_TTL_MS = 6 * 60 * 60 * 1000; // 6 hours

export function getImportCutoffMs() {
  const raw = process.env.LEADOS_IMPORT_LEADS_FROM;
  const parsed = raw && raw.trim() ? Date.parse(raw.trim()) : NaN;
  if (Number.isFinite(parsed)) return parsed;
  return Date.parse(DEFAULT_IMPORT_LEADS_FROM);
}

export function evaluateImportCutoff(createdTime) {
  const raw = createdTime === null || createdTime === undefined ? '' : String(createdTime).trim();
  if (!raw) {
    return { allowed: false, reason: 'missing_date' };
  }
  const createdMs = Date.parse(raw);
  if (!Number.isFinite(createdMs)) {
    return { allowed: false, reason: 'unreadable_date' };
  }
  const cutoffMs = getImportCutoffMs();
  if (createdMs < cutoffMs) {
    return { allowed: false, reason: 'before_cutoff', createdMs, cutoffMs };
  }
  return { allowed: true, reason: 'ok', createdMs, cutoffMs };
}

// In-memory 6-hour TTL cache per warm serverless container
const memorySchemaCache = new Map();

export function getSupabaseClient() {
  const url =
    process.env.SUPABASE_URL ||
    process.env.VITE_SUPABASE_URL ||
    'https://rremewvutfmfkawuuckl.supabase.co';

  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!key) throw new Error('SUPABASE_SERVICE_ROLE_KEY is not configured.');

  return createClient(url, key);
}

/**
 * Verify Meta X-Hub-Signature-256 header against raw request body using META_APP_SECRET.
 */
export function verifyMetaSignature(rawBody, signatureHeader, appSecret) {
  if (!appSecret || !signatureHeader || !rawBody) return false;
  const expectedPrefix = 'sha256=';
  if (!signatureHeader.startsWith(expectedPrefix)) return false;

  const providedHex = signatureHeader.slice(expectedPrefix.length).trim();
  const computedHex = crypto
    .createHmac('sha256', appSecret)
    .update(rawBody)
    .digest('hex');

  const providedBuf = Buffer.from(providedHex, 'hex');
  const computedBuf = Buffer.from(computedHex, 'hex');
  if (providedBuf.length !== computedBuf.length) return false;

  return crypto.timingSafeEqual(providedBuf, computedBuf);
}

/**
 * Build a lookup structure from Meta form questions:
 * - byFieldKey: { [question.key]: { label, options: { [opt.key]: opt.value } } }
 * - flatOptionMap: { [opt.key]: opt.value }
 */
export function buildOptionMapFromQuestions(questions = []) {
  const byFieldKey = {};
  const flatOptionMap = {};

  for (const q of questions) {
    const qKey = String(q.key || '').trim();
    const qLabel = String(q.label || q.key || '').trim();
    const opts = {};

    for (const opt of q.options || []) {
      const optKey = String(opt.key || '').trim();
      const optVal = String(opt.value || opt.key || '').trim();
      if (optKey) {
        opts[optKey] = optVal;
        flatOptionMap[optKey] = optVal;
      }
    }

    if (qKey) {
      byFieldKey[qKey] = { label: qLabel, options: opts };
    }
  }

  return { byFieldKey, flatOptionMap };
}

/**
 * Fetch and cache (6-hour TTL) a form's question/option schema from Graph API v23.0.
 */
export async function getFormSchema(formId, accessToken) {
  const now = Date.now();
  const cached = memorySchemaCache.get(formId);
  if (cached && now - cached.cachedAt < SCHEMA_CACHE_TTL_MS) {
    return cached.schema;
  }

  const supabase = getSupabaseClient();

  // Check Supabase cache table if migration has been applied
  try {
    const { data: dbRow, error } = await supabase
      .from('meta_form_schemas')
      .select('option_map, cached_at')
      .eq('form_id', formId)
      .maybeSingle();

    if (!error && dbRow?.option_map && dbRow?.cached_at) {
      const age = now - new Date(dbRow.cached_at).getTime();
      if (age < SCHEMA_CACHE_TTL_MS) {
        memorySchemaCache.set(formId, { schema: dbRow.option_map, cachedAt: now });
        return dbRow.option_map;
      }
    }
  } catch {
    // Table may not exist yet; continue to Graph API fetch
  }

  if (!accessToken) {
    return { byFieldKey: {}, flatOptionMap: {} };
  }

  const url = `${GRAPH_BASE_URL}/${encodeURIComponent(formId)}?fields=questions&access_token=${encodeURIComponent(accessToken)}`;
  const res = await fetch(url);
  if (!res.ok) {
    const errText = await res.text();
    throw new Error(`Meta Graph API schema fetch failed (${res.status}) for form ${formId}: ${errText}`);
  }

  const json = await res.json();
  const questions = Array.isArray(json.questions) ? json.questions : [];
  const schema = buildOptionMapFromQuestions(questions);

  memorySchemaCache.set(formId, { schema, cachedAt: now });

  // Persist to Supabase cache if available
  try {
    await supabase.from('meta_form_schemas').upsert({
      form_id: formId,
      option_map: schema,
      questions,
      cached_at: new Date(now).toISOString()
    });
  } catch {
    // Non-fatal if cache table doesn't exist
  }

  return schema;
}

/**
 * Fetch full lead details from Meta Graph API v23.0.
 */
export async function fetchMetaLeadById(leadgenId, accessToken) {
  const fields = [
    'id',
    'created_time',
    'ad_id',
    'ad_name',
    'adset_id',
    'adset_name',
    'campaign_id',
    'campaign_name',
    'form_id',
    'field_data'
  ].join(',');

  const url = `${GRAPH_BASE_URL}/${encodeURIComponent(leadgenId)}?fields=${fields}&access_token=${encodeURIComponent(accessToken)}`;
  const res = await fetch(url);
  if (!res.ok) {
    const errText = await res.text();
    throw new Error(`Meta Graph API lead fetch failed (${res.status}) for lead ${leadgenId}: ${errText}`);
  }
  return await res.json();
}

/**
 * Fetch recent leads for a form from Meta Graph API v23.0 (used by backfill & fallback sync).
 */
export async function fetchRecentFormLeads(formId, accessToken, limit = 100) {
  const fields = [
    'id',
    'created_time',
    'ad_id',
    'ad_name',
    'adset_id',
    'adset_name',
    'campaign_id',
    'campaign_name',
    'form_id',
    'field_data'
  ].join(',');

  const allLeads = [];
  let nextUrl = `${GRAPH_BASE_URL}/${encodeURIComponent(formId)}/leads?fields=${fields}&limit=${Math.min(limit, 100)}&access_token=${encodeURIComponent(accessToken)}`;

  while (nextUrl && allLeads.length < limit) {
    const res = await fetch(nextUrl);
    if (!res.ok) {
      const errText = await res.text();
      throw new Error(`Meta Graph API form leads fetch failed (${res.status}) for form ${formId}: ${errText}`);
    }
    const json = await res.json();
    if (Array.isArray(json.data)) {
      allLeads.push(...json.data);
    }
    nextUrl = json.paging?.next || null;
  }

  return allLeads.slice(0, limit);
}

/**
 * Normalize Indian / international phone numbers cleanly.
 */
function normalizePhone(raw) {
  if (!raw) return '';
  const digits = String(raw).replace(/\D/g, '');
  if (digits.length === 10) return `+91${digits}`;
  if (digits.length === 11 && digits.startsWith('0')) return `+91${digits.slice(1)}`;
  if (digits.length === 12 && digits.startsWith('91')) return `+${digits}`;
  return digits ? `+${digits}` : '';
}

/**
 * Translate an internal option key (e.g., o0, o1, working_professional) to its human label.
 */
function translateOptionValue(fieldKey, rawVal, schema) {
  if (rawVal === undefined || rawVal === null) return '';
  const strVal = String(rawVal).trim();
  const fieldMeta = schema?.byFieldKey?.[fieldKey];

  if (fieldMeta?.options?.[strVal]) {
    return fieldMeta.options[strVal];
  }
  if (schema?.flatOptionMap?.[strVal]) {
    return schema.flatOptionMap[strVal];
  }

  // Case-insensitive lookup in field options
  if (fieldMeta?.options) {
    const lower = strVal.toLowerCase();
    for (const [k, v] of Object.entries(fieldMeta.options)) {
      if (k.toLowerCase() === lower) return v;
    }
  }

  return strVal;
}

/**
 * Normalize Meta's `field_data` array into readable question/answer pairs + standard fields.
 */
export function normalizeFieldData(fieldData = [], schema = { byFieldKey: {}, flatOptionMap: {} }) {
  const answers = {};
  const byKey = {};

  for (const field of fieldData) {
    const key = String(field.name || '').trim();
    if (!key) continue;

    const rawValues = Array.isArray(field.values) ? field.values : [];
    const translatedValues = rawValues.map((v) => translateOptionValue(key, v, schema));
    const displayValue = translatedValues.join(', ');

    const questionLabel = schema?.byFieldKey?.[key]?.label || key;
    answers[questionLabel] = displayValue;
    byKey[key.toLowerCase()] = displayValue;
  }

  const pick = (...candidates) => {
    for (const c of candidates) {
      if (byKey[c]) return byKey[c];
    }
    for (const [k, v] of Object.entries(byKey)) {
      if (candidates.some((c) => k.includes(c))) return v;
    }
    return '';
  };

  return {
    answers,
    byKey,
    extracted: {
      fullName: pick('full_name', 'name') || 'Meta Lead Applicant',
      email: (pick('email', 'work_email') || '').toLowerCase(),
      phone: normalizePhone(pick('phone_number', 'phone', 'mobile')),
      city: pick('city', 'location'),
      ageBracket: pick('age_bracket', 'age'),
      currentStatus: pick('current_status', 'professional_status', 'status'),
      workExperience: pick('work_experience', 'years_of_experience', 'experience'),
      mainGoal: pick('main_goal', 'primary_goal', 'goal'),
      investReadiness: pick('invest_readiness', 'investment', 'budget'),
      startTime: pick('start_time', 'expected_timeline', 'timeline')
    }
  };
}

function normStr(val) {
  return String(val || '')
    .trim()
    .toLowerCase()
    .replace(/[–—]/g, '-')
    .replace(/\s+/g, ' ');
}

/**
 * Evaluate qualification rules for Form 1018919600692546.
 * Never drops unqualified leads; flags is_qualified and records clear reasons.
 */
export function evaluateQualification(formId, extracted) {
  if (String(formId) !== QUALIFIED_FORM_ID) {
    return {
      isQualified: null,
      qualificationStatus: 'Pending Review',
      qualificationReason: 'Standard AI-Native PM campaign form (auto-qualified for outreach).'
    };
  }

  const failures = [];

  // 1. age_bracket is 25–35, 36–45, or 46–50
  const age = normStr(extracted.ageBracket);
  const validAges = ['25-35', '36-45', '46-50'];
  if (!validAges.some((a) => age.includes(a))) {
    failures.push(`Age bracket "${extracted.ageBracket || 'Missing'}" not in 25–35, 36–45, or 46–50`);
  }

  // 2. current_status is "Working professional" or "Freelancer or founder"
  const status = normStr(extracted.currentStatus);
  const isValidStatus =
    status.includes('working professional') ||
    status.includes('freelancer or founder') ||
    status.includes('freelancer') ||
    status.includes('founder');
  if (!isValidStatus) {
    failures.push(`Current status "${extracted.currentStatus || 'Missing'}" is not Working professional / Freelancer or founder`);
  }

  // 3. work_experience is not "Less than 2 years"
  const exp = normStr(extracted.workExperience);
  if (!exp || exp.includes('less than 2')) {
    failures.push(`Work experience "${extracted.workExperience || 'Missing'}" is Less than 2 years`);
  }

  // 4. main_goal is not "Just exploring"
  const goal = normStr(extracted.mainGoal);
  if (!goal || goal.includes('just exploring')) {
    failures.push(`Main goal "${extracted.mainGoal || 'Missing'}" is Just exploring`);
  }

  // 5. invest_readiness is "Yes, full payment" or "Yes, with EMI"
  const invest = normStr(extracted.investReadiness);
  const isValidInvest =
    invest.includes('yes, full payment') ||
    invest.includes('yes, with emi') ||
    invest.includes('full payment') ||
    invest.includes('with emi');
  if (!isValidInvest) {
    failures.push(`Investment readiness "${extracted.investReadiness || 'Missing'}" is not Yes, full payment / Yes, with EMI`);
  }

  // 6. start_time is "This cohort" or "Within 2 months"
  const start = normStr(extracted.startTime);
  const isValidStart =
    start.includes('this cohort') ||
    start.includes('within 2 months');
  if (!isValidStart) {
    failures.push(`Start time "${extracted.startTime || 'Missing'}" is not This cohort / Within 2 months`);
  }

  if (failures.length === 0) {
    return {
      isQualified: true,
      qualificationStatus: 'Qualified',
      qualificationReason: 'Meets all ₹15k Off AI-Native PM qualification criteria.'
    };
  }

  return {
    isQualified: false,
    qualificationStatus: 'Unqualified',
    qualificationReason: failures.join('; ')
  };
}

const STORED_SYNC_ERROR_LIMIT = 25;
const SYNC_ERROR_MESSAGE_LIMIT = 300;

/**
 * Bound a sync error for storage and API responses.
 * Drops known secrets and token query params before truncating.
 */
export function redactSyncErrorMessage(message) {
  let text = String(message || 'Unknown error');
  if (/^\s*<(?:!doctype|html)\b/i.test(text)) {
    return 'Upstream service returned an HTML error response.';
  }
  const secrets = [
    process.env.META_ACCESS_TOKEN,
    process.env.META_APP_SECRET,
    process.env.META_WEBHOOK_VERIFY_TOKEN,
    process.env.CRON_SECRET,
    process.env.LEADOS_SYNC_API_KEY,
    process.env.SUPABASE_SERVICE_ROLE_KEY,
    process.env.SUPABASE_ANON_KEY,
    process.env.VITE_SUPABASE_ANON_KEY
  ].filter((value) => typeof value === 'string' && value.length >= 8);

  for (const secret of secrets) {
    if (text.includes(secret)) text = text.split(secret).join('[redacted]');
  }

  return text
    .replace(/(?:access_token|apikey|api_key|x-api-key)=[^&\s]+/gi, 'token=[redacted]')
    .replace(/bearer\s+\S+/gi, 'Bearer [redacted]')
    .slice(0, SYNC_ERROR_MESSAGE_LIMIT);
}

function formatIngestRpcError(error) {
  // Code and hint stay ahead of details so the 300-character sync cap keeps
  // the Postgres diagnostic when `details` is a long row dump.
  const parts = [];
  if (error?.code) parts.push(`code=${error.code}`);
  parts.push(error?.message || 'Unknown Supabase error');
  if (error?.hint) parts.push(`hint=${error.hint}`);
  if (error?.details) parts.push(`details=${error.details}`);
  return parts.join('; ');
}

/**
 * Build a deterministic, stable review key per submission so retries and daily syncs
 * never create duplicate review rows or re-open resolved/dismissed ones.
 */
export function buildDuplicateReviewId(source, row) {
  const canonicalMetaId = String(row?.meta_lead_id || '')
    .trim()
    .replace(/^l:/i, '');
  if (canonicalMetaId) {
    return `dup-meta-${canonicalMetaId}`;
  }

  const normSource = String(source || row?.source || 'unknown')
    .trim()
    .toLowerCase();
  const normPhone = String(row?.phone || '')
    .replace(/\D/g, '')
    .replace(/^(91|0)([0-9]{10})$/, '$2');
  const normEmail = String(row?.email || '').trim().toLowerCase();
  const digest = crypto
    .createHash('sha256')
    .update(`${normSource}|${normPhone}|${normEmail}`)
    .digest('hex')
    .slice(0, 24);
  return `dup-${normSource.replace(/[^a-z0-9]+/g, '-')}-${digest}`;
}

/**
 * Record a duplicate-match (`21000`) submission for Admin review without losing data,
 * creating repeat alerts, or reopening resolved reviews. Fails loudly if save fails.
 */
export async function recordDuplicateLeadReview(supabase, { source, row, errorMessage }) {
  const reviewId = buildDuplicateReviewId(source, row);
  const nowIso = new Date().toISOString();

  // 1. Check if a review already exists for this deterministic key
  const { data: existing, error: selectError } = await supabase
    .from('duplicate_lead_reviews')
    .select('id, status, matched_lead_ids')
    .eq('id', reviewId)
    .maybeSingle();

  if (selectError) {
    throw new Error(`Failed to check duplicate_lead_reviews: ${formatIngestRpcError(selectError)}`);
  }

  if (existing) {
    return {
      reviewId: existing.id,
      matchedLeadIds: existing.matched_lead_ids || [],
      alreadyRecorded: true,
      reviewStatus: existing.status
    };
  }

  // 2. Look up matching lead IDs for admin context
  const matchedLeadIds = [];
  const email = String(row?.email || '').trim().toLowerCase();
  const digits = String(row?.phone || '').replace(/\D/g, '').replace(/^(91|0)([0-9]{10})$/, '$2');
  const orParts = [];
  if (row?.meta_lead_id) orParts.push(`meta_lead_id.eq.${row.meta_lead_id}`);
  if (email) orParts.push(`email.ilike.${email}`);
  if (digits.length >= 10) orParts.push(`phone.ilike.%${digits}`);

  if (orParts.length > 0) {
    const { data: matches } = await supabase
      .from('leads')
      .select('id')
      .or(orParts.join(','))
      .limit(10);
    for (const m of matches || []) {
      if (m?.id) matchedLeadIds.push(m.id);
    }
  }

  // 3. Insert the new review row and check returned error
  const { error: insertError } = await supabase.from('duplicate_lead_reviews').insert({
    id: reviewId,
    source: source || row?.source || 'unknown',
    meta_lead_id: row?.meta_lead_id || null,
    full_name: row?.full_name || 'Unknown Lead',
    email: row?.email || '',
    phone: row?.phone || '',
    form_id: row?.form_id || '',
    payload: row || {},
    matched_lead_ids: matchedLeadIds,
    status: 'pending',
    error_message: redactSyncErrorMessage(errorMessage || 'Multiple LeadOS records matched (SQLSTATE 21000)'),
    created_at: nowIso
  });

  if (insertError) {
    if (insertError.code === '23505') {
      return {
        reviewId,
        matchedLeadIds,
        alreadyRecorded: true
      };
    }
    throw new Error(`Failed to save duplicate_lead_reviews: ${formatIngestRpcError(insertError)}`);
  }

  // 4. Insert admin notification using actual notifications schema (`content`, no `type`)
  const { error: notifError } = await supabase.from('notifications').insert({
    id: `notif-${reviewId}`,
    title: 'Duplicate Lead Needs Admin Review',
    content: `${row?.full_name || 'Incoming lead'} (${row?.phone || row?.email || 'no contact'}) matched multiple existing leads (${matchedLeadIds.join(', ') || 'multiple'}).`,
    read: false,
    action_url: '/dashboard',
    created_at: nowIso
  });
  if (notifError) {
    console.warn('[duplicate-review] Notification insert failed (non-fatal):', formatIngestRpcError(notifError));
  }

  return { reviewId, matchedLeadIds, alreadyRecorded: false };
}

/**
 * Map a Meta Graph API lead object into LeadOS Engine's `leads` row and upsert by `meta_lead_id`.
 */
export async function upsertMetaLead(rawLead, schema) {
  const metaLeadId = String(rawLead.id);
  const formId = String(rawLead.form_id || '');
  const cutoffCheck = evaluateImportCutoff(rawLead.created_time);
  if (!cutoffCheck.allowed) {
    return {
      metaLeadId,
      formId,
      createdTime: rawLead.created_time || null,
      skipped: true,
      status: 'skipped_old_lead',
      reason: cutoffCheck.reason
    };
  }

  const supabase = getSupabaseClient();
  const createdTime = new Date(cutoffCheck.createdMs).toISOString();

  const { answers, extracted } = normalizeFieldData(rawLead.field_data || [], schema);
  const qual = evaluateQualification(formId, extracted);

  const fitScore = qual.isQualified === true ? 92 : qual.isQualified === false ? 55 : 80;
  const temperature = qual.isQualified === true ? 'Hot' : qual.isQualified === false ? 'Cold' : 'Warm';

  const createdMs = Date.parse(createdTime);
  const firstCallDueIso = new Date(
    (Number.isFinite(createdMs) ? createdMs : Date.now()) + 5 * 60_000
  ).toISOString();

  const row = {
    id: `meta-lead-${metaLeadId}`,
    meta_lead_id: metaLeadId,
    created_at: createdTime,
    date_captured: createdTime,
    journey_entered_at: createdTime,
    next_step: 'First call',
    next_step_at: firstCallDueIso,
    next_step_type: 'Call',
    next_task: 'First call',
    next_follow_up: firstCallDueIso.slice(0, 10),
    full_name: extracted.fullName,
    email: extracted.email,
    phone: extracted.phone,
    city: extracted.city || '',
    country: 'India',
    source: 'meta_lead_ads',
    program_id: 'ai-pm',
    program_name: 'AI-Native Product Management',
    assigned_salesperson: NEW_LEAD_ASSIGNEE,
    campaign_id: rawLead.campaign_id ? String(rawLead.campaign_id) : '',
    campaign_name: rawLead.campaign_name || '',
    meta_campaign: rawLead.campaign_name || '',
    adset_name: rawLead.adset_name || '',
    meta_ad_set: rawLead.adset_name || '',
    ad_name: rawLead.ad_name || '',
    meta_ad: rawLead.ad_name || '',
    form_id: formId,
    answers,
    professional_status: extracted.currentStatus || 'Working Professional',
    primary_goal: extracted.mainGoal || '',
    expected_timeline: extracted.startTime || '',
    investment: extracted.investReadiness || '',
    crm_stage: 'New Lead',
    status: 'New Lead',
    lead_temperature: temperature,
    temperature,
    last_contacted: 'Not Contacted',
    fit_score: fitScore,
    intent_score: fitScore,
    is_qualified: qual.isQualified,
    qualification_status: qual.qualificationStatus,
    qualification_reason: qual.qualificationReason,
    updated_at: new Date().toISOString()
  };

  const { error } = await supabase
    .rpc('ingest_leados_lead', { lead_payload: row });

  if (error) {
    if (error.code === '21000' || String(error.message || '').includes('Multiple LeadOS records match')) {
      const review = await recordDuplicateLeadReview(supabase, {
        source: 'meta_lead_ads',
        row,
        errorMessage: formatIngestRpcError(error)
      });
      return {
        metaLeadId,
        fullName: row.full_name,
        formId,
        isQualified: qual.isQualified,
        qualificationReason: qual.qualificationReason,
        duplicateReviewId: review.reviewId,
        matchedLeadIds: review.matchedLeadIds,
        status: 'duplicate_review_queued'
      };
    }
    throw new Error(
      `Supabase upsert failed for meta_lead_id=${metaLeadId}: ${formatIngestRpcError(error)}`
    );
  }

  return {
    metaLeadId,
    fullName: row.full_name,
    formId,
    isQualified: qual.isQualified,
    qualificationReason: qual.qualificationReason
  };
}

/**
 * Sync recent leads from all allowed Meta Lead Forms (backfill & fallback recovery).
 */
export async function syncAllAllowedMetaForms({ limitPerForm = 100 } = {}) {
  const accessToken = process.env.META_ACCESS_TOKEN;
  if (!accessToken) {
    throw new Error('META_ACCESS_TOKEN environment variable is not configured on the server.');
  }

  const summary = {
    syncedCount: 0,
    skippedOldCount: 0,
    qualifiedCount: 0,
    unqualifiedCount: 0,
    forms: {},
    errors: []
  };

  const allowedFormIds = getAllowedFormIds();
  for (const formId of allowedFormIds) {
    try {
      const schema = await getFormSchema(formId, accessToken);
      const rawLeads = await fetchRecentFormLeads(formId, accessToken, limitPerForm);

      let formCount = 0;
      let formSkippedOld = 0;
      for (const rawLead of rawLeads) {
        try {
          if (!rawLead.form_id) rawLead.form_id = formId;
          const result = await upsertMetaLead(rawLead, schema);
          if (result.skipped) {
            formSkippedOld++;
            summary.skippedOldCount++;
            continue;
          }
          formCount++;
          summary.syncedCount++;
          if (result.isQualified === true) summary.qualifiedCount++;
          if (result.isQualified === false) summary.unqualifiedCount++;
        } catch (leadErr) {
          // One bad lead must not abort the rest of this form.
          summary.errors.push({
            formId,
            metaLeadId: rawLead?.id || null,
            message: redactSyncErrorMessage(leadErr?.message)
          });
        }
      }

      summary.forms[formId] = { fetched: rawLeads.length, upserted: formCount, skippedOld: formSkippedOld };
    } catch (err) {
      summary.errors.push({
        formId,
        metaLeadId: null,
        message: redactSyncErrorMessage(err?.message)
      });
    }
  }

  const errorCount = summary.errors.length;
  summary.errorCount = errorCount;

  const nowIso = new Date().toISOString();
  try {
    const supabase = getSupabaseClient();
    await supabase.from('meta_sync_state').upsert({
      id: 'default',
      last_synced_at: nowIso,
      last_sync_summary: {
        ...summary,
        errorCount,
        errors: summary.errors.slice(0, STORED_SYNC_ERROR_LIMIT)
      },
      updated_at: nowIso
    });
  } catch {
    // Non-fatal if meta_sync_state table has not been migrated yet
  }

  return { ...summary, errorCount, lastSyncedAt: nowIso };
}
