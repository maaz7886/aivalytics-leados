// api/_lib/whatsappFlowService.js
// Phase 3 WhatsApp Qualification & Call Booking State Machine.

import crypto from 'node:crypto';
import {
  buildAnotherTimeDaysMessage,
  buildAnotherTimePeriodsMessage,
  buildAnotherTimeSlotsMessage,
  buildStep1Message,
  buildStep2Message,
  buildStep3AMessage,
  buildStep3BMessage,
  buildStep4BookedMessage,
  extractFirstName,
  PHASE3_TEXT
} from './whatsappMessages.js';
import {
  bookCallSlot,
  generateFreeSlots,
  PERIOD_LABELS,
  summarizeDaysFromSlots,
  summarizePeriodsForDay,
  toIstParts
} from './whatsappBookingService.js';
import { normalizeWhatsAppPhone, sendWhatsAppMessage } from './whatsappSender.js';

const ELIGIBLE_START_STAGES = new Set(['new lead', 'call pending', '']);

function isStopMessage(text) {
  const clean = String(text || '').trim();
  return /^(stop|unsubscribe)$/i.test(clean);
}

// Opt-out buttons Meta or a template can show. The whole label must match.
const OPT_OUT_BUTTONS = new Set(['stop', 'unsubscribe', 'stop promotions', 'stop messages', 'opt out', 'opt-out']);

function isStopButton(text) {
  return OPT_OUT_BUTTONS.has(String(text || '').trim().replace(/\s+/g, ' ').toLowerCase());
}

function detectFreeLearningLead(lead) {
  const combined = { ...(lead?.answers || {}), ...(lead?.form_answers || {}) };
  for (const val of Object.values(combined)) {
    const s = String(val || '').toLowerCase();
    if (s.includes('free learning') || s.includes('exploring free') || s.includes('only free')) {
      return true;
    }
  }
  return false;
}

export function extractFormReuseAnswers(lead) {
  const combined = { ...(lead?.answers || {}), ...(lead?.form_answers || {}) };
  const reused = {};
  for (const [k, v] of Object.entries(combined)) {
    const kl = k.toLowerCase();
    if (kl.includes('experience') || kl.includes('ai_use') || kl.includes('ai use') || kl.includes('current_status')) {
      if (v !== undefined && v !== null && String(v).trim() !== '') {
        reused[k] = v;
      }
    }
  }
  return reused;
}

function parseStep1Choice(msg, textBody) {
  const btnId = msg?.interactive?.button_reply?.id || msg?.button?.payload || '';
  if (btnId.startsWith('step1:')) {
    const val = btnId.slice('step1:'.length);
    if (val === 'this_month') return { valid: true, key: 'this_month', label: 'This month' };
    if (val === '1_3_months') return { valid: true, key: '1_3_months', label: 'In 1–3 months' };
    if (val === 'just_exploring') return { valid: true, key: 'just_exploring', label: 'Just exploring' };
  }
  if (msg?.interactive?.button_reply?.id) return { valid: false, staleButton: true };

  const t = String(msg?.button?.text || textBody || '').trim().toLowerCase();
  if (t === 'this month') return { valid: true, key: 'this_month', label: 'This month' };
  if (t === 'in 1-3 months' || t === 'in 1–3 months' || t === '1-3 months' || t === '1–3 months') {
    return { valid: true, key: '1_3_months', label: 'In 1–3 months' };
  }
  if (t === 'just exploring') return { valid: true, key: 'just_exploring', label: 'Just exploring' };
  return { valid: false };
}

function parseStep2Choice(msg, textBody) {
  const btnId = msg?.interactive?.button_reply?.id || '';
  if (btnId.startsWith('step2:')) {
    const val = btnId.slice('step2:'.length);
    if (val === 'full') return { valid: true, key: 'full', label: 'Pay in full' };
    if (val === 'installments') return { valid: true, key: 'installments', label: 'Pay in installments' };
    if (val === 'not_budget') return { valid: true, key: 'not_budget', label: 'Not in my budget' };
  }
  if (btnId) return { valid: false, staleButton: true };

  const t = String(textBody || '').trim().toLowerCase();
  if (t === 'pay in full') return { valid: true, key: 'full', label: 'Pay in full' };
  if (t === 'pay in installments' || t === 'pay in instalments') {
    return { valid: true, key: 'installments', label: 'Pay in installments' };
  }
  if (t === 'not in my budget') return { valid: true, key: 'not_budget', label: 'Not in my budget' };
  return { valid: false };
}

