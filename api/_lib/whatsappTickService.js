// api/_lib/whatsappTickService.js
// Scheduled WhatsApp tick: failed-event retries, pending-status cleanup,
// 3-hour reminders (10 AM–9 PM IST & inside 24h window), and 3-hour call-task escalation.

import crypto from 'node:crypto';
import { PHASE3_TEXT } from './whatsappMessages.js';
import { toIstParts } from './whatsappBookingService.js';
import {
  isWithin24HourWindow,
  normalizeWhatsAppPhone,
  redactWhatsAppError,
  sendWhatsAppMessage
} from './whatsappSender.js';
import { cleanupOldPendingStatuses, retryFailedWhatsAppEvents } from './whatsappWebhookService.js';
import { sendPendingFormTemplates } from './whatsappFormTemplateService.js';

const ACTIVE_QUESTION_STEPS = new Set([
  'step1',
  'step2',
  'step3a',
  'step3b',
  'another_day',
  'another_period',
  'another_slot'
]);

function unwrapBooleanRpc(data) {
  if (typeof data === 'boolean') return data;
  if (Array.isArray(data) && data[0]) {
    const val = data[0].acquire_whatsapp_tick_lease ?? Object.values(data[0])[0];
    return Boolean(val);
  }
  return Boolean(data);
}

async function createCallTask(supabase, { leadId, assignee, title, notes, nowMs }) {
  if (!leadId) return null;
  const id = `task-wa-${Date.now()}-${crypto.randomBytes(4).toString('hex')}`;
  const nowIso = new Date(nowMs).toISOString();
  const { error } = await supabase.from('tasks').insert({
    id,
    title: title || 'Follow-up WhatsApp lead call',
    lead_id: leadId,
    assigned_to: assignee || 'Yameen',
    due_date: nowIso,
    status: 'pending',
    task_type: 'call',
    notes: notes || '',
    created_at: nowIso
  });
  if (error) {
    throw new Error(`Failed to create call task: ${error.message}`);
  }
  return id;
}

