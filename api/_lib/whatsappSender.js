// api/_lib/whatsappSender.js
// Shared server-side WhatsApp Cloud API sender.
// Enforces automation switch, active/needs_review state, test mode, exclusions,
// opt-out, and 24-hour window in one place.

import crypto from 'node:crypto';
import { GRAPH_BASE_URL, redactSyncErrorMessage } from './metaLeadService.js';

export const DEFAULT_WHATSAPP_PHONE_NUMBER_ID = '1049882438210789';
const TWENTY_FOUR_HOURS_MS = 24 * 60 * 60 * 1000;

export const STATUS_RANK = {
  pending: 0,
  sent: 1,
  delivered: 2,
  read: 3,
  failed: 1,
  uncertain: 0,
  received: 3
};

// Retry ONLY HTTP 429 or documented Meta rate-limit codes that mean message was not accepted
const RATE_LIMIT_META_CODES = new Set([4, 17, 80007, 130429, 131056]);

export function redactWhatsAppError(message, accessToken = process.env.WHATSAPP_ACCESS_TOKEN) {
  let text = redactSyncErrorMessage(message);
  const tok = String(accessToken || '').trim();
  if (tok) {
    text = text.split(tok).join('[REDACTED_WHATSAPP_TOKEN]');
  }
  return text;
}

export function redactObject(obj, accessToken = process.env.WHATSAPP_ACCESS_TOKEN) {
  if (!obj || typeof obj !== 'object') return obj;
  try {
    return JSON.parse(redactWhatsAppError(JSON.stringify(obj), accessToken));
  } catch {
    return {};
  }
}

export function normalizeWhatsAppPhone(raw, { fromMeta = false } = {}) {
  const str = String(raw || '').trim();
  if (!str) return '';
  const digits = str.replace(/\D/g, '');
  if (!digits) return '';

  // Numbers from Meta (from, wa_id, to) already include country code; strip leading 00 (#16)
  if (fromMeta) {
    const clean = digits.replace(/^00+/, '');
    return clean ? `+${clean}` : '';
  }

  // Stored number starting with + or 00 keeps its country code (strip leading 00)
  if (str.startsWith('+') || str.startsWith('00')) {
    const rest = digits.replace(/^00+/, '');
    return rest ? `+${rest}` : '';
  }

  // Add +91 ONLY to 10-digit Indian mobile (6-9), 0 + those 10 digits, or 91 + those 10 digits (#5)
  if (/^[6-9]\d{9}$/.test(digits)) return `+91${digits}`;
  if (/^0[6-9]\d{9}$/.test(digits)) return `+91${digits.slice(1)}`;
  if (/^91[6-9]\d{9}$/.test(digits)) return `+91${digits.slice(2)}`;

  // Unclear number: do not guess a country
  return '';
}

export async function addWhatsAppExclusion(supabase, { phone, reason = '' }) {
  const norm = normalizeWhatsAppPhone(phone);
  if (!norm) {
    return {
      ok: false,
      error: 'Enter a valid phone number with country code (for example +65...) or a 10-digit Indian mobile number.'
    };
  }
  const { data, error } = await supabase
    .from('whatsapp_exclusions')
    .insert({
      id: `waex-${Date.now()}-${crypto.randomBytes(4).toString('hex')}`,
      phone: norm,
      reason: String(reason || '').trim(),
      created_at: new Date().toISOString()
    })
    .select('*')
    .single();
  if (error) {
    if (error.code === '23505') {
      return {
        ok: false,
        duplicate: true,
        error: `This number (${norm}) is already in the WhatsApp exclusion list.`
      };
    }
    return { ok: false, error: error.message || 'Failed to add WhatsApp exclusion.' };
  }
  return { ok: true, exclusion: data };
}

export function isWithin24HourWindow(lastIncomingAt, nowMs = Date.now()) {
  if (!lastIncomingAt) return false;
  const ms = Date.parse(String(lastIncomingAt));
  if (!Number.isFinite(ms)) return false;
  return nowMs - ms <= TWENTY_FOUR_HOURS_MS && ms - nowMs <= 60 * 1000;
}

