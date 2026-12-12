// api/meta-sync.js
// Vercel Serverless Function: Backfill & Fallback Sync for Meta Lead Ads (Graph API v23.0)
// Supports:
//   - GET: Read last-synced status (or run 15-min Vercel Cron when x-vercel-cron header is present)
//   - POST: Manual "Sync Meta Leads" trigger or single sample leadgenId test

import {
  ALLOWED_FORM_IDS,
  META_AD_ACCOUNT_ID,
  META_PAGE_ID,
  fetchMetaLeadById,
  getFormSchema,
  getSupabaseClient,
  syncAllAllowedMetaForms,
  upsertMetaLead
} from './_lib/metaLeadService.js';

export default async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');

  if (req.method === 'OPTIONS') {
    return res.status(200).end();
  }

  const isCronTrigger =
    Boolean(req.headers['x-vercel-cron']) || req.query?.cron === '1';

  // GET status (or cron execution)
  if (req.method === 'GET' && !isCronTrigger) {
    const supabase = getSupabaseClient();
    let lastSyncedAt = null;
    let lastSyncSummary = null;

    try {
      const { data } = await supabase
        .from('meta_sync_state')
        .select('last_synced_at, last_sync_summary')
        .eq('id', 'default')
        .maybeSingle();

      if (data) {
        lastSyncedAt = data.last_synced_at;
        lastSyncSummary = data.last_sync_summary;
      }
    } catch {
      // Table may not exist yet before migration
    }

    return res.status(200).json({
      configured: Boolean(process.env.META_ACCESS_TOKEN),
      webhookConfigured: Boolean(process.env.META_APP_SECRET && process.env.META_WEBHOOK_VERIFY_TOKEN),
      adAccountId: META_AD_ACCOUNT_ID,
      pageId: META_PAGE_ID,
      allowedForms: ALLOWED_FORM_IDS,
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
        if (!ALLOWED_FORM_IDS.includes(formId)) {
          return res.status(400).json({
            error: `Lead form_id "${formId}" is not in ALLOWED_FORM_IDS (${ALLOWED_FORM_IDS.join(', ')})`
          });
        }
        const schema = await getFormSchema(formId, accessToken);
        const saved = await upsertMetaLead(rawLead, schema);
        return res.status(200).json({
          status: 'SINGLE_LEAD_SYNCED',
          lead: saved,
          lastSyncedAt: new Date().toISOString()
        });
      }

      const limitPerForm = Number(body.limitPerForm || 100);
      const summary = await syncAllAllowedMetaForms({ limitPerForm });

      return res.status(200).json({
        status: 'SYNC_COMPLETE',
        ...summary
      });
    } catch (err) {
      console.error('[meta-sync] Sync failed:', err);
      return res.status(500).json({ error: err.message || 'Meta sync failed' });
    }
  }

  return res.status(405).json({ error: 'Method Not Allowed' });
}
