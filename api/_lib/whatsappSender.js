// api/_lib/whatsappSender.js
// Shared server-side WhatsApp Cloud API sender.
// Enforces automation switch, test mode, exclusions, opt-out, and 24-hour window in one place.

import crypto from 'node:crypto';
import { GRAPH_BASE_URL, redactSyncErrorMessage } from './metaLeadService.js';

export const DEFAULT_WHATSAPP_PHONE_NUMBER_ID = '1049882438210789';
const TWENTY_FOUR_HOURS_MS = 24 * 60 * 60 * 1000;

// Meta Graph error codes that indicate temporary rate-limit/server rejection before acceptance
const RETRYABLE_META_ERROR_CODES = new Set([2, 4, 17, 130429, 131016]);

export function normalizeWhatsAppPhone(raw) {
  const str = String(raw || '').trim();
  if (!str) return '';
  const digits = str.replace(/\D/g, '');
  if (!digits) return '';
  if (digits.length === 10) return `+91${digits}`;
  if (digits.length === 11 && digits.startsWith('0')) return `+91${digits.slice(1)}`;
  return `+${digits}`;
}

export function isWithin24HourWindow(lastIncomingAt, nowMs = Date.now()) {
  if (!lastIncomingAt) return false;
  const ms = Date.parse(String(lastIncomingAt));
  if (!Number.isFinite(ms)) return false;
  return nowMs - ms <= TWENTY_FOUR_HOURS_MS && nowMs >= ms;
}

function buildMetaSendPayload(recipient, { messageType, textBody, templateName, templateLanguage = 'en', templateComponents = [] }) {
  const cleanTo = String(recipient || '').replace(/^\+/, '');
  if (messageType === 'template') {
    return {
      messaging_product: 'whatsapp',
      to: cleanTo,
      type: 'template',
      template: {
        name: templateName,
        language: { code: templateLanguage },
        ...(templateComponents.length > 0 ? { components: templateComponents } : {})
      }
    };
  }
  return {
    messaging_product: 'whatsapp',
    recipient_type: 'individual',
    to: cleanTo,
    type: 'text',
    text: {
      preview_url: false,
      body: String(textBody || '')
    }
  };
}

/**
 * Shared WhatsApp send gate + pre-recorded message + safe retry policy.
 */
