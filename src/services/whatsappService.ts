// src/services/whatsappService.ts
// Browser-safe data & API helpers for Phase 4 Shared WhatsApp Inbox & Settings.
// Never holds WHATSAPP_ACCESS_TOKEN; all outbound sends go through /api/whatsapp-send.

import { supabase, isSupabaseConfigured } from '../lib/supabase';

export interface WhatsAppConversationRow {
  id: string;
  phone: string | null;
  meta_user_id: string | null;
  contact_name: string;
  lead_id: string | null;
  step: string;
  answers: Record<string, any>;
  automation_status: 'active' | 'paused' | 'stopped' | 'completed';
  opted_out: boolean;
  assignee: string | null;
  last_incoming_at: string | null;
  last_outgoing_at: string | null;
  last_auto_message_at: string | null;
  booking_id: string | null;
  unread_count: number;
  needs_review: boolean;
  review_reason: string;
  updated_at: string;
  // Enriched UI fields
  lead_name?: string;
  lead_stage?: string;
  lead_form_answers?: Record<string, any>;
  last_message_text?: string;
  last_message_at?: string;
  booking?: WhatsAppBookingRow | null;
}

export interface WhatsAppMessageRow {
  id: string;
  conversation_id: string;
  lead_id: string | null;
  wa_message_id: string | null;
  direction: 'inbound' | 'outbound';
  message_type: string;
  text_body: string;
  delivery_status: string;
  error_message: string;
  sender_kind: 'lead' | 'automation' | 'staff' | 'phone_app';
  sender_name: string;
  meta_timestamp: string | null;
  created_at: string;
}

export interface WhatsAppBookingRow {
  id: string;
  lead_id: string | null;
  conversation_id: string | null;
  call_owner: string;
  slot_start: string;
  slot_end: string;
  status: 'booked' | 'completed' | 'missed' | 'cancelled' | 'blocked';
  notes: string;
}

export interface WhatsAppSettingsRow {
  id: string;
  automation_enabled: boolean;
  test_mode: boolean;
  form_template_enabled: boolean;
  form_template_name?: string;
  test_numbers: string[];
  program_fee: number;
  curriculum_link: string;
  call_owner: string;
  call_hours_start: string;
  call_hours_end: string;
  call_timezone: string;
  slot_length_minutes: number;
  reminder_delay_hours: number;
  default_assignee: string;
  daily_first_message_limit: number;
}

export interface WhatsAppExclusionRow {
  id: string;
  phone: string;
  reason: string;
  created_at: string;
}

export interface WhatsAppAlertRow {
  id: string;
  title: string;
  content: string;
  read: boolean;
  created_at: string;
}

export function formatIstSlot(isoStr: string | null | undefined): string {
  if (!isoStr) return '—';
  const ms = Date.parse(isoStr);
  if (!Number.isFinite(ms)) return '—';
  try {
    return (
      new Intl.DateTimeFormat('en-IN', {
        timeZone: 'Asia/Kolkata',
        weekday: 'short',
        day: 'numeric',
        month: 'short',
        hour: 'numeric',
        minute: '2-digit',
        hour12: true
      }).format(new Date(ms)) + ' IST'
    );
  } catch {
    return new Date(ms).toLocaleString();
  }
}

export function isWithin24hClientWindow(lastIncomingAt: string | null | undefined): boolean {
  if (!lastIncomingAt) return false;
  const ms = Date.parse(lastIncomingAt);
  if (!Number.isFinite(ms)) return false;
  return Date.now() - ms <= 24 * 60 * 60 * 1000;
}

