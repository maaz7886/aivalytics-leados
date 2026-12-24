// api/whatsapp-send.js
// Authenticated server endpoint for Phase 4 WhatsApp Inbox & Booking actions.
// Checks Supabase JWT + leados_access_roster + per-lead RBAC before acting.
// Browser NEVER holds WHATSAPP_ACCESS_TOKEN.

import { getSupabaseClient, redactSyncErrorMessage } from './_lib/metaLeadService.js';
import { addWhatsAppExclusion, sendWhatsAppMessage } from './_lib/whatsappSender.js';
import {
  adminBlockCallTime,
  adminCancelCallBooking,
  adminMarkCallOutcome,
  adminRescheduleCallBooking
} from './_lib/whatsappBookingService.js';

async function authenticateRequest(req, supabase) {
  const authHeader = String(req.headers?.authorization || '');
  const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
  if (!token) {
    const err = new Error('Unauthorized: Missing bearer token.');
    err.statusCode = 401;
    throw err;
  }

  const { data: userData, error: userErr } = await supabase.auth.getUser(token);
  const user = userData?.user;
  if (userErr || !user?.email || !user.email_confirmed_at) {
    const err = new Error('Unauthorized: Invalid or unconfirmed session.');
    err.statusCode = 401;
    throw err;
  }

  const email = user.email.trim().toLowerCase();
  const { data: roster, error: rosterErr } = await supabase
    .from('leados_access_roster')
    .select('email, role, assigned_salesperson')
    .eq('email', email)
    .maybeSingle();

  if (rosterErr || !roster) {
    const err = new Error('Forbidden: Account is not in the LeadOS access roster.');
    err.statusCode = 403;
    throw err;
  }

  return {
    accessToken: token,
    user: { id: user.id, email },
    role: roster.role,
    assignedSalesperson: roster.assigned_salesperson || null,
    displayName: roster.assigned_salesperson || user.user_metadata?.full_name || email.split('@')[0]
  };
}

async function loadAuthorizedConversation(supabase, auth, conversationId) {
  if (!conversationId) {
    const err = new Error('conversationId is required.');
    err.statusCode = 400;
    throw err;
  }

  const { data: conv, error: convErr } = await supabase
    .from('whatsapp_conversations')
    .select('*')
    .eq('id', conversationId)
    .maybeSingle();

  if (convErr || !conv) {
    const err = new Error('Conversation not found.');
    err.statusCode = 404;
    throw err;
  }

  if (auth.role === 'admin') {
    return conv;
  }

  // Sales users cannot access null-lead chats
  if (!conv.lead_id) {
    const err = new Error('Forbidden: Conversations without a linked lead are admin-only.');
    err.statusCode = 403;
    throw err;
  }

  const { data: lead } = await supabase
    .from('leads')
    .select('id, assigned_salesperson')
    .eq('id', conv.lead_id)
    .maybeSingle();

  const leadOwner = lead?.assigned_salesperson || null;
  if (leadOwner && leadOwner !== auth.assignedSalesperson) {
    const err = new Error('Forbidden: You do not have access to this lead.');
    err.statusCode = 403;
    throw err;
  }

  return conv;
}