function parseAnyInteractiveId(msg) {
  return (
    msg?.interactive?.button_reply?.id ||
    msg?.interactive?.list_reply?.id ||
    ''
  );
}

async function alertTeam(supabase, title, content) {
  try {
    await supabase.from('notifications').insert({
      id: `notif-${Date.now()}-${crypto.randomBytes(4).toString('hex')}`,
      title: String(title).slice(0, 120),
      content: String(content).slice(0, 500),
      read: false,
      created_at: new Date().toISOString()
    });
  } catch {
    // Non-fatal
  }
}

async function addTimelineEntry(supabase, leadId, eventType, details) {
  if (!leadId) return;
  try {
    await supabase.from('lead_timeline').insert({
      id: `evt-${Date.now()}-${crypto.randomBytes(4).toString('hex')}`,
      lead_id: leadId,
      event_type: eventType,
      performed_by: 'WhatsApp Automation',
      performed_by_name: 'WhatsApp Automation',
      details,
      created_at: new Date().toISOString()
    });
  } catch {
    // Non-fatal
  }
}

async function isPhoneExcluded(supabase, phone) {
  const norm = normalizeWhatsAppPhone(phone);
  if (!norm) return false;
  const { data } = await supabase.from('whatsapp_exclusions').select('phone');
  return (data || []).some((r) => normalizeWhatsAppPhone(r.phone) === norm);
}

async function isLeadEnrolledOrPaid(supabase, lead) {
  if (!lead?.id) return false;

  const payStatus = String(lead.payment_status || '').trim().toLowerCase();
  const enrStatus = String(lead.enrollment_status || '').trim().toLowerCase();
  const leadStatus = String(lead.status || '').trim().toLowerCase();
  const crmStage = String(lead.crm_stage || '').trim().toLowerCase();
  const amountPaid = Number(lead.amount_paid || 0);

  if (
    payStatus === 'paid' ||
    enrStatus === 'enrolled' ||
    amountPaid > 0 ||
    leadStatus === 'converted' ||
    crmStage === 'converted' ||
    crmStage === 'payment pending'
  ) {
    return true;
  }

  const { data: enrolls, error: enrollErr } = await supabase
    .from('enrollments')
    .select('id')
    .eq('lead_id', lead.id)
    .limit(1);
  if (enrollErr) {
    await alertTeam(
      supabase,
      'WhatsApp Enrollment Lookup Failed',
      `Failed to check enrollments for lead ${lead.id}: ${enrollErr.message}`
    );
    throw new Error(`Enrollment lookup failed: ${enrollErr.message}`);
  }
  if (enrolls && enrolls.length > 0) return true;

  const { data: payments, error: payErr } = await supabase
    .from('payments')
    .select('id, status')
    .eq('lead_id', lead.id);
  if (payErr) {
    await alertTeam(
      supabase,
      'WhatsApp Payment Lookup Failed',
      `Failed to check payments for lead ${lead.id}: ${payErr.message}`
    );
    throw new Error(`Payment lookup failed: ${payErr.message}`);
  }
  return (payments || []).some((p) =>
    ['paid', 'completed', 'success'].includes(String(p.status || '').trim().toLowerCase())
  );
}

async function conditionalAdvanceConversation(supabase, conv, updates) {
  const nowIso = new Date().toISOString();
  const nextVersion = Number(conv.step_version || 0) + 1;
  const { data, error } = await supabase
    .from('whatsapp_conversations')
    .update({
      ...updates,
      step_version: nextVersion,
      updated_at: nowIso
    })
    .eq('id', conv.id)
    .eq('step_version', Number(conv.step_version || 0))
    .select('*');

  if (error) {
    throw new Error(`Failed to update conversation step: ${error.message}`);
  }
  if (!data || data.length === 0) {
    return null; // Another concurrent message already advanced the conversation
  }
  return data[0];
}