export async function runWhatsAppTick(
  supabase,
  {
    nowMs = Date.now(),
    batchSize = 15,
    sendOpts = {}
  } = {}
) {
  const leaseOwner = `tick-${Date.now()}-${crypto.randomBytes(4).toString('hex')}`;
  const { data: leaseData, error: leaseErr } = await supabase.rpc('acquire_whatsapp_tick_lease', {
    p_lease_seconds: 180,
    p_owner: leaseOwner
  });
  if (leaseErr) {
    throw new Error(`Failed to acquire WhatsApp tick lease: ${leaseErr.message}`);
  }
  if (!unwrapBooleanRpc(leaseData)) {
    return { skipped: true, reason: 'tick_lease_held' };
  }

  const summary = {
    skipped: false,
    retriedEvents: null,
    cleanedPendingStatuses: 0,
    formTemplatesSent: 0,
    remindersSent: 0,
    remindersSkippedToTask: 0,
    escalatedTasks: 0
  };

  try {
    // 1. Retry failed / stale pending webhook events
    summary.retriedEvents = await retryFailedWhatsAppEvents(supabase, {
      limit: batchSize,
      sendOpts: { ...sendOpts, nowMs }
    });

    // 2. Clean up pending statuses older than 7 days
    summary.cleanedPendingStatuses = await cleanupOldPendingStatuses(supabase);

    // 2b. Send 10-minute form-only templates (when form_template_enabled = true)
    // A failure here sends nothing and must not stop the reminders below
    try {
      const formTplRes = await sendPendingFormTemplates(supabase, {
        nowMs,
        batchSize,
        sendOpts: { ...sendOpts, nowMs }
      });
      summary.formTemplatesSent = formTplRes?.sent || 0;
    } catch (formErr) {
      summary.formTemplateError = redactWhatsAppError(formErr?.message || 'Form template step failed');
      console.error('[whatsapp-tick] form template:', summary.formTemplateError);
    }

    // 3. Load settings & exclusions
    const { data: settings } = await supabase
      .from('whatsapp_settings')
      .select('*')
      .eq('id', 'default')
      .maybeSingle();

    const { data: exclRows } = await supabase.from('whatsapp_exclusions').select('phone');
    const excludedPhones = new Set(
      (exclRows || []).map((r) => normalizeWhatsAppPhone(r.phone)).filter(Boolean)
    );

    const delayHours = Math.max(1, Number(settings?.reminder_delay_hours || 3));
    const delayMs = delayHours * 60 * 60 * 1000;
    const dueCutoffIso = new Date(nowMs - delayMs).toISOString();
    const nowIso = new Date(nowMs).toISOString();
    const ist = toIstParts(nowMs);
    const inReminderHoursIst = ist.hour >= 10 && ist.hour < 21; // 10:00 AM to 9:00 PM IST

    // 4. Send 3-hour reminders (ordered oldest-first, filtered by due time) (#14)
    const { data: candidates } = await supabase
      .from('whatsapp_conversations')
      .select('*')
      .eq('automation_status', 'active')
      .eq('opted_out', false)
      .eq('needs_review', false)
      .eq('reminder_sent', false)
      .lt('last_auto_message_at', dueCutoffIso)
      .order('last_auto_message_at', { ascending: true })
      .limit(batchSize);

    for (const conv of candidates || []) {
      if (conv.booking_id || !ACTIVE_QUESTION_STEPS.has(conv.step)) continue;
      if (!conv.last_auto_message_at) continue;

      const lastAutoMs = Date.parse(conv.last_auto_message_at);
      const lastInMs = conv.last_incoming_at ? Date.parse(conv.last_incoming_at) : 0;
      if (!Number.isFinite(lastAutoMs) || lastInMs >= lastAutoMs) continue; // User already replied
      if (nowMs - lastAutoMs < delayMs) continue; // Not 3 hours yet

      const normPhone = normalizeWhatsAppPhone(conv.phone);
      if (normPhone && excludedPhones.has(normPhone)) continue;

      const assignee = conv.assignee || settings?.default_assignee || 'Yameen';
      const canSendReminder =
        Boolean(settings?.automation_enabled) &&
        inReminderHoursIst &&
        isWithin24HourWindow(conv.last_incoming_at, nowMs);

      if (canSendReminder) {
        const res = await sendWhatsAppMessage(
          supabase,
          {
            conversationId: conv.id,
            messageType: 'text',
            textBody: PHASE3_TEXT.REMINDER,
            senderKind: 'automation',
            senderName: 'Automation',
            isAutomation: true,
            clientSendId: `reminder:${conv.id}`,
            nowMs
          },
          { ...sendOpts, nowMs }
        );

        if (res?.sent) {
          await supabase
            .from('whatsapp_conversations')
            .update({
              reminder_sent: true,
              reminder_at: nowIso,
              updated_at: nowIso
            })
            .eq('id', conv.id);
          if (!res.duplicateSendBlocked) {
            summary.remindersSent++;
          }
        } else if (res?.blocked && res.reason === 'test_mode_blocked') {
          // Do not mark reminder_sent when blocked only by test_mode
          continue;
        }
      } else if (settings?.automation_enabled) {
        // Outside 10 AM–9 PM IST or outside 24h window -> skip reminder & create call task
        await createCallTask(supabase, {
          leadId: conv.lead_id,
          assignee,
          title: 'WhatsApp lead reminder skipped — call lead',
          notes: `Skipped WhatsApp reminder (outside 10 AM–9 PM IST or >24h window) at ${ist.dayDateLabel} ${ist.timeLabel} IST.`,
          nowMs
        });
        await supabase
          .from('whatsapp_conversations')
          .update({
            reminder_sent: true,
            reminder_at: nowIso,
            reminder_task_created: true,
            updated_at: nowIso
          })
          .eq('id', conv.id);
        summary.remindersSkippedToTask++;
      }
    }

    // 5. Escalate to a call task 3 hours after reminder (ordered oldest-first, filtered by due time) (#14)
    const { data: remCandidates } = await supabase
      .from('whatsapp_conversations')
      .select('*')
      .eq('automation_status', 'active')
      .eq('opted_out', false)
      .eq('reminder_sent', true)
      .eq('reminder_task_created', false)
      .lt('reminder_at', dueCutoffIso)
      .order('reminder_at', { ascending: true })
      .limit(batchSize);

    for (const conv of remCandidates || []) {
      if (conv.booking_id || !conv.reminder_at) continue;
      const remAtMs = Date.parse(conv.reminder_at);
      const lastInMs = conv.last_incoming_at ? Date.parse(conv.last_incoming_at) : 0;
      if (!Number.isFinite(remAtMs) || lastInMs >= remAtMs) continue; // User replied after reminder
      if (nowMs - remAtMs < delayMs) continue;

      const assignee = conv.assignee || settings?.default_assignee || 'Yameen';
      await createCallTask(supabase, {
        leadId: conv.lead_id,
        assignee,
        title: 'Call WhatsApp lead (no reply after reminder)',
        notes: 'No reply 3 hours after automated WhatsApp reminder.',
        nowMs
      });
      await supabase
        .from('whatsapp_conversations')
        .update({ reminder_task_created: true, updated_at: nowIso })
        .eq('id', conv.id);
      summary.escalatedTasks++;
    }

    return summary;
  } finally {
    try {
      await supabase.rpc('release_whatsapp_tick_lease', { p_owner: leaseOwner });
    } catch {
      // Lease also expires automatically after 180s
    }
  }
}
