// api/whatsapp-tick.js
// Protected scheduled endpoint for WhatsApp retries, cleanup, reminders, and task escalation.
// Fails closed if WHATSAPP_TICK_SECRET is missing or does not match.

import crypto from 'node:crypto';
import { getSupabaseClient, redactSyncErrorMessage } from './_lib/metaLeadService.js';
import { runWhatsAppTick } from './_lib/whatsappTickService.js';

function secretsMatch(provided, expected) {
  const a = Buffer.from(String(provided || ''), 'utf8');
  const b = Buffer.from(String(expected || ''), 'utf8');
  if (a.length === 0 || a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

export default async function handler(req, res) {
  if (req.method !== 'POST' && req.method !== 'GET') {
    res.setHeader('Allow', 'GET, POST');
    return res.status(405).json({ error: 'Method Not Allowed' });
  }

  const expectedSecret = String(process.env.WHATSAPP_TICK_SECRET || '').trim();
  if (!expectedSecret) {
    return res.status(500).json({ error: 'WHATSAPP_TICK_SECRET is not configured on server.' });
  }

  const authHeader = String(req.headers?.authorization || '');
  const bearer = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
  const headerSecret = String(req.headers?.['x-whatsapp-tick-secret'] || '').trim();
  const providedSecret = bearer || headerSecret;

  if (!secretsMatch(providedSecret, expectedSecret)) {
    return res.status(401).json({ error: 'Unauthorized: Invalid tick secret.' });
  }

  try {
    const supabase = getSupabaseClient();
    const result = await runWhatsAppTick(supabase);
    return res.status(200).json(result);
  } catch (err) {
    console.error('[whatsapp-tick] Error:', redactSyncErrorMessage(err?.message));
    return res.status(500).json({
      error: redactSyncErrorMessage(err?.message) || 'WhatsApp tick execution error.'
    });
  }
}
