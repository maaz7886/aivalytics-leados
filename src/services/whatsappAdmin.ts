// src/services/whatsappAdmin.ts
// Pure helpers for the admin WhatsApp screens (no Supabase or browser imports, so they can be tested).

import type { WhatsAppBookingRow, WhatsAppSettingsRow } from './whatsappService';

export const FORM_TEMPLATE_CONFIRM_TEXT =
  'Only turn this on if the template is already approved by Meta. Each template message is paid. ' +
  'Only people who submit the form from now on can receive it, between 10 AM and 9 PM IST.';

/** Reads a datetime-local value as IST, whatever the browser's own time zone is. */
export function istInputToIso(value: string): string {
  const ms = Date.parse(`${value}:00+05:30`);
  return Number.isFinite(ms) ? new Date(ms).toISOString() : '';
}

export type CallRow = WhatsAppBookingRow & { leadName: string };

export function buildCallLists(
  bookings: WhatsAppBookingRow[],
  leads: { id: string; full_name?: string | null }[],
  nowMs = Date.now()
): { upcoming: CallRow[]; needsOutcome: CallRow[] } {
  const names = new Map(leads.map((l) => [l.id, l.full_name || '']));
  const rows = bookings
    .filter((b) => b.status === 'booked' || b.status === 'blocked')
    .map((b) => ({ ...b, leadName: (b.lead_id && names.get(b.lead_id)) || 'Unknown lead' }))
    .sort((a, b) => Date.parse(a.slot_start) - Date.parse(b.slot_start));
  return {
    upcoming: rows.filter((b) => Date.parse(b.slot_end) > nowMs),
    needsOutcome: rows.filter((b) => b.status === 'booked' && Date.parse(b.slot_end) <= nowMs)
  };
}

/** The general settings form never sends the form-template switch. */
export function buildSettingsFormPatch(
  settings: WhatsAppSettingsRow,
  testNumbersText: string
): Partial<WhatsAppSettingsRow> {
  return {
    test_mode: settings.test_mode,
    test_numbers: testNumbersText.split(/[\n,]+/).map((s) => s.trim()).filter(Boolean),
    curriculum_link: settings.curriculum_link,
    call_owner: settings.call_owner,
    call_hours_start: settings.call_hours_start,
    call_hours_end: settings.call_hours_end,
    slot_length_minutes: Number(settings.slot_length_minutes || 30),
    default_assignee: settings.default_assignee
  };
}