export async function postWhatsAppAction(payload: Record<string, any>) {
  const { data: sessionData } = await supabase.auth.getSession();
  const token = sessionData?.session?.access_token;
  if (!token) {
    throw new Error('You must be signed in to perform WhatsApp actions.');
  }

  const res = await fetch('/api/whatsapp-send', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`
    },
    body: JSON.stringify(payload)
  });

  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data?.error || `Request failed (${res.status})`);
  }
  return data;
}

export async function fetchWhatsAppConversations(): Promise<WhatsAppConversationRow[]> {
  if (!isSupabaseConfigured) return [];
  const { data: convs, error } = await supabase
    .from('whatsapp_conversations')
    .select('*')
    .order('updated_at', { ascending: false })
    .limit(150);

  if (error) throw new Error(error.message);
  const rows = (convs || []) as WhatsAppConversationRow[];
  if (rows.length === 0) return [];

  const leadIds = Array.from(new Set(rows.map((r) => r.lead_id).filter(Boolean))) as string[];
  const convIds = rows.map((r) => r.id);

  const [leadsRes, bookingsRes, msgsRes] = await Promise.all([
    leadIds.length > 0
      ? supabase.from('leads').select('id, full_name, crm_stage, answers, form_answers').in('id', leadIds)
      : Promise.resolve({ data: [] }),
    supabase
      .from('call_bookings')
      .select('id, lead_id, conversation_id, call_owner, slot_start, slot_end, status, notes')
      .in('conversation_id', convIds)
      .order('created_at', { ascending: false }),
    supabase
      .from('whatsapp_messages')
      .select('conversation_id, text_body, created_at')
      .in('conversation_id', convIds)
      .order('created_at', { ascending: false })
      .limit(400)
  ]);

  const leadMap = new Map<string, any>();
  for (const l of leadsRes.data || []) leadMap.set(l.id, l);

  const bookingMap = new Map<string, WhatsAppBookingRow>();
  for (const b of (bookingsRes.data || []) as WhatsAppBookingRow[]) {
    if (b.conversation_id && !bookingMap.has(b.conversation_id)) {
      bookingMap.set(b.conversation_id, b);
    }
  }

  const lastMsgMap = new Map<string, { text_body: string; created_at: string }>();
  for (const m of msgsRes.data || []) {
    if (!lastMsgMap.has(m.conversation_id)) {
      lastMsgMap.set(m.conversation_id, m);
    }
  }

  return rows.map((r) => {
    const l = r.lead_id ? leadMap.get(r.lead_id) : null;
    const lm = lastMsgMap.get(r.id);
    return {
      ...r,
      lead_name: l?.full_name || r.contact_name || r.phone || 'Unknown contact',
      lead_stage: l?.crm_stage || '',
      lead_form_answers: l?.form_answers || l?.answers || {},
      last_message_text: lm?.text_body || '',
      last_message_at: lm?.created_at || r.last_incoming_at || r.last_outgoing_at || r.updated_at,
      booking: bookingMap.get(r.id) || null
    };
  });
}

export async function fetchWhatsAppMessages(conversationId: string): Promise<WhatsAppMessageRow[]> {
  if (!isSupabaseConfigured || !conversationId) return [];
  const { data, error } = await supabase
    .from('whatsapp_messages')
    .select('*')
    .eq('conversation_id', conversationId)
    .order('created_at', { ascending: true })
    .limit(200);
  if (error) throw new Error(error.message);
  return (data || []) as WhatsAppMessageRow[];
}

export async function markConversationRead(conversationId: string): Promise<void> {
  if (!isSupabaseConfigured || !conversationId) return;
  await supabase
    .from('whatsapp_conversations')
    .update({ unread_count: 0 })
    .eq('id', conversationId);
}

export async function fetchWhatsAppForLead(leadId: string): Promise<{
  conversation: WhatsAppConversationRow | null;
  messages: WhatsAppMessageRow[];
  booking: WhatsAppBookingRow | null;
}> {
  if (!isSupabaseConfigured || !leadId) {
    return { conversation: null, messages: [], booking: null };
  }
  const { data: conv } = await supabase
    .from('whatsapp_conversations')
    .select('*')
    .eq('lead_id', leadId)
    .order('updated_at', { ascending: false })
    .limit(1)
    .maybeSingle();

  const { data: booking } = await supabase
    .from('call_bookings')
    .select('*')
    .eq('lead_id', leadId)
    .order('created_at', { ascending: false })
    .limit(1)
    .maybeSingle();

  if (!conv) {
    return { conversation: null, messages: [], booking: (booking as WhatsAppBookingRow) || null };
  }

  const { data: msgs } = await supabase
    .from('whatsapp_messages')
    .select('*')
    .eq('conversation_id', conv.id)
    .order('created_at', { ascending: false })
    .limit(8);

  return {
    conversation: conv as WhatsAppConversationRow,
    messages: ((msgs || []) as WhatsAppMessageRow[]).reverse(),
    booking: (booking as WhatsAppBookingRow) || null
  };
}

export async function fetchWhatsAppCalls(): Promise<{
  bookings: WhatsAppBookingRow[];
  leads: { id: string; full_name: string | null }[];
}> {
  if (!isSupabaseConfigured) return { bookings: [], leads: [] };
  const cols = 'id, lead_id, conversation_id, call_owner, slot_start, slot_end, status, notes';
  // All unmarked calls, plus blocks that have not ended yet
  const [booked, blocked] = await Promise.all([
    supabase.from('call_bookings').select(cols).eq('status', 'booked').order('slot_start', { ascending: true }).limit(300),
    supabase
      .from('call_bookings')
      .select(cols)
      .eq('status', 'blocked')
      .gte('slot_end', new Date().toISOString())
      .order('slot_start', { ascending: true })
      .limit(100)
  ]);
  const error = booked.error || blocked.error;
  if (error) throw new Error(error.message);
  const bookings = [...(booked.data || []), ...(blocked.data || [])] as WhatsAppBookingRow[];
  const leadIds = Array.from(new Set(bookings.map((b) => b.lead_id).filter(Boolean))) as string[];
  if (leadIds.length === 0) return { bookings, leads: [] };
  const { data: leads, error: leadErr } = await supabase.from('leads').select('id, full_name').in('id', leadIds);
  if (leadErr) throw new Error(leadErr.message);
  return { bookings, leads: leads || [] };
}

export async function fetchWhatsAppAlerts(): Promise<WhatsAppAlertRow[]> {
  if (!isSupabaseConfigured) return [];
  const { data } = await supabase
    .from('notifications')
    .select('id, title, content, read, created_at')
    .eq('read', false)
    .order('created_at', { ascending: false })
    .limit(20);
  return ((data || []) as WhatsAppAlertRow[]).filter((n) =>
    /whatsapp|call booked|multiple leados/i.test(`${n.title} ${n.content}`)
  );
}

export async function markAlertRead(id: string): Promise<void> {
  if (!isSupabaseConfigured || !id) return;
  await supabase.from('notifications').update({ read: true }).eq('id', id);
}

export async function fetchWhatsAppSettings(): Promise<WhatsAppSettingsRow | null> {
  if (!isSupabaseConfigured) return null;
  const { data, error } = await supabase
    .from('whatsapp_settings')
    .select('*')
    .eq('id', 'default')
    .maybeSingle();
  if (error) throw new Error(error.message);
  return (data as WhatsAppSettingsRow) || null;
}

export async function updateWhatsAppSettings(updates: Partial<WhatsAppSettingsRow>): Promise<WhatsAppSettingsRow> {
  const { data, error } = await supabase
    .from('whatsapp_settings')
    .update({ ...updates, updated_at: new Date().toISOString() })
    .eq('id', 'default')
    .select('*')
    .single();
  if (error) throw new Error(error.message);
  return data as WhatsAppSettingsRow;
}

export async function fetchWhatsAppExclusions(): Promise<WhatsAppExclusionRow[]> {
  if (!isSupabaseConfigured) return [];
  const { data, error } = await supabase
    .from('whatsapp_exclusions')
    .select('*')
    .order('created_at', { ascending: false });
  if (error) throw new Error(error.message);
  return (data || []) as WhatsAppExclusionRow[];
}

export async function removeWhatsAppExclusion(id: string): Promise<void> {
  const { error } = await supabase.from('whatsapp_exclusions').delete().eq('id', id);
  if (error) throw new Error(error.message);
}
