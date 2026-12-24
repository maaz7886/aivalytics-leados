// api/whatsapp-webhook.js
// Vercel Serverless Function: WhatsApp Cloud API Webhook (GET verification + POST events)

import {
  getSupabaseClient,
  redactSyncErrorMessage,
  verifyMetaSignature
} from './_lib/metaLeadService.js';
import { processWhatsAppWebhookPayload } from './_lib/whatsappWebhookService.js';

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
    const mode = req.query?.['hub.mode'];
    const token = req.query?.['hub.verify_token'];
    const challenge = req.query?.['hub.challenge'];

    const expectedToken = process.env.WHATSAPP_WEBHOOK_VERIFY_TOKEN;
    if (!expectedToken) {
      return res.status(500).json({ error: 'WHATSAPP_WEBHOOK_VERIFY_TOKEN not configured on server.' });
    }

    if (mode === 'subscribe' && token === expectedToken) {
      return res.status(200).send(challenge);
    }

    return res.status(403).json({ error: 'Forbidden: Invalid verification token.' });
  }

  // 2. POST: WhatsApp Cloud API webhook events
  if (req.method === 'POST') {
    try {
      const rawBody = await readRawBody(req);
      const appSecret = process.env.WHATSAPP_APP_SECRET || process.env.META_APP_SECRET;
      const signature = req.headers?.['x-hub-signature-256'];

      if (!appSecret) {
        return res.status(500).json({ error: 'WHATSAPP_APP_SECRET / META_APP_SECRET not configured on server.' });
      }

      if (!verifyMetaSignature(rawBody, signature, appSecret)) {
        return res.status(401).json({ error: 'Unauthorized: Invalid X-Hub-Signature-256.' });
      }

      let payload;
      try {
        payload = JSON.parse(rawBody.toString('utf8'));
      } catch {
        return res.status(400).json({ error: 'Invalid JSON payload.' });
      }

      if (!payload || payload.object !== 'whatsapp_business_account') {
        return res.status(200).json({ status: 'IGNORED_NON_WHATSAPP_EVENT' });
      }

      const supabase = getSupabaseClient();
      const outcome = await processWhatsAppWebhookPayload(supabase, payload);
      if (outcome?.retryable || outcome?.status === 'EVENT_PENDING_RETRY') {
        return res.status(503).json(outcome);
      }
      return res.status(200).json(outcome);
    } catch (err) {
      console.error('[whatsapp-webhook] Error:', redactSyncErrorMessage(err?.message));
      return res.status(500).json({
        error: redactSyncErrorMessage(err?.message) || 'WhatsApp webhook processing error.'
      });
    }
  }

  res.setHeader('Allow', 'GET, POST');
  return res.status(405).json({ error: 'Method Not Allowed' });
}