export async function sendWhatsAppMessage(
  supabase,
  {
    conversationId,
    messageType = 'text',
    textBody = '',
    templateName = '',
    templateLanguage = 'en',
    templateComponents = [],
    senderKind = 'staff',
    senderName = '',
    isAutomation = false,
    clientSendId = '',
    nowMs = Date.now()
  },
  {
    fetchImpl = globalThis.fetch,
    accessToken = process.env.WHATSAPP_ACCESS_TOKEN,
    phoneNumberId = process.env.WHATSAPP_PHONE_NUMBER_ID || DEFAULT_WHATSAPP_PHONE_NUMBER_ID,
    maxRetries = 2,
    retryDelayMs = 100
  } = {}
) {
  if (!conversationId) {
    throw new Error('conversationId is required.');
  }

  // 1. Load whatsapp_settings (single row)
  const { data: settings, error: settingsErr } = await supabase
    .from('whatsapp_settings')
    .select('*')
    .eq('id', 'default')
    .maybeSingle();

  if (settingsErr) {
    throw new Error(`Failed to load whatsapp_settings: ${settingsErr.message}`);
  }
  if (!settings) {
    throw new Error('whatsapp_settings default row not found.');
  }

  // 2. Load conversation
  const { data: conv, error: convErr } = await supabase
    .from('whatsapp_conversations')
    .select('*')
    .eq('id', conversationId)
    .maybeSingle();

  if (convErr) {
    throw new Error(`Failed to load whatsapp_conversations: ${convErr.message}`);
  }
  if (!conv) {
    throw new Error(`Conversation "${conversationId}" not found.`);
  }

  // 3. Policy checks (in one place)
  if (isAutomation && !settings.automation_enabled) {
    return { sent: false, blocked: true, reason: 'automation_disabled' };
  }

  if (conv.opted_out) {
    return { sent: false, blocked: true, reason: 'opted_out' };
  }

  const normPhone = normalizeWhatsAppPhone(conv.phone);

  // Check whatsapp_exclusions
  if (normPhone) {
    const { data: excl, error: exclErr } = await supabase
      .from('whatsapp_exclusions')
      .select('id, phone, reason')
      .eq('phone', normPhone)
      .maybeSingle();

    if (exclErr) {
      throw new Error(`Failed to check whatsapp_exclusions: ${exclErr.message}`);
    }
    if (excl) {
      return { sent: false, blocked: true, reason: 'excluded', exclusionReason: excl.reason };
    }
  }

  // Test mode check: applies to ALL sends, including staff replies
  if (settings.test_mode) {
    const allowedTests = new Set(
      (settings.test_numbers || []).map((n) => normalizeWhatsAppPhone(n)).filter(Boolean)
    );
    if (!normPhone || !allowedTests.has(normPhone)) {
      return { sent: false, blocked: true, reason: 'test_mode_blocked' };
    }
  }

  // 24-hour customer service window check: free text allowed only within 24h of last_incoming_at
  if (messageType !== 'template' && !isWithin24HourWindow(conv.last_incoming_at, nowMs)) {
    return { sent: false, blocked: true, reason: 'outside_24h_window' };
  }

  const recipient = normPhone || conv.meta_user_id;
  if (!recipient) {
    return { sent: false, blocked: true, reason: 'missing_recipient' };
  }

  if (!accessToken) {
    throw new Error('WHATSAPP_ACCESS_TOKEN is not configured.');
  }

  // 4. Idempotent pre-send recording in whatsapp_messages BEFORE calling Meta
  const sendKey =
    clientSendId ||
    `send-${conversationId}-${crypto.randomUUID()}`;

  if (clientSendId) {
    const { data: existingMsg, error: existingErr } = await supabase
      .from('whatsapp_messages')
      .select('id, wa_message_id, delivery_status')
      .eq('client_send_id', clientSendId)
      .maybeSingle();

    if (existingErr) {
      throw new Error(`Failed to check existing send: ${existingErr.message}`);
    }
    if (existingMsg) {
      return {
        sent: existingMsg.delivery_status === 'sent' || existingMsg.delivery_status === 'delivered' || existingMsg.delivery_status === 'read',
        duplicateSendBlocked: true,
        messageId: existingMsg.id,
        waMessageId: existingMsg.wa_message_id,
        deliveryStatus: existingMsg.delivery_status
      };
    }
  }

  const msgId = `wamsg-${Date.now()}-${crypto.randomBytes(4).toString('hex')}`;
  const nowIso = new Date(nowMs).toISOString();
  const displayBody =
    messageType === 'template' ? `[Template: ${templateName}]` : String(textBody || '');

  const { error: preInsertErr } = await supabase.from('whatsapp_messages').insert({
    id: msgId,
    conversation_id: conversationId,
    lead_id: conv.lead_id || null,
    client_send_id: sendKey,
    direction: 'outbound',
    message_type: messageType,
    text_body: displayBody,
    delivery_status: 'pending',
    sender_kind: isAutomation ? 'automation' : senderKind,
    sender_name: senderName || (isAutomation ? 'Automation' : 'Staff'),
    created_at: nowIso
  });

  if (preInsertErr) {
    throw new Error(`Failed to record WhatsApp send before calling Meta: ${preInsertErr.message}`);
  }

  // 5. Call Meta Cloud API; retry ONLY clear non-acceptance failures (429 / 5xx JSON)
  const url = `${GRAPH_BASE_URL}/${encodeURIComponent(phoneNumberId)}/messages`;
  const apiBody = buildMetaSendPayload(recipient, {
    messageType,
    textBody,
    templateName,
    templateLanguage,
    templateComponents
  });

  let attempt = 0;
  let lastErrorText = '';

  while (attempt <= maxRetries) {
    attempt++;
    let response;
    try {
      response = await fetchImpl(url, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${accessToken}`,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify(apiBody)
      });
    } catch (netErr) {
      // Network error/timeout: unclear whether Meta accepted the message -> do NOT resend!
      lastErrorText = redactSyncErrorMessage(netErr?.message || 'Network timeout / unclear result');
      await supabase
        .from('whatsapp_messages')
        .update({ delivery_status: 'uncertain', error_message: lastErrorText })
        .eq('id', msgId);
      await supabase
        .from('whatsapp_conversations')
        .update({
          needs_review: true,
          review_reason: `Uncertain WhatsApp send (${lastErrorText}) — verify before resending`,
          updated_at: new Date().toISOString()
        })
        .eq('id', conversationId);
      return { sent: false, uncertain: true, messageId: msgId, error: lastErrorText };
    }

    let parsed = null;
    let rawText = '';
    try {
      rawText = await response.text();
      parsed = rawText ? JSON.parse(rawText) : null;
    } catch {
      parsed = null;
    }

    if (response.ok && parsed?.messages?.[0]?.id) {
      const waMessageId = String(parsed.messages[0].id);
      const sentAtIso = new Date().toISOString();
      await supabase
        .from('whatsapp_messages')
        .update({
          wa_message_id: waMessageId,
          delivery_status: 'sent',
          delivery_status_at: sentAtIso,
          raw_payload: parsed
        })
        .eq('id', msgId);

      await supabase
        .from('whatsapp_conversations')
        .update({ last_outgoing_at: sentAtIso, updated_at: sentAtIso })
        .eq('id', conversationId);

      return { sent: true, messageId: msgId, waMessageId, deliveryStatus: 'sent' };
    }

    // Response was 200 OK but malformed/missing message ID -> unclear result, never resend
    if (response.ok && !parsed?.messages?.[0]?.id) {
      lastErrorText = 'Unclear 200 response from Meta (missing message id)';
      await supabase
        .from('whatsapp_messages')
        .update({ delivery_status: 'uncertain', error_message: lastErrorText })
        .eq('id', msgId);
      await supabase
        .from('whatsapp_conversations')
        .update({ needs_review: true, review_reason: lastErrorText, updated_at: new Date().toISOString() })
        .eq('id', conversationId);
      return { sent: false, uncertain: true, messageId: msgId, error: lastErrorText };
    }

    const metaErrCode = Number(parsed?.error?.code);
    const isClearRetryable =
      response.status === 429 ||
      (response.status >= 500 && parsed !== null) ||
      RETRYABLE_META_ERROR_CODES.has(metaErrCode);

    lastErrorText = redactSyncErrorMessage(
      parsed?.error?.message || `HTTP ${response.status}: ${rawText.slice(0, 150)}`
    );

    if (isClearRetryable && attempt <= maxRetries) {
      if (retryDelayMs > 0) {
        await new Promise((r) => setTimeout(r, retryDelayMs * attempt));
      }
      continue;
    }

    // Permanent failure (or retries exhausted after clear rejection)
    await supabase
      .from('whatsapp_messages')
      .update({ delivery_status: 'failed', error_message: lastErrorText, raw_payload: parsed || {} })
      .eq('id', msgId);

    return { sent: false, failed: true, messageId: msgId, error: lastErrorText };
  }

  return { sent: false, failed: true, messageId: msgId, error: lastErrorText };
}