function buildMetaSendPayload(
  { normPhone, metaUserId },
  {
    messageType,
    textBody,
    templateName,
    templateLanguage = 'en',
    templateComponents = [],
    buttons = [],
    listButtonText = 'Select',
    sections = []
  }
) {
  const targetField = normPhone
    ? { to: String(normPhone).replace(/^\+/, '') }
    : { recipient: String(metaUserId) };

  if (messageType === 'template') {
    return {
      messaging_product: 'whatsapp',
      ...targetField,
      type: 'template',
      template: {
        name: templateName,
        language: { code: templateLanguage },
        ...(templateComponents.length > 0 ? { components: templateComponents } : {})
      }
    };
  }

  if (messageType === 'interactive_buttons') {
    return {
      messaging_product: 'whatsapp',
      recipient_type: 'individual',
      ...targetField,
      type: 'interactive',
      interactive: {
        type: 'button',
        body: { text: String(textBody || '').slice(0, 1024) },
        action: {
          buttons: (buttons || []).slice(0, 3).map((b) => ({
            type: 'reply',
            reply: {
              id: String(b.id).slice(0, 256),
              title: String(b.title).slice(0, 20)
            }
          }))
        }
      }
    };
  }

  if (messageType === 'interactive_list') {
    let remainingRows = 10;
    const boundedSections = (sections || []).slice(0, 10).map((sec) => {
      const rows = (sec.rows || []).slice(0, remainingRows).map((r) => ({
        id: String(r.id).slice(0, 200),
        title: String(r.title).slice(0, 24),
        ...(r.description ? { description: String(r.description).slice(0, 72) } : {})
      }));
      remainingRows -= rows.length;
      return {
        title: String(sec.title || 'Options').slice(0, 24),
        rows
      };
    }).filter((s) => s.rows.length > 0);

    return {
      messaging_product: 'whatsapp',
      recipient_type: 'individual',
      ...targetField,
      type: 'interactive',
      interactive: {
        type: 'list',
        body: { text: String(textBody || '').slice(0, 4096) },
        action: {
          button: String(listButtonText || 'Select').slice(0, 20),
          sections: boundedSections
        }
      }
    };
  }

  return {
    messaging_product: 'whatsapp',
    recipient_type: 'individual',
    ...targetField,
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
    buttons = [],
    listButtonText = 'Select',
    sections = [],
    senderKind = 'staff',
    senderName = '',
    isAutomation = false,
    allowOptOutConfirmation = false,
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
    throw new Error(`Failed to load whatsapp_settings: ${redactWhatsAppError(settingsErr.message, accessToken)}`);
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
    throw new Error(`Failed to load whatsapp_conversations: ${redactWhatsAppError(convErr.message, accessToken)}`);
  }
  if (!conv) {
    throw new Error(`Conversation "${conversationId}" not found.`);
  }

  // 3. Policy checks (in one place)
  if (isAutomation) {
    if (!settings.automation_enabled) {
      return { sent: false, blocked: true, reason: 'automation_disabled' };
    }
    if (!allowOptOutConfirmation) {
      if (conv.automation_status !== 'active') {
        return { sent: false, blocked: true, reason: `conversation_${conv.automation_status}` };
      }
      if (conv.needs_review) {
        return { sent: false, blocked: true, reason: 'conversation_needs_review' };
      }
    }
  }

  if (conv.opted_out && !allowOptOutConfirmation) {
    return { sent: false, blocked: true, reason: 'opted_out' };
  }

  const normPhone = normalizeWhatsAppPhone(conv.phone);

  // Check whatsapp_exclusions comparing normalised phone numbers
  if (normPhone) {
    const { data: allExcl, error: exclErr } = await supabase
      .from('whatsapp_exclusions')
      .select('id, phone, reason');

    if (exclErr) {
      throw new Error(`Failed to check whatsapp_exclusions: ${redactWhatsAppError(exclErr.message, accessToken)}`);
    }
    const matchedExcl = (allExcl || []).find(
      (row) => normalizeWhatsAppPhone(row.phone) === normPhone
    );
    if (matchedExcl) {
      return { sent: false, blocked: true, reason: 'excluded', exclusionReason: matchedExcl.reason };
    }
  }

  const cleanMetaId = String(conv.meta_user_id || '').trim();

  // Test mode check: applies to ALL sends, including staff replies
  if (settings.test_mode) {
    const rawAllowed = new Set((settings.test_numbers || []).map((n) => String(n || '').trim()).filter(Boolean));
    const allowedTests = new Set(
      (settings.test_numbers || []).map((n) => normalizeWhatsAppPhone(n)).filter(Boolean)
    );
    const phoneAllowed = normPhone && allowedTests.has(normPhone);
    const metaAllowed = !normPhone && cleanMetaId && rawAllowed.has(cleanMetaId);
    if (!phoneAllowed && !metaAllowed) {
      return { sent: false, blocked: true, reason: 'test_mode_blocked' };
    }
  }

  // 24-hour customer service window check: free text allowed only within 24h of last_incoming_at
  if (messageType !== 'template' && !isWithin24HourWindow(conv.last_incoming_at, nowMs)) {
    return { sent: false, blocked: true, reason: 'outside_24h_window' };
  }

  if (!normPhone && !cleanMetaId) {
    return { sent: false, blocked: true, reason: 'missing_recipient' };
  }

  if (!accessToken) {
    throw new Error('WHATSAPP_ACCESS_TOKEN is not configured.');
  }

  // A person replying takes the chat over. Stopped and completed chats are left as they are.
  const pauseIfStaff = async () => {
    if (isAutomation) return;
    const { error: pauseErr } = await supabase
      .from('whatsapp_conversations')
      .update({ automation_status: 'paused', updated_at: new Date().toISOString() })
      .eq('id', conversationId)
      .eq('automation_status', 'active');
    if (pauseErr) {
      throw new Error(`Message sent, but automation could not be paused: ${redactWhatsAppError(pauseErr.message, accessToken)}`);
    }
  };

  // 4. Idempotent pre-send recording in whatsapp_messages BEFORE calling Meta
  const sendKey = clientSendId || `send-${conversationId}-${crypto.randomUUID()}`;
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
    if (preInsertErr.code === '23505' && clientSendId) {
      const { data: existingMsg, error: existingErr } = await supabase
        .from('whatsapp_messages')
        .select('id, wa_message_id, delivery_status, error_message')
        .eq('client_send_id', clientSendId)
        .maybeSingle();

      if (existingErr || !existingMsg) {
        throw new Error(`Failed to fetch duplicate clientSendId record: ${redactWhatsAppError(existingErr?.message || 'Not found', accessToken)}`);
      }
      // A retried staff reply that did go out (or may have) still pauses the chat
      if (['sent', 'delivered', 'read', 'uncertain'].includes(existingMsg.delivery_status)) {
        await pauseIfStaff();
      }
      return {
        sent: ['sent', 'delivered', 'read'].includes(existingMsg.delivery_status),
        duplicateSendBlocked: true,
        messageId: existingMsg.id,
        waMessageId: existingMsg.wa_message_id,
        deliveryStatus: existingMsg.delivery_status
      };
    }
    throw new Error(`Failed to record WhatsApp send before calling Meta: ${redactWhatsAppError(preInsertErr.message, accessToken)}`);
  }

  // 5. Call Meta Cloud API; retry ONLY HTTP 429 or documented Meta rate-limit codes
  const url = `${GRAPH_BASE_URL}/${encodeURIComponent(phoneNumberId)}/messages`;
  const apiBody = buildMetaSendPayload(
    { normPhone, metaUserId: cleanMetaId },
    { messageType, textBody, templateName, templateLanguage, templateComponents, buttons, listButtonText, sections }
  );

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
      lastErrorText = redactWhatsAppError(netErr?.message || 'Network timeout / unclear result', accessToken);
      await markUncertainSend(supabase, msgId, conversationId, lastErrorText);
      await pauseIfStaff();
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
      const safeRawPayload = redactObject(parsed, accessToken);

      // Atomically save wa_message_id first, apply any pending status, then delete it (A4)
      const { data: finData, error: finErr } = await supabase
        .rpc('finalize_whatsapp_send', {
          p_msg_id: msgId,
          p_wa_message_id: waMessageId,
          p_raw_payload: safeRawPayload,
          p_status_at: new Date().toISOString()
        })
        .single();

      if (finErr || !finData) {
        const saveErrText = redactWhatsAppError(
          finErr?.message || 'Failed to save Meta message ID after send',
          accessToken
        );
        await markUncertainSend(supabase, msgId, conversationId, saveErrText, waMessageId);
        await pauseIfStaff();
        return { sent: false, uncertain: true, messageId: msgId, waMessageId, error: saveErrText };
      }

      const finalStatus = finData.delivery_status || 'sent';
      const finalStatusAt = finData.delivery_status_at || new Date().toISOString();

      await supabase.rpc('record_whatsapp_conversation_activity', {
        p_conv_id: conversationId,
        p_unread_delta: 0,
        p_incoming_at: null,
        p_outgoing_at: finalStatusAt,
        p_contact_name: null,
        p_meta_user_id: null,
        p_pause_automation: false
      });

      // Automatic messages must NOT increment journey_whatsapp_count; staff messages count once
      if (!isAutomation && (senderKind === 'staff' || senderKind === 'phone_app') && conv.lead_id) {
        await supabase.rpc('increment_lead_whatsapp_count', { p_lead_id: conv.lead_id });
      }

      await pauseIfStaff();
      return { sent: true, messageId: msgId, waMessageId, deliveryStatus: finalStatus };
    }

    if (response.ok && !parsed?.messages?.[0]?.id) {
      lastErrorText = 'Unclear 200 response from Meta (missing message id)';
      await markUncertainSend(supabase, msgId, conversationId, lastErrorText);
      await pauseIfStaff();
      return { sent: false, uncertain: true, messageId: msgId, error: lastErrorText };
    }

    const metaErrCode = Number(parsed?.error?.code);
    const isRateLimit = response.status === 429 || RATE_LIMIT_META_CODES.has(metaErrCode);

    lastErrorText = redactWhatsAppError(
      parsed?.error?.message || `HTTP ${response.status}: ${rawText.slice(0, 150)}`,
      accessToken
    );

    if (isRateLimit && attempt <= maxRetries) {
      if (retryDelayMs > 0) {
        await new Promise((r) => setTimeout(r, retryDelayMs * attempt));
      }
      continue;
    }

    // Every 5xx or unclear non-4xx server error is uncertain -> flag for person, do NOT resend
    if (response.status >= 500 || (response.status !== 400 && response.status !== 401 && response.status !== 403 && response.status !== 404 && !isRateLimit)) {
      await markUncertainSend(supabase, msgId, conversationId, lastErrorText);
      await pauseIfStaff();
      return { sent: false, uncertain: true, messageId: msgId, error: lastErrorText };
    }

    // Clear 4xx permanent failure (or exhausted rate-limit retries)
    await supabase
      .from('whatsapp_messages')
      .update({
        delivery_status: 'failed',
        error_message: lastErrorText,
        raw_payload: redactObject(parsed || {}, accessToken)
      })
      .eq('id', msgId);

    try {
      await supabase.from('notifications').insert({
        id: `notif-wafail-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`,
        title: 'WhatsApp Message Failed',
        content: `Failed to send WhatsApp message to ${conv.phone || conv.id}: ${lastErrorText}`,
        read: false,
        created_at: new Date().toISOString()
      });
    } catch {
      // Non-fatal
    }

    return { sent: false, failed: true, messageId: msgId, error: lastErrorText };
  }

  return { sent: false, failed: true, messageId: msgId, error: lastErrorText };
}

async function markUncertainSend(supabase, msgId, conversationId, errorText, waMessageId = '') {
  await supabase
    .from('whatsapp_messages')
    .update({
      delivery_status: 'uncertain',
      error_message: errorText,
      ...(waMessageId ? { wa_message_id: waMessageId } : {})
    })
    .eq('id', msgId);
  await supabase
    .from('whatsapp_conversations')
    .update({
      needs_review: true,
      review_reason: `Uncertain WhatsApp send (${errorText}) — verify before resending`,
      updated_at: new Date().toISOString()
    })
    .eq('id', conversationId);
  try {
    await supabase.from('notifications').insert({
      id: `notif-waunc-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`,
      title: 'WhatsApp Message Uncertain (Needs Review)',
      content: `Uncertain WhatsApp send for conversation ${conversationId}: ${errorText}`,
      read: false,
      created_at: new Date().toISOString()
    });
  } catch {
    // Non-fatal
  }
}