async function sendAutoReply(
  supabase,
  convId,
  msgSpec,
  clientSendId,
  sendOpts = {},
  inboundMsgId = '',
  flowStep = ''
) {
  if (inboundMsgId && clientSendId) {
    await supabase
      .from('whatsapp_messages')
      .update({
        flow_step: flowStep || null,
        flow_client_send_id: clientSendId,
        flow_reply_spec: msgSpec
      })
      .eq('id', inboundMsgId);
  }

  const res = await sendWhatsAppMessage(
    supabase,
    {
      conversationId: convId,
      ...msgSpec,
      senderKind: 'automation',
      senderName: 'Automation',
      isAutomation: true,
      clientSendId,
      nowMs: sendOpts.nowMs || Date.now()
    },
    sendOpts
  );

  if (res?.sent && !res?.duplicateSendBlocked) {
    await supabase
      .from('whatsapp_conversations')
      .update({
        last_auto_message_at: new Date(sendOpts.nowMs || Date.now()).toISOString(),
        reminder_sent: false,
        reminder_task_created: false,
        updated_at: new Date().toISOString()
      })
      .eq('id', convId);
  }
  return res;
}

// Only an active chat is closed, so a staff pause made meanwhile is kept
async function markConversationCompleted(supabase, convId) {
  await supabase
    .from('whatsapp_conversations')
    .update({ automation_status: 'completed', updated_at: new Date().toISOString() })
    .eq('id', convId)
    .eq('automation_status', 'active');
}

// One confirmation per booking, however many taps or retries reach here
async function sendBookingConfirmation(supabase, convId, bookingId, slotStartMs, replyOpts, inboundMsgId) {
  const ist = toIstParts(slotStartMs);
  const sendRes = await sendAutoReply(
    supabase,
    convId,
    buildStep4BookedMessage({ dayDateLabel: ist.dayDateLabel, timeLabel: ist.timeLabel }),
    `booking_confirm:${bookingId}`,
    replyOpts,
    inboundMsgId,
    'booked'
  );
  // A duplicate still being sent by the other request is left for that request to close
  if (!sendRes?.duplicateSendBlocked || sendRes.sent) {
    await markConversationCompleted(supabase, convId);
  }
  return sendRes;
}

async function pauseForQuestionOrMedia(supabase, conv, wamid, settings, sendOpts) {
  const assignee = conv.assignee || settings?.default_assignee || 'Yameen';
  await alertTeam(
    supabase,
    'WhatsApp Reply Needs Human Attention',
    `Lead (${conv.phone || conv.id}, assignee: ${assignee}) sent a question or media during automated qualification.`
  );

  if (conv.question_reply_sent) {
    await supabase
      .from('whatsapp_conversations')
      .update({ automation_status: 'paused', updated_at: new Date().toISOString() })
      .eq('id', conv.id);
    return { action: 'paused_silent_already_replied' };
  }

  const sendRes = await sendAutoReply(
    supabase,
    conv.id,
    { messageType: 'text', textBody: PHASE3_TEXT.QUESTION_OR_MEDIA_HANDOFF },
    `handoff:${wamid}`,
    sendOpts,
    sendOpts.inboundMsgId || '',
    'handoff'
  );

  await supabase
    .from('whatsapp_conversations')
    .update({
      automation_status: 'paused',
      question_reply_sent: true,
      updated_at: new Date().toISOString()
    })
    .eq('id', conv.id);

  return { action: 'paused_handoff', sendRes };
}

/**
 * Process Phase 3 automated flow for a single inbound WhatsApp message.
 * Called synchronously by whatsappWebhookService before HTTP 200 is returned.
 */
