// api/_lib/whatsappWebhookService.js
// Processes Meta WhatsApp Cloud API webhooks:
// - Saves raw events first (whatsapp_events)
// - Handles messages (text, button_reply, list_reply, media), statuses, and smb_message_echoes
// - Matches/creates/flags leads via normalised phone (Indian & international) or BSUID
// - Idempotent against repeated, simultaneous, and out-of-order deliveries

import crypto from 'node:crypto';
import { DEFAULT_WHATSAPP_PHONE_NUMBER_ID, normalizeWhatsAppPhone } from './whatsappSender.js';

const STATUS_RANK = {
  pending: 0,
  sent: 1,
  delivered: 2,
  read: 3,
  failed: 1,
  uncertain: 0,
  received: 3
};

function unixSecToIso(sec) {
  const n = Number(sec);
  if (Number.isFinite(n) && n > 0) {
    return new Date(n * 1000).toISOString();
  }
  return new Date().toISOString();
}

function isNewerIso(candidateIso, currentIso) {
  if (!currentIso) return true;
  const cMs = Date.parse(candidateIso);
  const curMs = Date.parse(currentIso);
  if (!Number.isFinite(cMs)) return false;
  if (!Number.isFinite(curMs)) return true;
  return cMs > curMs;
}

export function extractMessageContent(msg) {
  const type = String(msg?.type || 'unknown');
  let textBody = '';
  let mediaUrl = null;

  if (type === 'text') {
    textBody = String(msg.text?.body || '');
  } else if (type === 'interactive') {
    const itype = msg.interactive?.type;
    if (itype === 'button_reply') {
      textBody = String(msg.interactive.button_reply?.title || msg.interactive.button_reply?.id || '');
    } else if (itype === 'list_reply') {
      textBody = String(msg.interactive.list_reply?.title || msg.interactive.list_reply?.id || '');
    } else {
      textBody = JSON.stringify(msg.interactive || {});
    }
  } else if (type === 'button') {
    textBody = String(msg.button?.text || msg.button?.payload || '');
  } else if (['image', 'video', 'audio', 'document', 'sticker'].includes(type)) {
    const mediaObj = msg[type] || {};
    mediaUrl = mediaObj.id ? `meta-media://${mediaObj.id}` : null;
    textBody = String(mediaObj.caption || `[${type}]`);
  } else {
    textBody = `[${type}]`;
  }

  return { messageType: type, textBody, mediaUrl };
}

async function getDefaultAssignee(supabase) {
  try {
    const { data } = await supabase
      .from('whatsapp_settings')
      .select('default_assignee')
      .eq('id', 'default')
      .maybeSingle();
    return data?.default_assignee || 'Yameen';
  } catch {
    return 'Yameen';
  }
}

/**
 * Find matching leads by normalised phone number (supports Indian & non-Indian numbers).
 * Returns { status: 'none' | 'one' | 'multiple' | 'no_phone', matches: Lead[] }
 */
export async function findLeadsByNormalisedPhone(supabase, normPhone) {
  if (!normPhone) return { status: 'no_phone', matches: [] };
  const digits = normPhone.replace(/\D/g, '');
  if (digits.length < 6) return { status: 'no_phone', matches: [] };

  const suffix = digits.slice(-4);
  const { data: candidates, error } = await supabase
    .from('leads')
    .select('id, full_name, phone, assigned_salesperson, crm_stage, program_id')
    .ilike('phone', `%${suffix}%`)
    .limit(50);

  if (error) {
    throw new Error(`Lead lookup failed: ${error.message}`);
  }

  const exactMatches = (candidates || []).filter(
    (row) => normalizeWhatsAppPhone(row.phone) === normPhone
  );

  if (exactMatches.length === 0) return { status: 'none', matches: [] };
  if (exactMatches.length === 1) return { status: 'one', matches: exactMatches };
  return { status: 'multiple', matches: exactMatches };
}

