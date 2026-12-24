// api/_lib/whatsappFormTemplateService.js
// Sends one approved Meta template ~10 minutes after a form lead arrives if they haven't messaged yet.
// Off by default (form_template_enabled = false). Never messages leads that arrived before
// form_template_enabled_at.

import crypto from 'node:crypto';
import { toIstParts } from './whatsappBookingService.js';
import { extractFormReuseAnswers } from './whatsappFlowService.js';
import { extractFirstName } from './whatsappMessages.js';
import { normalizeWhatsAppPhone, sendWhatsAppMessage } from './whatsappSender.js';

const TEN_MINUTES_MS = 10 * 60 * 1000;
const ONE_DAY_MS = 24 * 60 * 60 * 1000;
// Placeholder names our own importers use when the form had no name
const PLACEHOLDER_NAMES = new Set(['applicant', 'meta lead applicant', 'whatsapp lead']);
const BUTTON_PAYLOADS = ['step1:this_month', 'step1:1_3_months', 'step1:just_exploring'];

function templateFirstName(fullName) {
  const name = String(fullName || '').trim();
  if (PLACEHOLDER_NAMES.has(name.toLowerCase())) return 'there';
  return extractFirstName(name) || 'there';
}

function unwrapCount(data) {
  const value = Array.isArray(data) ? Object.values(data[0] || {})[0] : data;
  if (value === null || value === undefined || !Number.isFinite(Number(value))) {
    throw new Error('Daily first-message count is unavailable.');
  }
  return Number(value);
}

export async function sendPendingFormTemplates(
  supabase,
  { nowMs = Date.now(), batchSize = 15, sendOpts = {} } = {}
) {
  const { data: settings, error: setErr } = await supabase
    .from('whatsapp_settings')
    .select('*')
    .eq('id', 'default')
    .maybeSingle();

  if (setErr) {
    throw new Error(`Failed to load whatsapp_settings: ${setErr.message}`);
  }
  if (!settings?.automation_enabled || !settings?.form_template_enabled || !settings?.form_template_enabled_at) {
    return { sent: 0, skipped: 'form_template_disabled' };
  }
  // Same hours as the reminders: 10:00 AM to before 9:00 PM IST. Later leads simply wait.
  const { hour } = toIstParts(nowMs);
  if (hour < 10 || hour >= 21) {
    return { sent: 0, skipped: 'outside_send_hours' };
  }
  // Without a token nothing can be sent, so don't create conversations for anyone
  if (!(sendOpts.accessToken ?? process.env.WHATSAPP_ACCESS_TOKEN)) {
    return { sent: 0, skipped: 'missing_access_token' };
  }

  const testPhones = settings.test_mode
    ? (settings.test_numbers || []).map((n) => normalizeWhatsAppPhone(n)).filter(Boolean)
    : null;
  if (testPhones && testPhones.length === 0) {
    return { sent: 0, skipped: 'test_mode_no_numbers' };
  }

  const dailyLimit = Math.max(0, Number(settings.daily_first_message_limit ?? 200));
  const { data: countData, error: countErr } = await supabase.rpc('count_whatsapp_daily_first_messages', {
    p_since: new Date(nowMs - ONE_DAY_MS).toISOString()
  });
  if (countErr) {
    throw new Error(`Failed to count daily first WhatsApp messages: ${countErr.message}`);
  }
  const usedToday = unwrapCount(countData);
  const remainingQuota = dailyLimit - usedToday;
  if (remainingQuota <= 0) {
    return { sent: 0, skipped: 'daily_limit_reached', usedToday, dailyLimit };
  }

  // Never older than the switch-on time, and never more than a day late
  const fromMs = Math.max(Date.parse(settings.form_template_enabled_at), nowMs - ONE_DAY_MS);
  const { data: due, error: dueErr } = await supabase.rpc('whatsapp_form_template_candidates', {
    p_from: new Date(fromMs).toISOString(),
    p_to: new Date(nowMs - TEN_MINUTES_MS).toISOString(),
    p_only_phones: testPhones,
    p_limit: Math.min(batchSize, remainingQuota)
  });
  if (dueErr) {
    throw new Error(`Failed to check who is due a form template: ${dueErr.message}`);
  }

  const templateName = settings.form_template_name || 'aipm_start_v1';
  const nowIso = new Date(nowMs).toISOString();
  let sentCount = 0;

  for (const row of due || []) {
    const { data: lead, error: leadErr } = await supabase
      .from('leads')
      .select('*')
      .eq('id', row.lead_id)
      .maybeSingle();
    if (leadErr) throw new Error(`Failed to load lead: ${leadErr.message}`);
    if (!lead) continue;

    // The unique phone index makes this insert the once-per-person claim
    const { data: conv, error: convErr } = await supabase
      .from('whatsapp_conversations')
      .insert({
        id: `waconv-${Date.now()}-${crypto.randomBytes(4).toString('hex')}`,
        phone: row.phone,
        contact_name: lead.full_name || '',
        lead_id: lead.id,
        step: 'step1',
        step_version: 1,
        answers: extractFormReuseAnswers(lead),
        automation_status: 'active',
        assignee: lead.assigned_salesperson || settings.default_assignee || 'Yameen',
        created_at: nowIso,
        updated_at: nowIso
      })
      .select('*')
      .single();

    if (convErr || !conv) continue; // They messaged us, or another run took this person

    // If nothing went out, the question was never asked: let the normal flow ask it
    const releaseToNormalFlow = () =>
      supabase
        .from('whatsapp_conversations')
        .update({ step: 'new', step_version: 0 })
        .eq('id', conv.id)
        .eq('step_version', 1);

    let sendRes;
    try {
      sendRes = await sendWhatsAppMessage(
        supabase,
        {
          conversationId: conv.id,
          messageType: 'template',
          templateName,
          templateLanguage: 'en',
          templateComponents: [
            { type: 'body', parameters: [{ type: 'text', text: templateFirstName(lead.full_name) }] },
            ...BUTTON_PAYLOADS.map((payload, index) => ({
              type: 'button',
              sub_type: 'quick_reply',
              index: String(index),
              parameters: [{ type: 'payload', payload }]
            }))
          ],
          senderKind: 'automation',
          senderName: 'Automation',
          isAutomation: true,
          clientSendId: `form_tpl:${lead.id}`,
          nowMs
        },
        { ...sendOpts, nowMs }
      );
    } catch (err) {
      await releaseToNormalFlow();
      throw err;
    }

    if (!sendRes?.sent && !sendRes?.uncertain) {
      await releaseToNormalFlow();
      continue;
    }

    await supabase
      .from('whatsapp_conversations')
      .update({
        form_template_sent: true,
        form_template_sent_at: nowIso,
        last_auto_message_at: nowIso,
        // No 3-hour reminder or call task for people who never wrote to us.
        // A button tap starts the normal flow, which turns reminders back on.
        reminder_sent: true,
        reminder_task_created: true,
        updated_at: nowIso
      })
      .eq('id', conv.id);
    if (sendRes.sent) sentCount++;
  }

  return { sent: sentCount, usedToday, dailyLimit };
}
