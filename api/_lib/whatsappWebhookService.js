// api/_lib/whatsappWebhookService.js
// Processes Meta WhatsApp Cloud API webhooks:
// - Claims events atomically in whatsapp_events (supports retries of failed/stale events)
// - Handles messages, statuses (even when field='messages' with value.statuses), and smb_message_echoes
// - Matches/links/creates leads via DB RPC find_leads_by_whatsapp_phone (no row limit)
// - Increments unread_count and advances timestamps atomically in SQL
// - Stores early delivery statuses in whatsapp_pending_statuses

import crypto from 'node:crypto';
import {
  DEFAULT_WHATSAPP_PHONE_NUMBER_ID,
  STATUS_RANK,
  normalizeWhatsAppPhone,
  redactWhatsAppError
} from './whatsappSender.js';
import { handleInboundPhase3Flow } from './whatsappFlowService.js';

function unixSecToIso(sec) {
  const n = Number(sec);
  if (Number.isFinite(n) && n > 0) {
    return new Date(n * 1000).toISOString();
  }
  return new Date().toISOString();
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

async function notifyAdmin(supabase, title, content, actionUrl = '/leads') {
  try {
    await supabase.from('notifications').insert({
      id: `notif-wa-${Date.now()}-${crypto.randomBytes(4).toString('hex')}`,
      title,
      content,
      read: false,
      action_url: actionUrl,
      created_at: new Date().toISOString()
    });
  } catch {
    // Non-fatal if notifications table unavailable
  }
}

/**
 * Find matching leads by full normalised phone number via DB RPC (no row limit).
 */
export async function findLeadsByNormalisedPhone(supabase, normPhone) {
  if (!normPhone) return { status: 'no_phone', matches: [] };
  const { data: matches, error } = await supabase.rpc('find_leads_by_whatsapp_phone', {
    norm_phone: normPhone
  });

  if (error) {
    throw new Error(`Lead lookup RPC failed: ${error.message}`);
  }

  const list = Array.isArray(matches) ? matches : [];
  if (list.length === 0) return { status: 'none', matches: [] };
  if (list.length === 1) return { status: 'one', matches: list };
  return { status: 'multiple', matches: list };
}

async function resolveLeadLinkForPhone(supabase, normPhone, contactName, createLeadIfMissing) {
  let leadId = null;
  let assignee = null;
  let automationStatus = 'active';
  let needsReview = false;
  let reviewReason = '';

  const matchRes = await findLeadsByNormalisedPhone(supabase, normPhone);
  if (matchRes.status === 'one') {
    // Link existing lead without modifying its details, assignee, stage, or history
    leadId = matchRes.matches[0].id;
    assignee = matchRes.matches[0].assigned_salesperson || null;
  } else if (matchRes.status === 'multiple') {
    leadId = null;
    automationStatus = 'paused';
    needsReview = true;
    reviewReason = `Multiple LeadOS leads matched phone (${matchRes.matches.map((m) => m.id).join(', ')})`;
    await notifyAdmin(
      supabase,
      'WhatsApp Multiple Lead Match',
      `Incoming WhatsApp chat (${normPhone}) matched multiple leads: ${matchRes.matches.map((m) => m.id).join(', ')}. Automation paused.`
    );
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

  return { leadId, assignee, automationStatus, needsReview, reviewReason };
}

async function findOrCreateConversation(supabase, { phone, metaUserId, contactName, createLeadIfMissing = true, fromMeta = true }) {
  const normPhone = normalizeWhatsAppPhone(phone, { fromMeta });
  const cleanMetaId = String(metaUserId || '').trim();

  if (!normPhone && !cleanMetaId) {
    return null;
  }

  let byPhone = null;
  let byMeta = null;

  if (normPhone) {
    const { data } = await supabase
      .from('whatsapp_conversations')
      .select('*')
      .eq('phone', normPhone)
      .maybeSingle();
    byPhone = data || null;
  }
  if (cleanMetaId) {
    const { data } = await supabase
      .from('whatsapp_conversations')
      .select('*')
      .eq('meta_user_id', cleanMetaId)
      .maybeSingle();
    byMeta = data || null;
  }

  // Case 1: Both exist as separate conversations -> do NOT merge or lose either; flag both for admin
  if (byPhone && byMeta && byPhone.id !== byMeta.id) {
    const reason = `Separate conversations exist for phone (${byPhone.id}) and Meta user ID (${byMeta.id})`;
    const nowIso = new Date().toISOString();
    await supabase
      .from('whatsapp_conversations')
      .update({ needs_review: true, review_reason: reason, updated_at: nowIso })
      .eq('id', byPhone.id);
    await supabase
      .from('whatsapp_conversations')
      .update({ needs_review: true, review_reason: reason, updated_at: nowIso })
      .eq('id', byMeta.id);
    await notifyAdmin(supabase, 'WhatsApp Split Conversation Needs Review', reason);
    return { ...byPhone, _skipMetaUserIdUpdate: true };
  }

  // Case 2: Existing conversation started without a phone number (byMeta only) and now arrived with phone
  if (byMeta && !byMeta.phone && normPhone) {
    const resolved = await resolveLeadLinkForPhone(supabase, normPhone, contactName, createLeadIfMissing);
    const { data: upgraded, error: upgErr } = await supabase
      .from('whatsapp_conversations')
      .update({
        phone: normPhone,
        lead_id: byMeta.lead_id || resolved.leadId,
        assignee: byMeta.assignee || resolved.assignee,
        automation_status: resolved.needsReview ? resolved.automationStatus : byMeta.automation_status,
        needs_review: resolved.needsReview ? true : false,
        review_reason: resolved.needsReview ? resolved.reviewReason : '',
        updated_at: new Date().toISOString()
      })
      .eq('id', byMeta.id)
      .select('*')
      .single();

    if (upgErr) {
      throw new Error(`Failed to attach phone to Meta user conversation: ${upgErr.message}`);
    }
    return upgraded;
  }

  const existingConv = byPhone || byMeta;
  if (existingConv) {
    // A2: Chats started from phone app (or without a lead) run normal matching on inbound reply
    const alreadyMultipleFlagged =
      existingConv.needs_review && /Multiple LeadOS leads/i.test(existingConv.review_reason || '');
    if (createLeadIfMissing && existingConv.phone && !existingConv.lead_id && !alreadyMultipleFlagged) {
      const resolved = await resolveLeadLinkForPhone(supabase, existingConv.phone, contactName, true);
      if (resolved.leadId || resolved.needsReview) {
        const updateFields = {
          updated_at: new Date().toISOString()
        };
        if (resolved.leadId) {
          updateFields.lead_id = resolved.leadId;
          updateFields.assignee = existingConv.assignee || resolved.assignee;
        }
        if (resolved.needsReview) {
          // Preserve paused if already paused, otherwise pause
          updateFields.automation_status = 'paused';
          updateFields.needs_review = true;
          updateFields.review_reason = resolved.reviewReason;
        }
        const { data: linkedConv, error: linkErr } = await supabase
          .from('whatsapp_conversations')
          .update(updateFields)
          .eq('id', existingConv.id)
          .select('*')
          .single();
        if (linkErr) {
          throw new Error(`Failed to link lead to existing conversation: ${linkErr.message}`);
        }
        return linkedConv;
      }
    }
    return existingConv;
  }

  // Case 3: Brand new conversation
  let resolved = {
    leadId: null,
    assignee: null,
    automationStatus: 'active',
    needsReview: false,
    reviewReason: ''
  };

  if (!normPhone) {
    resolved.needsReview = true;
    resolved.reviewReason = 'Incoming WhatsApp event has no phone number (Meta user ID only)';
  } else {
    resolved = await resolveLeadLinkForPhone(supabase, normPhone, contactName, createLeadIfMissing);
  }

  const convId = `waconv-${Date.now()}-${crypto.randomBytes(4).toString('hex')}`;
  const nowIso = new Date().toISOString();

  const { data: inserted, error: insertErr } = await supabase
    .from('whatsapp_conversations')
    .insert({
      id: convId,
      phone: normPhone || null,
      meta_user_id: cleanMetaId || null,
      contact_name: contactName || '',
      lead_id: resolved.leadId,
      assignee: resolved.assignee,
      automation_status: resolved.automationStatus,
      needs_review: resolved.needsReview,
      review_reason: resolved.reviewReason,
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

  const statusIso = unixSecToIso(st.timestamp);
  const errorMsg =
    nextStatus === 'failed'
      ? (st.errors || []).map((e) => e.title || e.message || e.code).filter(Boolean).join('; ') || 'Delivery failed'
      : '';

  const { data: msg, error: selErr } = await supabase
    .from('whatsapp_messages')
    .select('id, delivery_status, delivery_status_at')
    .eq('wa_message_id', wamid)
    .maybeSingle();

  if (selErr) {
    throw new Error(`Failed to fetch message for status update: ${selErr.message}`);
  }

  // Early delivery status: outgoing message ID not saved yet -> store in whatsapp_pending_statuses
  if (!msg) {
    const { data: pending } = await supabase
      .from('whatsapp_pending_statuses')
      .select('wa_message_id, status')
      .eq('wa_message_id', wamid)
      .maybeSingle();

    const curPendingRank = pending ? (STATUS_RANK[pending.status] ?? 0) : -1;
    const nextRank = STATUS_RANK[nextStatus] ?? 0;

    if (pending && nextStatus === 'failed' && curPendingRank >= STATUS_RANK.delivered) {
      return { updated: false, reason: 'ignored_stale_pending_failed' };
    }
    if (pending && nextStatus !== 'failed' && nextRank <= curPendingRank) {
      return { updated: false, reason: 'ignored_stale_pending_status' };
    }

    if (pending) {
      await supabase
        .from('whatsapp_pending_statuses')
        .update({
          status: nextStatus,
          status_at: statusIso,
          error_message: errorMsg,
          raw_payload: st,
          updated_at: new Date().toISOString()
        })
        .eq('wa_message_id', wamid);
    } else {
      await supabase.from('whatsapp_pending_statuses').insert({
        wa_message_id: wamid,
        status: nextStatus,
        status_at: statusIso,
        error_message: errorMsg,
        raw_payload: st,
        updated_at: new Date().toISOString()
      });
    }
    return { updated: true, bufferedPending: true, status: nextStatus };
  }

  const currentRank = STATUS_RANK[msg.delivery_status] ?? 0;
  const nextRank = STATUS_RANK[nextStatus] ?? 0;

  if (nextStatus === 'failed' && currentRank >= STATUS_RANK.delivered) {
    return { updated: false, reason: 'ignored_stale_failed' };
  }
  if (nextStatus !== 'failed' && nextRank <= currentRank) {
    return { updated: false, reason: 'ignored_out_of_order_status' };
  }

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

async function processChange(supabase, change, expectedPhoneNumberId, sendOpts = {}) {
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

      if (!conv) {
        await notifyAdmin(
          supabase,
          'WhatsApp Event Missing Identity',
          `Received WhatsApp message (${wamid}) with neither phone number nor Meta user ID.`
        );
        results.push({ type: 'message', wamid, missingIdentity: true });
        continue;
      }

      let savedMsgId = `wamsg-${Date.now()}-${crypto.randomBytes(4).toString('hex')}`;
      let needsConversationUpdate = true;

      const { error: msgErr } = await supabase.from('whatsapp_messages').insert({
        id: savedMsgId,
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
        sender_name: contactName || normalizeWhatsAppPhone(phone, { fromMeta: true }) || metaUserId || 'Lead',
        meta_timestamp: msgIso,
        applied_to_conversation: false,
        flow_processed: false,
        created_at: msgIso
      });

      let needsFlow = true;
      if (msgErr) {
        if (msgErr.code === '23505') {
          const { data: existingMsg } = await supabase
            .from('whatsapp_messages')
            .select('id, applied_to_conversation, flow_processed')
            .eq('wa_message_id', wamid)
            .maybeSingle();
          if (!existingMsg || (existingMsg.applied_to_conversation && existingMsg.flow_processed)) {
            results.push({ type: 'message', wamid, duplicate: true });
            continue;
          }
          savedMsgId = existingMsg.id;
          needsConversationUpdate = !existingMsg.applied_to_conversation;
          needsFlow = !existingMsg.flow_processed;
        } else {
          throw new Error(`Failed to save inbound WhatsApp message: ${msgErr.message}`);
        }
      }

      if (needsConversationUpdate) {
        const { error: rpcErr } = await supabase.rpc('record_whatsapp_conversation_activity', {
          p_conv_id: conv.id,
          p_unread_delta: 1,
          p_incoming_at: msgIso,
          p_outgoing_at: null,
          p_contact_name: contactName || null,
          p_meta_user_id: conv._skipMetaUserIdUpdate ? null : (metaUserId || null),
          p_pause_automation: false
        });
        if (rpcErr) {
          throw new Error(`Failed to update conversation activity: ${rpcErr.message}`);
        }
        const { error: appliedErr } = await supabase
          .from('whatsapp_messages')
          .update({ applied_to_conversation: true })
          .eq('id', savedMsgId);
        if (appliedErr) {
          throw new Error(`Failed to mark inbound message applied_to_conversation: ${appliedErr.message}`);
        }
      }

      if (needsFlow) {
        const { data: latestConv } = await supabase
          .from('whatsapp_conversations')
          .select('*')
          .eq('id', conv.id)
          .single();
        await handleInboundPhase3Flow(
          supabase,
          { conv: latestConv || conv, msg, wamid, messageType, textBody },
          {
            ...sendOpts,
            nowMs: Math.max(sendOpts.nowMs || 0, Date.parse(msgIso) || 0) || Date.now()
          }
        );
        const { error: flowDoneErr } = await supabase
          .from('whatsapp_messages')
          .update({ flow_processed: true })
          .eq('id', savedMsgId);
        if (flowDoneErr) {
          throw new Error(`Failed to mark inbound message flow_processed: ${flowDoneErr.message}`);
        }
      }

      results.push({ type: 'message', wamid, conversationId: conv.id });
    }
  }

  if (field === 'smb_message_echoes' && Array.isArray(value.message_echoes)) {
    for (const echo of value.message_echoes) {
      const wamid = String(echo?.id || '').trim();
      if (!wamid) continue;

      // Do not store phone-app edits or deletions as new chat messages
      const echoType = String(echo?.type || '').toLowerCase();
      if (['edit', 'revoke', 'reaction', 'unsupported'].includes(echoType) || echo?.edit || echo?.revoke) {
        results.push({ type: 'smb_message_echo', wamid, skippedEditOrDelete: true });
        continue;
      }

      const contact = contacts[0] || {};
      const phone = contact.wa_id || echo.to || '';
      const metaUserId = contact.user_id || echo.to_user_id || '';
      const contactName = contact.profile?.name || '';
      const echoIso = unixSecToIso(echo.timestamp);
      const { messageType, textBody, mediaUrl } = extractMessageContent(echo);

      // Phone-app message to someone who isn't a lead saves the conversation without creating a lead
      const conv = await findOrCreateConversation(supabase, {
        phone,
        metaUserId,
        contactName,
        createLeadIfMissing: false
      });

      if (!conv) {
        await notifyAdmin(
          supabase,
          'WhatsApp Echo Missing Identity',
          `Received smb_message_echo (${wamid}) with neither phone number nor Meta user ID.`
        );
        results.push({ type: 'smb_message_echo', wamid, missingIdentity: true });
        continue;
      }

      let savedMsgId = `wamsg-${Date.now()}-${crypto.randomBytes(4).toString('hex')}`;
      const { error: echoErr } = await supabase.from('whatsapp_messages').insert({
        id: savedMsgId,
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
        applied_to_conversation: false,
        created_at: echoIso
      });

      if (echoErr) {
        if (echoErr.code === '23505') {
          const { data: existingEcho } = await supabase
            .from('whatsapp_messages')
            .select('id, applied_to_conversation')
            .eq('wa_message_id', wamid)
            .maybeSingle();
          if (!existingEcho || existingEcho.applied_to_conversation) {
            results.push({ type: 'smb_message_echo', wamid, duplicate: true });
            continue;
          }
          savedMsgId = existingEcho.id;
        } else {
          throw new Error(`Failed to save smb_message_echo: ${echoErr.message}`);
        }
      }

      const { error: rpcErr } = await supabase.rpc('record_whatsapp_conversation_activity', {
        p_conv_id: conv.id,
        p_unread_delta: 0,
        p_incoming_at: null,
        p_outgoing_at: echoIso,
        p_contact_name: contactName || null,
        p_meta_user_id: conv._skipMetaUserIdUpdate ? null : (metaUserId || null),
        p_pause_automation: true
      });
      if (rpcErr) {
        throw new Error(`Failed to update conversation after phone-app echo: ${rpcErr.message}`);
      }
      const { error: appliedErr } = await supabase
        .from('whatsapp_messages')
        .update({ applied_to_conversation: true })
        .eq('id', savedMsgId);
      if (appliedErr) {
        throw new Error(`Failed to mark echo applied_to_conversation: ${appliedErr.message}`);
      }

      if (conv.lead_id) {
        await supabase.rpc('increment_lead_whatsapp_count', { p_lead_id: conv.lead_id });
      }

      results.push({ type: 'smb_message_echo', wamid, conversationId: conv.id, paused: true });
    }
  }

  // Process value.statuses whenever present (Meta sends statuses under field="messages" OR field="statuses")
  if (Array.isArray(value.statuses)) {
    for (const st of value.statuses) {
      const res = await handleStatusUpdate(supabase, st);
      results.push({ type: 'status', wamid: st?.id, ...res });
    }
  }

  return { ignored: false, results };
}

async function runClaimedEvent(supabase, eventId, payload, expectedPhoneNumberId, sendOpts = {}) {
  const allResults = [];
  let anyProcessed = false;

  try {
    for (const entry of payload?.entry || []) {
      for (const change of entry?.changes || []) {
        const res = await processChange(supabase, change, expectedPhoneNumberId, sendOpts);
        allResults.push(res);
        if (!res.ignored) anyProcessed = true;
      }
    }

    const { error: finalEvtErr } = await supabase
      .from('whatsapp_events')
      .update({
        processing_status: anyProcessed ? 'processed' : 'ignored',
        processed_at: new Date().toISOString(),
        last_error: ''
      })
      .eq('id', eventId);

    if (finalEvtErr) {
      throw new Error(`Failed to update final whatsapp_events status: ${finalEvtErr.message}`);
    }

    return {
      status: anyProcessed ? 'PROCESSED' : 'IGNORED',
      eventId,
      results: allResults
    };
  } catch (procErr) {
    const safeErr = redactWhatsAppError(procErr?.message || 'Processing error').slice(0, 500);
    await supabase
      .from('whatsapp_events')
      .update({
        processing_status: 'failed',
        last_error: safeErr
      })
      .eq('id', eventId);
    throw procErr;
  }
}

/**
 * Claim event atomically in whatsapp_events first (reprocessing failed or stale pending events),
 * then process every change.
 */
export async function processWhatsAppWebhookPayload(
  supabase,
  payload,
  {
    expectedPhoneNumberId = process.env.WHATSAPP_PHONE_NUMBER_ID || DEFAULT_WHATSAPP_PHONE_NUMBER_ID,
    staleAfterSeconds = 300,
    sendOpts = {}
  } = {}
) {
  const rawStr = JSON.stringify(payload || {});
  const eventKey = crypto.createHash('sha256').update(rawStr).digest('hex');
  const candidateEventId = `waevt-${Date.now()}-${crypto.randomBytes(4).toString('hex')}`;

  const firstChange = payload?.entry?.[0]?.changes?.[0];
  const eventType = String(firstChange?.field || 'unknown');
  const phoneNumberId = String(firstChange?.value?.metadata?.phone_number_id || '');

  const { data: claim, error: claimErr } = await supabase
    .rpc('claim_whatsapp_event', {
      p_id: candidateEventId,
      p_event_key: eventKey,
      p_phone_number_id: phoneNumberId,
      p_event_type: eventType,
      p_payload: payload || {},
      p_stale_after_seconds: staleAfterSeconds
    })
    .single();

  if (claimErr || !claim) {
    throw new Error(`Failed to persist/claim whatsapp_events: ${claimErr?.message || 'No claim result'}`);
  }

  if (!claim.claimed) {
    if (claim.status === 'pending') {
      return {
        status: 'EVENT_PENDING_RETRY',
        retryable: true,
        eventId: claim.event_id,
        priorStatus: claim.status
      };
    }
    return {
      status: 'DUPLICATE_EVENT_IGNORED',
      eventId: claim.event_id,
      priorStatus: claim.status
    };
  }

  return runClaimedEvent(supabase, claim.event_id, payload, expectedPhoneNumberId, sendOpts);
}

/**
 * Server-only helper to retry failed (or stale pending) events in whatsapp_events.
 */
export async function retryFailedWhatsAppEvents(
  supabase,
  {
    limit = 20,
    staleAfterSeconds = 300,
    expectedPhoneNumberId = process.env.WHATSAPP_PHONE_NUMBER_ID || DEFAULT_WHATSAPP_PHONE_NUMBER_ID,
    sendOpts = {}
  } = {}
) {
  const { data: events, error } = await supabase
    .from('whatsapp_events')
    .select('id, event_key, phone_number_id, event_type, payload, processing_status')
    .in('processing_status', ['failed', 'pending'])
    .order('received_at', { ascending: true })
    .limit(limit);

  if (error) {
    throw new Error(`Failed to load retryable whatsapp_events: ${error.message}`);
  }

  const summary = { attempted: 0, processed: 0, failed: 0, skipped: 0 };

  for (const evt of events || []) {
    const { data: claim, error: claimErr } = await supabase
      .rpc('claim_whatsapp_event', {
        p_id: evt.id,
        p_event_key: evt.event_key,
        p_phone_number_id: evt.phone_number_id || '',
        p_event_type: evt.event_type || 'unknown',
        p_payload: evt.payload || {},
        p_stale_after_seconds: staleAfterSeconds
      })
      .single();

    if (claimErr || !claim?.claimed) {
      summary.skipped++;
      continue;
    }

    summary.attempted++;
    try {
      await runClaimedEvent(supabase, claim.event_id, evt.payload, expectedPhoneNumberId, sendOpts);
      summary.processed++;
    } catch {
      summary.failed++;
    }
  }

  return summary;
}

export async function cleanupOldPendingStatuses(supabase) {
  const { data, error } = await supabase.rpc('cleanup_old_whatsapp_pending_statuses');
  if (error) {
    throw new Error(`Failed to clean up old whatsapp_pending_statuses: ${error.message}`);
  }
  if (typeof data === 'number') return data;
  if (Array.isArray(data) && data[0]) {
    return Number(data[0].cleanup_old_whatsapp_pending_statuses ?? Object.values(data[0])[0] ?? 0);
  }
  return Number(data || 0);
}