async function findOrCreateConversation(supabase, { phone, metaUserId, contactName, createLeadIfMissing = true }) {
  const normPhone = normalizeWhatsAppPhone(phone);
  const cleanMetaId = String(metaUserId || '').trim();

  // 1. Try existing conversation by phone or meta_user_id
  if (normPhone) {
    const { data: byPhone } = await supabase
      .from('whatsapp_conversations')
      .select('*')
      .eq('phone', normPhone)
      .maybeSingle();
    if (byPhone) return byPhone;
  }
  if (cleanMetaId) {
    const { data: byMeta } = await supabase
      .from('whatsapp_conversations')
      .select('*')
      .eq('meta_user_id', cleanMetaId)
      .maybeSingle();
    if (byMeta) return byMeta;
  }

  // 2. Resolve or create LeadOS lead
  let leadId = null;
  let assignee = null;
  let automationStatus = 'active';
  let needsReview = false;
  let reviewReason = '';

  if (!normPhone) {
    needsReview = true;
    reviewReason = 'Incoming WhatsApp event has no phone number (Meta user ID only)';
  } else {
    const matchRes = await findLeadsByNormalisedPhone(supabase, normPhone);
    if (matchRes.status === 'one') {
      // Link existing lead without modifying its details, assignee, stage, or history
      leadId = matchRes.matches[0].id;
      assignee = matchRes.matches[0].assigned_salesperson || null;
    } else if (matchRes.status === 'multiple') {
      // Multiple matches: link NO lead, pause automation, flag for admin review, notify admin
      leadId = null;
      automationStatus = 'paused';
      needsReview = true;
      reviewReason = `Multiple LeadOS leads matched phone (${matchRes.matches.map((m) => m.id).join(', ')})`;

      try {
        await supabase.from('notifications').insert({
          id: `notif-wa-dup-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`,
          title: 'WhatsApp Multiple Lead Match',
          content: `Incoming WhatsApp chat (${normPhone}) matched multiple leads: ${matchRes.matches.map((m) => m.id).join(', ')}. Automation paused.`,
          read: false,
          action_url: '/leads',
          created_at: new Date().toISOString()
        });
      } catch {
        // Non-fatal if notifications table unavailable
      }
    } else if (matchRes.status === 'none' && createLeadIfMissing) {
      const defaultAssignee = await getDefaultAssignee(supabase);
      const nowIso = new Date().toISOString();
      const firstCallDueIso = new Date(Date.now() + 5 * 60_000).toISOString();
      const newLeadId = `wa-lead-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`;

      const { data: ingested, error: ingestErr } = await supabase
        .rpc('ingest_leados_lead', {
          lead_payload: {
            id: newLeadId,
            full_name: contactName || 'WhatsApp Lead',
            phone: normPhone,
            email: '',
            source: 'WhatsApp',
            program_id: 'ai-pm',
            program_name: 'AI-Native Product Management',
            assigned_salesperson: defaultAssignee,
            crm_stage: 'New Lead',
            status: 'New Lead',
            lead_temperature: 'Warm',
            temperature: 'Warm',
            last_contacted: 'Not Contacted',
            date_captured: nowIso,
            created_at: nowIso,
            journey_entered_at: nowIso,
            next_step: 'First call',
            next_step_at: firstCallDueIso,
            next_step_type: 'Call',
            updated_at: nowIso
          }
        })
        .single();

      if (ingestErr) {
        // If 21000 happens during concurrent lead creation, pause & flag instead of crashing
        if (ingestErr.code === '21000') {
          leadId = null;
          automationStatus = 'paused';
          needsReview = true;
          reviewReason = 'Multiple LeadOS leads matched during ingestion';
        } else {
          throw new Error(`ingest_leados_lead failed for WhatsApp lead: ${ingestErr.message}`);
        }
      } else if (ingested) {
        leadId = ingested.lead_id;
        assignee = ingested.assigned_to || defaultAssignee;
      }
    }
  }

  // 3. Insert conversation (handle 23505 race condition cleanly)
  const convId = `waconv-${Date.now()}-${crypto.randomBytes(4).toString('hex')}`;
  const nowIso = new Date().toISOString();

  const { data: inserted, error: insertErr } = await supabase
    .from('whatsapp_conversations')
    .insert({
      id: convId,
      phone: normPhone || null,
      meta_user_id: cleanMetaId || null,
      contact_name: contactName || '',
      lead_id: leadId,
      assignee,
      automation_status: automationStatus,
      needs_review: needsReview,
      review_reason: reviewReason,
      created_at: nowIso,
      updated_at: nowIso
    })
    .select('*')
    .single();

  if (insertErr) {
    if (insertErr.code === '23505') {
      if (normPhone) {
        const { data: existing } = await supabase
          .from('whatsapp_conversations')
          .select('*')
          .eq('phone', normPhone)
          .maybeSingle();
        if (existing) return existing;
      }
      if (cleanMetaId) {
        const { data: existing } = await supabase
          .from('whatsapp_conversations')
          .select('*')
          .eq('meta_user_id', cleanMetaId)
          .maybeSingle();
        if (existing) return existing;
      }
    }
    throw new Error(`Failed to create whatsapp_conversations row: ${insertErr.message}`);
  }

  return inserted;
}

