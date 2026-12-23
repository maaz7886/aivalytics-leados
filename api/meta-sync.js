// api/meta-sync.js
// Vercel Serverless Function: Backfill & Fallback Sync for Meta Lead Ads (Graph API v23.0)
// Supports:
//   - GET: Read last-synced status (or run the daily Vercel Cron)
//   - POST: Administrator-triggered sync or single-lead verification

import { timingSafeEqual } from 'node:crypto';

import {
  getAllowedFormIds,
  META_AD_ACCOUNT_ID,
  META_PAGE_ID,
  fetchMetaLeadById,
  getFormSchema,
  getSupabaseClient,
  redactSyncErrorMessage,
  syncAllAllowedMetaForms,
  upsertMetaLead
} from './_lib/metaLeadService.js';

const ADMIN_EMAILS = new Set([
  'maazapatel123@gmail.com',
  'naeemnaikwadi32@gmail.com'
]);

function matchesCronSecret(token) {
  const secret = process.env.CRON_SECRET;
  if (!secret || !token) return false;

  const expected = Buffer.from(secret);
  const provided = Buffer.from(token);
  return expected.length === provided.length && timingSafeEqual(expected, provided);
}

async function isAdminSession(token) {
  if (!token) return false;

  try {
    const supabase = getSupabaseClient();
    const { data, error } = await supabase.auth.getUser(token);
    if (error || !data.user?.email_confirmed_at) return false;

    const email = data.user.email?.toLowerCase();
    if (!email) return false;
    if (ADMIN_EMAILS.has(email)) return true;

    const { data: rosterRow } = await supabase
      .from('leados_access_roster')
      .select('role')
      .eq('email', email)
      .maybeSingle();

    return rosterRow?.role === 'admin';
  } catch {
    return false;
  }
}

function publicSummary(summary) {
  if (!summary) return null;

  const errorCount = Number.isFinite(summary.errorCount)
    ? summary.errorCount
    : (Array.isArray(summary.errors) ? summary.errors.length : 0);

  return {
    syncedCount: summary.syncedCount,
    qualifiedCount: summary.qualifiedCount,
    unqualifiedCount: summary.unqualifiedCount,
    errorCount
  };
}

function authenticatedSyncErrors(summary) {
  return (summary?.errors || []).slice(0, 10).map((entry) => ({
    formId: entry.formId || null,
    metaLeadId: entry.metaLeadId || null,
    message: redactSyncErrorMessage(entry?.message)
  }));
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Vary', 'Origin');
  const origin = req.headers?.origin;
  const isAllowedOrigin =
    typeof origin === 'string' &&
    (/^https:\/\/([a-z0-9-]+\.)*aivalytics-leados\.vercel\.app$/i.test(origin) ||
      /^https:\/\/[a-z0-9-]+-[a-z0-9-]+\.vercel\.app$/i.test(origin) ||
      /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i.test(origin));
  if (isAllowedOrigin) {
    res.setHeader('Access-Control-Allow-Origin', origin);
  }
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');

  if (req.method === 'OPTIONS') {
    return res.status(200).end();
  }

  const isCronTrigger = req.method === 'GET' && req.query?.cron === '1';
  const token = typeof req.headers.authorization === 'string'
    ? /^Bearer (\S+)$/i.exec(req.headers.authorization)?.[1]
    : undefined;

  if (isCronTrigger && !matchesCronSecret(token)) {
    return res.status(401).json({ error: 'Cron authentication required.' });
  }

  if (req.method === 'POST' && !(await isAdminSession(token))) {
    return res.status(401).json({ error: 'Sign in with an authorized LeadOS administrator account to sync Meta leads.' });
  }

  // GET status (or cron execution)
  if (req.method === 'GET' && !isCronTrigger) {
    let lastSyncedAt = null;
    let lastSyncSummary = null;

    try {
      const { data } = await getSupabaseClient()
        .from('meta_sync_state')
        .select('last_synced_at, last_sync_summary')
        .eq('id', 'default')
        .maybeSingle();

      if (data) {
        lastSyncedAt = data.last_synced_at;
        lastSyncSummary = publicSummary(data.last_sync_summary);
      }
    } catch {
      // Table may not exist yet before migration
    }

    return res.status(200).json({
      configured: Boolean(process.env.META_ACCESS_TOKEN),
      webhookConfigured: Boolean(process.env.META_APP_SECRET && process.env.META_WEBHOOK_VERIFY_TOKEN),
      adAccountId: META_AD_ACCOUNT_ID,
      pageId: META_PAGE_ID,
      allowedForms: getAllowedFormIds(),
      lastSyncedAt,
      lastSyncSummary
    });
  }

  // POST (or GET via Vercel Cron): Execute sync
  if (req.method === 'POST' || (req.method === 'GET' && isCronTrigger)) {
    try {
      const accessToken = process.env.META_ACCESS_TOKEN;
      if (!accessToken) {
        return res.status(400).json({
          error: 'META_ACCESS_TOKEN is not set in server environment variables.'
        });
      }

      // Optional single-lead test mode: POST { leadgenId: "..." }
      const body = req.body || {};
      if (body.leadgenId) {
        const rawLead = await fetchMetaLeadById(String(body.leadgenId), accessToken);
        const formId = String(rawLead.form_id || body.formId || '');
        const allowedFormIds = getAllowedFormIds();
        if (!allowedFormIds.includes(formId)) {
          return res.status(400).json({
            error: `Lead form_id "${formId}" is not in META_ALLOWED_FORM_IDS (${allowedFormIds.join(', ')})`
          });
        }
        const schema = await getFormSchema(formId, accessToken);
        const saved = await upsertMetaLead(rawLead, schema);
        if (saved.skipped) {
          return res.status(200).json({
            status: 'SKIPPED_OLD_LEAD',
            reason: saved.reason,
            lastSyncedAt: new Date().toISOString()
          });
        }
        return res.status(200).json({
          status: 'SINGLE_LEAD_SYNCED',
          lastSyncedAt: new Date().toISOString()
        });
      }

      const rawLimit = Number(body.limitPerForm ?? 100);
      const limitPerForm = Number.isFinite(rawLimit)
        ? Math.min(200, Math.max(1, Math.trunc(rawLimit)))
        : 100;
      const summary = await syncAllAllowedMetaForms({ limitPerForm });

      return res.status(200).json({
        status: 'SYNC_COMPLETE',
        ...publicSummary(summary),
        errors: authenticatedSyncErrors(summary),
        lastSyncedAt: summary.lastSyncedAt
      });
    } catch (err) {
      console.error('[meta-sync] Sync failed:', err);
      return res.status(500).json({ error: 'Meta sync failed.' });
    }
  }

  return res.status(405).json({ error: 'Method Not Allowed' });
}