export async function handleInboundPhase3Flow(
  supabase,
  { conv, msg, wamid, messageType, textBody, inboundMsgId = '', existingMessage = null },
  sendOpts = {}
) {
  const nowMs = sendOpts.nowMs || Date.now();
  const replyOpts = { ...sendOpts, inboundMsgId };

  // #1: If a retry occurs after the reply spec/clientSendId was already chosen, finish ONLY that exact reply
  if (existingMessage?.flow_client_send_id && existingMessage?.flow_reply_spec) {
    const sendRes = await sendAutoReply(
      supabase,
      conv.id,
      existingMessage.flow_reply_spec,
      existingMessage.flow_client_send_id,
      sendOpts
    );
    if (existingMessage.flow_step === 'booked' && sendRes?.sent) {
      await markConversationCompleted(supabase, conv.id);
    }
    return { action: 'retried_exact_reply', sendRes };
  }

  // 1. Reactions are saved without any reply
  if (messageType === 'reaction') {
    return { action: 'reaction_saved_no_reply' };
  }

  const { data: settings } = await supabase
    .from('whatsapp_settings')
    .select('*')
    .eq('id', 'default')
    .maybeSingle();

  // 2. STOP / UNSUBSCRIBE in any capitals -> record opt-out & stop FIRST, then send at most 1 confirmation
  if (
    (messageType === 'text' && isStopMessage(textBody)) ||
    (messageType === 'button' && isStopButton(msg?.button?.text || textBody))
  ) {
    const alreadyConfirmed = Boolean(conv.opt_out_confirmation_sent);
    await supabase
      .from('whatsapp_conversations')
      .update({
        opted_out: true,
        opted_out_at: new Date(nowMs).toISOString(),
        automation_status: 'stopped',
        updated_at: new Date(nowMs).toISOString()
      })
      .eq('id', conv.id);

    if (alreadyConfirmed) {
      return { action: 'opted_out_already_confirmed' };
    }

    const optRes = await sendWhatsAppMessage(
      supabase,
      {
        conversationId: conv.id,
        messageType: 'text',
        textBody: PHASE3_TEXT.OPT_OUT_CONFIRMATION,
        senderKind: 'automation',
        senderName: 'Automation',
        isAutomation: true,
        allowOptOutConfirmation: true,
        clientSendId: `optout:${wamid}`,
        nowMs
      },
      sendOpts
    );

    if (optRes?.sent) {
      await supabase
        .from('whatsapp_conversations')
        .update({ opt_out_confirmation_sent: true, updated_at: new Date(nowMs).toISOString() })
        .eq('id', conv.id);
    }
    return { action: 'opted_out', sendRes: optRes };
  }

  // 3. Respect automation_enabled = false, non-active status, needs_review, or opted_out
  if (!settings?.automation_enabled || conv.opted_out || conv.needs_review) {
    return { action: 'skipped_inactive_or_disabled' };
  }

  // 3b. The chat was marked booked but the confirmation may never have gone out (crash).
  // A retry or repeat tap on that slot sends it; the booking-based send ID stops a second copy.
  const tappedSlot = /^(?:step3a:)?slot:(.+)$/.exec(parseAnyInteractiveId(msg))?.[1];
  if (tappedSlot && conv.booking_id && conv.automation_status === 'active') {
    const { data: booking, error: bookingErr } = await supabase
      .from('call_bookings')
      .select('*')
      .eq('id', conv.booking_id)
      .maybeSingle();
    if (bookingErr) throw new Error(`Booking lookup failed: ${bookingErr.message}`);
    if (booking?.status === 'booked' && new Date(booking.slot_start).getTime() === Date.parse(tappedSlot)) {
      const sendRes = await sendBookingConfirmation(supabase, conv.id, booking.id, Date.parse(tappedSlot), replyOpts, inboundMsgId);
      return { action: 'booked_and_confirmed_recovery', bookingId: booking.id, sendRes };
    }
  }

  // 4. Messages after booking or after conversation completed -> save and alert team, never restart
  if (conv.booking_id || conv.step === 'booked' || conv.step === 'completed' || conv.automation_status === 'completed') {
    await alertTeam(
      supabase,
      'WhatsApp Message After Booking / Completion',
      `Lead (${conv.phone || conv.id}) sent a message after booking/completion: "${String(textBody || '').slice(0, 120)}"`
    );
    return { action: 'post_booking_or_completed_alerted' };
  }

  if (conv.automation_status !== 'active') {
    return { action: `skipped_status_${conv.automation_status}` };
  }

  // 5. Check excluded, enrolled, paid, or lead past New Lead / Call Pending
  if (await isPhoneExcluded(supabase, conv.phone)) {
    await alertTeam(supabase, 'Excluded Number Messaged', `Excluded number ${conv.phone} sent a WhatsApp message.`);
    return { action: 'skipped_excluded' };
  }

  let lead = null;
  if (conv.lead_id) {
    const { data: leadRow, error: leadErr } = await supabase.from('leads').select('*').eq('id', conv.lead_id).maybeSingle();
    if (leadErr) {
      await alertTeam(
        supabase,
        'WhatsApp Lead Lookup Failed',
        `Failed to load lead ${conv.lead_id} for conversation ${conv.id}: ${leadErr.message}`
      );
      throw new Error(`Lead lookup failed: ${leadErr.message}`);
    }
    lead = leadRow || null;
  }

  if (lead && (await isLeadEnrolledOrPaid(supabase, lead))) {
    await alertTeam(
      supabase,
      'Enrolled/Paid Lead Messaged on WhatsApp',
      `Enrolled/paid lead ${lead.full_name || lead.phone} (${lead.id}) sent a WhatsApp message.`
    );
    return { action: 'skipped_enrolled_or_paid' };
  }

  const stageNorm = String(lead?.crm_stage || lead?.status || 'New Lead').trim().toLowerCase();
  if (conv.step === 'new' && lead && !ELIGIBLE_START_STAGES.has(stageNorm)) {
    await alertTeam(
      supabase,
      'Existing Pipeline Lead Messaged on WhatsApp',
      `Lead ${lead.full_name || lead.phone} in stage "${lead.crm_stage || lead.status}" sent a message. Automation not started.`
    );
    return { action: 'skipped_past_initial_stage' };
  }

  const isFreeLearning = detectFreeLearningLead(lead);
  const firstName = extractFirstName(lead?.full_name || conv.contact_name);

  // 6. STEP = 'new' -> Send Step 1
  if (conv.step === 'new') {
    const reused = extractFormReuseAnswers(lead);
    const updated = await conditionalAdvanceConversation(supabase, conv, {
      step: 'step1',
      answers: {
        ...(conv.answers || {}),
        ...reused,
        ...(isFreeLearning ? { is_free_learning: true } : {})
      }
    });
    if (!updated) return { action: 'concurrent_step_skip' };

    const msgSpec = buildStep1Message({ firstName, isFreeLearning });
    const sendRes = await sendAutoReply(supabase, conv.id, msgSpec, `reply:${wamid}:step1`, replyOpts, inboundMsgId, 'step1');
    return { action: 'sent_step1', sendRes };
  }

  // #2: Opening burst before first Step 1 question was actually sent -> ignore without handoff/pause
  if (conv.step === 'step1' && messageType === 'text' && !parseAnyInteractiveId(msg)) {
    const autoMs = conv.last_auto_message_at ? Date.parse(conv.last_auto_message_at) : 0;
    const isGreetingBurst =
      !conv.last_auto_message_at ||
      sendOpts.batchTriggeredStep1 ||
      (!conv.answers?.start_timeline &&
        Number.isFinite(autoMs) &&
        nowMs - autoMs <= 10000 &&
        /^(hi+|hello+|hey+|good\s*(morning|afternoon|evening)|namaste|interested|info|details)[!.\s]*$/i.test(String(textBody || '').trim()));
    if (isGreetingBurst) {
      return { action: 'opening_burst_ignored_no_handoff' };
    }
  }

  // Media partway through -> pause and hand off
  if (['image', 'video', 'audio', 'document', 'sticker'].includes(messageType)) {
    return pauseForQuestionOrMedia(supabase, conv, wamid, settings, replyOpts);
  }

  const interactiveId = parseAnyInteractiveId(msg);

  // A second tap on the form template's buttons after question 1 is already answered
  if (messageType === 'button' && conv.step !== 'step1' && parseStep1Choice(msg, textBody).valid) {
    return { action: 'ignored_stale_button' };
  }

  // 7. STEP = 'step1'
  if (conv.step === 'step1') {
    const parsed = parseStep1Choice(msg, textBody);
    if (parsed.staleButton) return { action: 'ignored_stale_button' };
    if (!parsed.valid) return pauseForQuestionOrMedia(supabase, conv, wamid, settings, sendOpts);

    const nextAnswers = { ...(conv.answers || {}), start_timeline: parsed.label, start_timeline_key: parsed.key };
    const freeFlag = Boolean(nextAnswers.is_free_learning || isFreeLearning);
    const targetStep = freeFlag ? 'step3b' : 'step2';

    const updated = await conditionalAdvanceConversation(supabase, conv, {
      step: targetStep,
      answers: nextAnswers
    });
    if (!updated) return { action: 'concurrent_step_skip' };

    if (lead) {
      if (!lead.bant_timeline) {
        await supabase.from('leads').update({ bant_timeline: parsed.label, updated_at: new Date(nowMs).toISOString() }).eq('id', lead.id);
      }
      await addTimelineEntry(supabase, lead.id, 'whatsapp_qualification_answer', {
        step: 'step1',
        question: 'Start timeline',
        answer: parsed.label
      });
    }

    const msgSpec = freeFlag
      ? buildStep3BMessage({ curriculumLink: settings.curriculum_link })
      : buildStep2Message({ programFee: settings.program_fee });

    const sendRes = await sendAutoReply(supabase, conv.id, msgSpec, `reply:${wamid}:${targetStep}`, replyOpts, inboundMsgId, targetStep);
    return { action: `sent_${targetStep}`, sendRes };
  }

  // 8. STEP = 'step2'
  if (conv.step === 'step2') {
    const parsed = parseStep2Choice(msg, textBody);
    if (parsed.staleButton) return { action: 'ignored_stale_button' };
    if (!parsed.valid) return pauseForQuestionOrMedia(supabase, conv, wamid, settings, sendOpts);

    const nextAnswers = { ...(conv.answers || {}), payment_preference: parsed.label, payment_preference_key: parsed.key };
    const timelineKey = nextAnswers.start_timeline_key;
    const qualifiesForCall =
      (timelineKey === 'this_month' || timelineKey === '1_3_months') &&
      (parsed.key === 'full' || parsed.key === 'installments');

    const targetStep = qualifiesForCall ? 'step3a' : 'step3b';
    const updated = await conditionalAdvanceConversation(supabase, conv, {
      step: targetStep,
      answers: nextAnswers
    });
    if (!updated) return { action: 'concurrent_step_skip' };

    if (lead) {
      if (!lead.bant_budget) {
        await supabase.from('leads').update({ bant_budget: parsed.label, updated_at: new Date(nowMs).toISOString() }).eq('id', lead.id);
      }
      await addTimelineEntry(supabase, lead.id, 'whatsapp_qualification_answer', {
        step: 'step2',
        question: 'Payment option',
        answer: parsed.label
      });
    }

    if (qualifiesForCall) {
      const slots = await generateFreeSlots(supabase, settings, nowMs);
      if (slots.length === 0) {
        await alertTeam(supabase, 'No Call Slots Available', `No free IST slots for lead ${conv.phone || conv.id}.`);
        const sendRes = await sendAutoReply(
          supabase,
          conv.id,
          { messageType: 'text', textBody: PHASE3_TEXT.NO_SLOTS_AVAILABLE },
          `reply:${wamid}:noslots`,
          sendOpts
        );
        return { action: 'no_slots_available', sendRes };
      }
      const sendRes = await sendAutoReply(
        supabase,
        conv.id,
        buildStep3AMessage({ slots }),
        `reply:${wamid}:step3a`,
        replyOpts,
        inboundMsgId,
        'step3a'
      );
      return { action: 'sent_step3a', sendRes };
    }

    const sendRes = await sendAutoReply(
      supabase,
      conv.id,
      buildStep3BMessage({ curriculumLink: settings.curriculum_link }),
      `reply:${wamid}:step3b`,
      replyOpts,
      inboundMsgId,
      'step3b'
    );
    return { action: 'sent_step3b', sendRes };
  }

  // 9. STEP = 'step3b' ("Book a call" button)
  if (conv.step === 'step3b') {
    const isBookTap =
      interactiveId === 'step3b:book_call' ||
      (!interactiveId && String(textBody || '').trim().toLowerCase() === 'book a call');

    if (interactiveId && !isBookTap) return { action: 'ignored_stale_button' };
    if (!isBookTap) return pauseForQuestionOrMedia(supabase, conv, wamid, settings, sendOpts);

    const updated = await conditionalAdvanceConversation(supabase, conv, { step: 'step3a' });
    if (!updated) return { action: 'concurrent_step_skip' };

    const slots = await generateFreeSlots(supabase, settings, nowMs);
    if (slots.length === 0) {
      const sendRes = await sendAutoReply(
        supabase,
        conv.id,
        { messageType: 'text', textBody: PHASE3_TEXT.NO_SLOTS_AVAILABLE },
        `reply:${wamid}:noslots`,
        sendOpts
      );
      return { action: 'no_slots_available', sendRes };
    }
    const sendRes = await sendAutoReply(
      supabase,
      conv.id,
      buildStep3AMessage({ slots }),
      `reply:${wamid}:step3a`,
      sendOpts
    );
    return { action: 'sent_step3a_from_3b', sendRes };
  }

  // 10. Slot selection steps: step3a, another_day, another_period, another_slot
  if (['step3a', 'another_day', 'another_period', 'another_slot'].includes(conv.step)) {
    if (!interactiveId) {
      return pauseForQuestionOrMedia(supabase, conv, wamid, settings, sendOpts);
    }

    // "Another time" from step3a
    if (conv.step === 'step3a' && interactiveId === 'step3a:another_time') {
      const slots = await generateFreeSlots(supabase, settings, nowMs);
      const days = summarizeDaysFromSlots(slots);
      if (days.length === 0) {
        const sendRes = await sendAutoReply(
          supabase,
          conv.id,
          { messageType: 'text', textBody: PHASE3_TEXT.NO_SLOTS_AVAILABLE },
          `reply:${wamid}:noslots`,
          sendOpts
        );
        return { action: 'no_slots_available', sendRes };
      }
      const updated = await conditionalAdvanceConversation(supabase, conv, { step: 'another_day' });
      if (!updated) return { action: 'concurrent_step_skip' };
      const sendRes = await sendAutoReply(
        supabase,
        conv.id,
        buildAnotherTimeDaysMessage(days),
        `reply:${wamid}:another_day`,
        sendOpts
      );
      return { action: 'sent_another_day', sendRes };
    }

    // Day chosen -> show non-empty periods
    if (conv.step === 'another_day' && interactiveId.startsWith('day:')) {
      const dateKey = interactiveId.slice('day:'.length);
      const slots = await generateFreeSlots(supabase, settings, nowMs);
      const periods = summarizePeriodsForDay(slots, dateKey);
      if (periods.length === 0) {
        const days = summarizeDaysFromSlots(slots);
        const sendRes = await sendAutoReply(
          supabase,
          conv.id,
          buildAnotherTimeDaysMessage(days),
          `reply:${wamid}:another_day_retry`,
          sendOpts
        );
        return { action: 'day_full_resent_days', sendRes };
      }
      const dayLabel = slots.find((s) => s.dateKey === dateKey)?.dayDateLabel || dateKey;
      const updated = await conditionalAdvanceConversation(supabase, conv, { step: 'another_period' });
      if (!updated) return { action: 'concurrent_step_skip' };
      const sendRes = await sendAutoReply(
        supabase,
        conv.id,
        buildAnotherTimePeriodsMessage(dateKey, dayLabel, periods),
        `reply:${wamid}:another_period`,
        sendOpts
      );
      return { action: 'sent_another_period', sendRes };
    }

    // Period chosen -> show free slots in that period
    if (conv.step === 'another_period' && interactiveId.startsWith('period:')) {
      const [, dateKey, periodKey] = interactiveId.split(':');
      const slots = await generateFreeSlots(supabase, settings, nowMs);
      const periodSlots = slots.filter((s) => s.dateKey === dateKey && s.periodKey === periodKey);
      if (periodSlots.length === 0) {
        const periods = summarizePeriodsForDay(slots, dateKey);
        const dayLabel = slots.find((s) => s.dateKey === dateKey)?.dayDateLabel || dateKey;
        const sendRes = await sendAutoReply(
          supabase,
          conv.id,
          buildAnotherTimePeriodsMessage(dateKey, dayLabel, periods),
          `reply:${wamid}:another_period_retry`,
          sendOpts
        );
        return { action: 'period_full_resent_periods', sendRes };
      }
      const dayLabel = periodSlots[0].dayDateLabel;
      const updated = await conditionalAdvanceConversation(supabase, conv, { step: 'another_slot' });
      if (!updated) return { action: 'concurrent_step_skip' };
      const sendRes = await sendAutoReply(
        supabase,
        conv.id,
        buildAnotherTimeSlotsMessage(dayLabel, PERIOD_LABELS[periodKey] || periodKey, periodSlots),
        `reply:${wamid}:another_slot`,
        sendOpts
      );
      return { action: 'sent_another_slot', sendRes };
    }

    // Slot chosen (either from step3a or another_slot)
    const isStep3aSlot = conv.step === 'step3a' && interactiveId.startsWith('step3a:slot:');
    const isAnotherSlot = conv.step === 'another_slot' && interactiveId.startsWith('slot:');
    if (!isStep3aSlot && !isAnotherSlot) {
      return { action: 'ignored_stale_button' };
    }

    const slotStartIso = isStep3aSlot
      ? interactiveId.slice('step3a:slot:'.length)
      : interactiveId.slice('slot:'.length);

    const bookRes = await bookCallSlot(supabase, {
      conversation: conv,
      leadId: conv.lead_id,
      slotStartIso,
      settings,
      nowMs
    });

    if (!bookRes.booked) {
      // #4: If crash happened after booking same lead & slot, finish conversation update & send Step 4 confirmation
      if (bookRes.reason === 'already_booked') {
        const sameSlot =
          bookRes.existingSlotStartIso &&
          Date.parse(bookRes.existingSlotStartIso) === Date.parse(slotStartIso);
        if (sameSlot) {
          const istSame = toIstParts(Date.parse(bookRes.existingSlotStartIso));
          await supabase
            .from('whatsapp_conversations')
            .update({
              step: 'booked',
              booking_id: bookRes.existingBookingId,
              answers: {
                ...(conv.answers || {}),
                booked_slot_start: bookRes.existingSlotStartIso,
                booked_ist: `${istSame.dayDateLabel} at ${istSame.timeLabel} IST`
              },
              updated_at: new Date().toISOString()
            })
            .eq('id', conv.id);

          const sendRes = await sendBookingConfirmation(
            supabase,
            conv.id,
            bookRes.existingBookingId,
            Date.parse(bookRes.existingSlotStartIso),
            replyOpts,
            inboundMsgId
          );

          return { action: 'booked_and_confirmed_recovery', bookingId: bookRes.existingBookingId, sendRes };
        }
        return { action: 'duplicate_booking_ignored', bookingId: bookRes.existingBookingId };
      }
      // Slot was taken or expired before tap -> apologise & offer fresh slots
      const freshSlots = await generateFreeSlots(supabase, settings, nowMs);
      await conditionalAdvanceConversation(supabase, conv, { step: 'step3a' });
      const sendRes = await sendAutoReply(
        supabase,
        conv.id,
        buildStep3AMessage({ slots: freshSlots, bodyOverride: PHASE3_TEXT.SLOT_TAKEN_APOLOGY }),
        `reply:${wamid}:slot_taken`,
        replyOpts,
        inboundMsgId,
        'step3a'
      );
      return { action: 'slot_taken_offered_new_slots', sendRes };
    }

    const ist = toIstParts(Date.parse(bookRes.slotStartIso));
    const updated = await conditionalAdvanceConversation(supabase, conv, {
      step: 'booked',
      booking_id: bookRes.bookingId,
      answers: {
        ...(conv.answers || {}),
        booked_slot_start: bookRes.slotStartIso,
        booked_ist: `${ist.dayDateLabel} at ${ist.timeLabel} IST`
      }
    });
    if (!updated) return { action: 'concurrent_step_skip' };

    const sendRes = await sendBookingConfirmation(
      supabase,
      conv.id,
      bookRes.bookingId,
      Date.parse(bookRes.slotStartIso),
      replyOpts,
      inboundMsgId
    );

    return { action: 'booked_and_confirmed', bookingId: bookRes.bookingId, sendRes };
  }

  return { action: 'no_op' };
}