async function handleStatusUpdate(supabase, st) {
  const wamid = String(st?.id || '').trim();
  const nextStatus = String(st?.status || '').trim().toLowerCase();
  if (!wamid || !['sent', 'delivered', 'read', 'failed'].includes(nextStatus)) {
    return { updated: false, reason: 'invalid_status_payload' };
  }

  const { data: msg, error: selErr } = await supabase
    .from('whatsapp_messages')
    .select('id, delivery_status, delivery_status_at')
    .eq('wa_message_id', wamid)
    .maybeSingle();

  if (selErr) {
    throw new Error(`Failed to fetch message for status update: ${selErr.message}`);
  }
  if (!msg) {
    return { updated: false, reason: 'message_not_found' };
  }

  const currentRank = STATUS_RANK[msg.delivery_status] ?? 0;
  const nextRank = STATUS_RANK[nextStatus] ?? 0;

  // Never move delivery status backwards (and never let failed overwrite delivered/read)
  if (nextStatus === 'failed' && currentRank >= STATUS_RANK.delivered) {
    return { updated: false, reason: 'ignored_stale_failed' };
  }
  if (nextStatus !== 'failed' && nextRank <= currentRank) {
    return { updated: false, reason: 'ignored_out_of_order_status' };
  }

  const statusIso = unixSecToIso(st.timestamp);
  const errorMsg =
    nextStatus === 'failed'
      ? (st.errors || []).map((e) => e.title || e.message || e.code).filter(Boolean).join('; ') || 'Delivery failed'
      : '';

  const { error: updErr } = await supabase
    .from('whatsapp_messages')
    .update({
      delivery_status: nextStatus,
      delivery_status_at: statusIso,
      ...(errorMsg ? { error_message: errorMsg } : {})
    })
    .eq('id', msg.id);

  if (updErr) {
    throw new Error(`Failed to update delivery status: ${updErr.message}`);
  }
  return { updated: true, status: nextStatus };
}

async function processChange(supabase, change, expectedPhoneNumberId) {
  const field = String(change?.field || '');
  const value = change?.value || {};
  const metaPhoneId = String(value.metadata?.phone_number_id || '');

  if (metaPhoneId !== String(expectedPhoneNumberId)) {
    return { ignored: true, reason: 'phone_number_id_mismatch' };
  }

  const contacts = Array.isArray(value.contacts) ? value.contacts : [];
  const results = [];

  if (field === 'messages' && Array.isArray(value.messages)) {
    for (const msg of value.messages) {
      const wamid = String(msg?.id || '').trim();
      if (!wamid) continue;

      const contact =
        contacts.find((c) => (msg.from && c.wa_id === msg.from) || (msg.from_user_id && c.user_id === msg.from_user_id)) ||
        contacts[0] ||
        {};
      const phone = msg.from || contact.wa_id || '';
      const metaUserId = msg.from_user_id || contact.user_id || '';
      const contactName = contact.profile?.name || '';
      const msgIso = unixSecToIso(msg.timestamp);
      const { messageType, textBody, mediaUrl } = extractMessageContent(msg);

      const conv = await findOrCreateConversation(supabase, {
        phone,
        metaUserId,
        contactName,
        createLeadIfMissing: true
      });

      const { error: msgErr } = await supabase.from('whatsapp_messages').insert({
        id: `wamsg-${Date.now()}-${crypto.randomBytes(4).toString('hex')}`,
        conversation_id: conv.id,
        lead_id: conv.lead_id || null,
        wa_message_id: wamid,
        direction: 'inbound',
        message_type: messageType,
        text_body: textBody,
        media_url: mediaUrl,
        raw_payload: msg,
        delivery_status: 'received',
        delivery_status_at: msgIso,
        sender_kind: 'lead',
        sender_name: contactName || normalizeWhatsAppPhone(phone) || metaUserId || 'Lead',
        meta_timestamp: msgIso,
        created_at: msgIso
      });

      if (msgErr) {
        if (msgErr.code === '23505') {
          results.push({ type: 'message', wamid, duplicate: true });
          continue;
        }
        throw new Error(`Failed to save inbound WhatsApp message: ${msgErr.message}`);
      }

      const convUpdates = {
        unread_count: (conv.unread_count || 0) + 1,
        updated_at: new Date().toISOString()
      };
      if (isNewerIso(msgIso, conv.last_incoming_at)) {
        convUpdates.last_incoming_at = msgIso;
      }
      if (contactName && !conv.contact_name) {
        convUpdates.contact_name = contactName;
      }
      if (metaUserId && !conv.meta_user_id) {
        convUpdates.meta_user_id = metaUserId;
      }

      await supabase.from('whatsapp_conversations').update(convUpdates).eq('id', conv.id);
      results.push({ type: 'message', wamid, conversationId: conv.id });
    }
  }

  if (field === 'smb_message_echoes' && Array.isArray(value.message_echoes)) {
    for (const echo of value.message_echoes) {
      const wamid = String(echo?.id || '').trim();
      if (!wamid) continue;

      const contact = contacts[0] || {};
      const phone = contact.wa_id || echo.to || '';
      const metaUserId = contact.user_id || echo.to_user_id || '';
      const contactName = contact.profile?.name || '';
      const echoIso = unixSecToIso(echo.timestamp);
      const { messageType, textBody, mediaUrl } = extractMessageContent(echo);

      const conv = await findOrCreateConversation(supabase, {
        phone,
        metaUserId,
        contactName,
        createLeadIfMissing: true
      });

      const { error: echoErr } = await supabase.from('whatsapp_messages').insert({
        id: `wamsg-${Date.now()}-${crypto.randomBytes(4).toString('hex')}`,
        conversation_id: conv.id,
        lead_id: conv.lead_id || null,
        wa_message_id: wamid,
        direction: 'outbound',
        message_type: messageType,
        text_body: textBody,
        media_url: mediaUrl,
        raw_payload: echo,
        delivery_status: 'sent',
        delivery_status_at: echoIso,
        sender_kind: 'phone_app',
        sender_name: 'WhatsApp Business App',
        meta_timestamp: echoIso,
        created_at: echoIso
      });

      if (echoErr) {
        if (echoErr.code === '23505') {
          results.push({ type: 'smb_message_echo', wamid, duplicate: true });
          continue;
        }
        throw new Error(`Failed to save smb_message_echo: ${echoErr.message}`);
      }

      // Phone-app reply MUST pause automation for that conversation
      const convUpdates = {
        automation_status: 'paused',
        updated_at: new Date().toISOString()
      };
      if (isNewerIso(echoIso, conv.last_outgoing_at)) {
        convUpdates.last_outgoing_at = echoIso;
      }

      await supabase.from('whatsapp_conversations').update(convUpdates).eq('id', conv.id);
      results.push({ type: 'smb_message_echo', wamid, conversationId: conv.id, paused: true });
    }
  }

  if (field === 'statuses' && Array.isArray(value.statuses)) {
    for (const st of value.statuses) {
      const res = await handleStatusUpdate(supabase, st);
      results.push({ type: 'status', wamid: st?.id, ...res });
    }
  }

  return { ignored: false, results };
}