export async function handleWhatsAppSendAction(supabase, auth, body = {}) {
  const action = String(body.action || 'send_reply').trim();

  if (action === 'send_reply') {
    const conv = await loadAuthorizedConversation(supabase, auth, body.conversationId);
    const textBody = String(body.textBody || '').trim();
    if (!textBody) {
      const err = new Error('Message text cannot be empty.');
      err.statusCode = 400;
      throw err;
    }

    const res = await sendWhatsAppMessage(supabase, {
      conversationId: conv.id,
      messageType: 'text',
      textBody,
      senderKind: 'staff',
      senderName: auth.displayName,
      isAutomation: false,
      clientSendId: body.clientSendId || ''
    });

    if (res?.sent) {
      await supabase
        .from('whatsapp_conversations')
        .update({ unread_count: 0, updated_at: new Date().toISOString() })
        .eq('id', conv.id);
    }

    return res;
  }

  if (action === 'take_over') {
    const conv = await loadAuthorizedConversation(supabase, auth, body.conversationId);
    const { data, error } = await supabase
      .from('whatsapp_conversations')
      .update({ automation_status: 'paused', updated_at: new Date().toISOString() })
      .eq('id', conv.id)
      .select('*')
      .single();
    if (error) throw new Error(error.message);
    return { ok: true, conversation: data };
  }

  if (action === 'resume') {
    const conv = await loadAuthorizedConversation(supabase, auth, body.conversationId);
    const { data, error } = await supabase
      .from('whatsapp_conversations')
      .update({
        automation_status: 'active',
        ...(auth.role === 'admin' ? { needs_review: false, review_reason: '' } : {}),
        updated_at: new Date().toISOString()
      })
      .eq('id', conv.id)
      .select('*')
      .single();
    if (error) throw new Error(error.message);
    return { ok: true, conversation: data };
  }

  if (action === 'assign') {
    if (auth.role !== 'admin') {
      const err = new Error('Forbidden: Only admins can assign conversations.');
      err.statusCode = 403;
      throw err;
    }
    const conv = await loadAuthorizedConversation(supabase, auth, body.conversationId);
    const assignee = String(body.assignee || '').trim() || null;
    const nowIso = new Date().toISOString();

    const { data, error } = await supabase
      .from('whatsapp_conversations')
      .update({ assignee, updated_at: nowIso })
      .eq('id', conv.id)
      .select('*')
      .single();
    if (error) throw new Error(error.message);

    if (conv.lead_id && assignee) {
      await supabase
        .from('leads')
        .update({ assigned_salesperson: assignee, updated_at: nowIso })
        .eq('id', conv.lead_id);
    }
    return { ok: true, conversation: data };
  }

  if (action === 'add_exclusion') {
    if (auth.role !== 'admin') {
      const err = new Error('Forbidden: Only admins can manage exclusions.');
      err.statusCode = 403;
      throw err;
    }
    return addWhatsAppExclusion(supabase, { phone: body.phone, reason: body.reason });
  }

  // A time that has already gone by can't be blocked or moved to
  const newTime = action === 'booking_block' ? body.slotEnd : action === 'booking_reschedule' ? body.newSlotStart : null;
  if (newTime && Date.parse(newTime) <= Date.now()) {
    if (auth.role !== 'admin') {
      const err = new Error('Forbidden: Admin access required for booking management.');
      err.statusCode = 403;
      throw err;
    }
    const err = new Error('That time is not available: it is already past.');
    err.statusCode = 409;
    throw err;
  }

  if (action === 'booking_block') {
    const booking = await adminBlockCallTime(supabase, auth.accessToken, body);
    return { ok: true, booking };
  }
  if (action === 'booking_reschedule') {
    const booking = await adminRescheduleCallBooking(supabase, auth.accessToken, body);
    return { ok: true, booking };
  }
  if (action === 'booking_cancel') {
    const booking = await adminCancelCallBooking(supabase, auth.accessToken, body);
    return { ok: true, booking };
  }
  if (action === 'booking_outcome') {
    const booking = await adminMarkCallOutcome(supabase, auth.accessToken, body);
    return { ok: true, booking };
  }

  const err = new Error(`Unsupported action: ${action}`);
  err.statusCode = 400;
  throw err;
}

export default async function handler(req, res) {
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    return res.status(405).json({ error: 'Method Not Allowed' });
  }

  try {
    const supabase = getSupabaseClient();
    const auth = await authenticateRequest(req, supabase);
    const body = typeof req.body === 'string' ? JSON.parse(req.body || '{}') : (req.body || {});
    const result = await handleWhatsAppSendAction(supabase, auth, body);
    return res.status(200).json(result);
  } catch (err) {
    const statusCode = Number(err?.statusCode) || 500;
    return res.status(statusCode).json({
      error: redactSyncErrorMessage(err?.message) || 'WhatsApp action failed.'
    });
  }
}
