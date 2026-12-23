// api/meta-webhook.js
// Vercel Serverless Function: Real-time Meta Lead Ads (Graph API v23.0) Webhook

import {
  getAllowedFormIds,
  fetchMetaLeadById,
  getFormSchema,
  redactSyncErrorMessage,
  upsertMetaLead,
  verifyMetaSignature
} from './_lib/metaLeadService.js';

// Disable automatic body parsing so we can verify X-Hub-Signature-256 on exact raw bytes
export const config = {
  api: {
    bodyParser: false
  }
};

async function readRawBody(req) {
  if (Buffer.isBuffer(req.body)) return req.body;
  if (typeof req.body === 'string') return Buffer.from(req.body, 'utf8');

  const chunks = [];
  for await (const chunk of req) {
    chunks.push(typeof chunk === 'string' ? Buffer.from(chunk, 'utf8') : chunk);
  }
  return Buffer.concat(chunks);
}

export default async function handler(req, res) {
  // 1. GET: Meta Webhook Verification Challenge
  if (req.method === 'GET') {
    const mode = req.query['hub.mode'];
    const token = req.query['hub.verify_token'];
    const challenge = req.query['hub.challenge'];

    const expectedToken = process.env.META_WEBHOOK_VERIFY_TOKEN;
    if (!expectedToken) {
      console.error('[meta-webhook] META_WEBHOOK_VERIFY_TOKEN is not configured.');
      return res.status(500).json({ error: 'Webhook verify token not configured on server.' });
    }

    if (mode === 'subscribe' && token === expectedToken) {
      return res.status(200).send(challenge);
    }

    return res.status(403).json({ error: 'Forbidden: Invalid verification token.' });
  }

  // 2. POST: Real-time `leadgen` event ingestion
  if (req.method === 'POST') {
    try {
      const rawBody = await readRawBody(req);
      const appSecret = process.env.META_APP_SECRET;
      const signature = req.headers['x-hub-signature-256'];

      if (!appSecret) {
        console.error('[meta-webhook] META_APP_SECRET is not configured.');
        return res.status(500).json({ error: 'META_APP_SECRET not configured on server.' });
      }

      if (!verifyMetaSignature(rawBody, signature, appSecret)) {
        console.warn('[meta-webhook] Invalid X-Hub-Signature-256 signature.');
        return res.status(401).json({ error: 'Unauthorized: Invalid X-Hub-Signature-256.' });
      }

      let payload;
      try {
        payload = JSON.parse(rawBody.toString('utf8'));
      } catch {
        return res.status(400).json({ error: 'Invalid JSON payload.' });
      }
      if (!payload || payload.object !== 'page') {
        return res.status(200).json({ status: 'IGNORED_NON_PAGE_EVENT' });
      }

      const accessToken = process.env.META_ACCESS_TOKEN;
      if (!accessToken) {
        console.error('[meta-webhook] META_ACCESS_TOKEN is not configured.');
        return res.status(500).json({ error: 'META_ACCESS_TOKEN not configured on server.' });
      }

      const processed = [];
      const skipped = [];

      for (const entry of payload.entry || []) {
        for (const change of entry.changes || []) {
          if (change.field !== 'leadgen') continue;

          const leadgenId = change.value?.leadgen_id ? String(change.value.leadgen_id) : null;
          const formId = change.value?.form_id ? String(change.value.form_id) : null;

          if (!leadgenId || !formId) continue;

          // Only process leads from the allowed AI-Native PM Lead Forms
          const allowedFormIds = getAllowedFormIds();
          if (!allowedFormIds.includes(formId)) {
            skipped.push({ leadgenId, formId, reason: 'Form ID not in allowlist' });
            continue;
          }

          const [schema, rawLead] = await Promise.all([
            getFormSchema(formId, accessToken),
            fetchMetaLeadById(leadgenId, accessToken)
          ]);

          if (!rawLead.form_id) rawLead.form_id = formId;
          const saved = await upsertMetaLead(rawLead, schema);
          if (saved.skipped) {
            skipped.push({ leadgenId, formId, reason: saved.reason });
          } else {
            processed.push(saved);
          }
        }
      }

      return res.status(200).json({
        status: 'EVENT_RECEIVED',
        processedCount: processed.length,
        skippedCount: skipped.length,
        processed,
        skipped
      });
    } catch (err) {
      console.error('[meta-webhook] Error processing webhook:', err);
      return res.status(500).json({
        error: redactSyncErrorMessage(err?.message) || 'Internal Server Error'
      });
    }
  }

  return res.status(405).json({ error: 'Method Not Allowed' });
}