/**
 * Save raw webhook payload to whatsapp_events first, then process every change.
 * Throws if saving the raw event fails so the caller returns 500 and Meta retries.
 */
export async function processWhatsAppWebhookPayload(
  supabase,
  payload,
  { expectedPhoneNumberId = process.env.WHATSAPP_PHONE_NUMBER_ID || DEFAULT_WHATSAPP_PHONE_NUMBER_ID } = {}
) {
  const rawStr = JSON.stringify(payload || {});
  const eventKey = crypto.createHash('sha256').update(rawStr).digest('hex');
  const eventId = `waevt-${Date.now()}-${crypto.randomBytes(4).toString('hex')}`;

  const firstChange = payload?.entry?.[0]?.changes?.[0];
  const eventType = String(firstChange?.field || 'unknown');
  const phoneNumberId = String(firstChange?.value?.metadata?.phone_number_id || '');

  // 1. Save raw event BEFORE processing
  const { data: savedEvent, error: saveErr } = await supabase
    .from('whatsapp_events')
    .insert({
      id: eventId,
      event_key: eventKey,
      phone_number_id: phoneNumberId,
      event_type: eventType,
      payload: payload || {},
      processing_status: 'pending',
      attempts: 1,
      received_at: new Date().toISOString()
    })
    .select('id')
    .single();

  if (saveErr) {
    if (saveErr.code === '23505') {
      // Exact duplicate raw webhook delivery already saved
      return { status: 'DUPLICATE_EVENT_IGNORED', eventKey };
    }
    throw new Error(`Failed to persist whatsapp_events before processing: ${saveErr.message}`);
  }

  // 2. Process all changes
  const allResults = [];
  let anyProcessed = false;

  try {
    for (const entry of payload?.entry || []) {
      for (const change of entry?.changes || []) {
        const res = await processChange(supabase, change, expectedPhoneNumberId);
        allResults.push(res);
        if (!res.ignored) anyProcessed = true;
      }
    }

    await supabase
      .from('whatsapp_events')
      .update({
        processing_status: anyProcessed ? 'processed' : 'ignored',
        processed_at: new Date().toISOString()
      })
      .eq('id', savedEvent.id);

    return {
      status: anyProcessed ? 'PROCESSED' : 'IGNORED',
      eventId: savedEvent.id,
      results: allResults
    };
  } catch (procErr) {
    await supabase
      .from('whatsapp_events')
      .update({
        processing_status: 'failed',
        last_error: String(procErr?.message || 'Processing error').slice(0, 500)
      })
      .eq('id', savedEvent.id);
    throw procErr;
  }
}
