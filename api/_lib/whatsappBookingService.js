// api/_lib/whatsappBookingService.js
// IST call slot generation, atomic booking, LeadOS updates, and admin-only booking actions.

import crypto from 'node:crypto';

const IST_OFFSET_MS = 330 * 60 * 1000; // UTC+05:30
const ONE_MIN_MS = 60 * 1000;
const ONE_HOUR_MS = 60 * ONE_MIN_MS;
const SEVEN_DAYS_MS = 7 * 24 * ONE_HOUR_MS;

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

function parseHmToMinutes(hm, fallbackMinutes) {
  const m = /^(\d{1,2}):(\d{2})$/.exec(String(hm || '').trim());
  if (!m) return fallbackMinutes;
  const h = Number(m[1]);
  const min = Number(m[2]);
  if (h < 0 || h > 24 || min < 0 || min > 59) return fallbackMinutes;
  return h * 60 + min;
}

export function toIstParts(utcMs) {
  const ist = new Date(utcMs + IST_OFFSET_MS);
  const year = ist.getUTCFullYear();
  const month = ist.getUTCMonth(); // 0-11
  const day = ist.getUTCDate();
  const dow = ist.getUTCDay();
  const hour = ist.getUTCHours();
  const minute = ist.getUTCMinutes();
  const mm = String(month + 1).padStart(2, '0');
  const dd = String(day).padStart(2, '0');
  const dateKey = `${year}-${mm}-${dd}`;

  const h12 = hour % 12 === 0 ? 12 : hour % 12;
  const ampm = hour >= 12 ? 'PM' : 'AM';
  const timeLabel = `${h12}:${String(minute).padStart(2, '0')} ${ampm}`;
  const dayDateLabel = `${WEEKDAYS[dow]}, ${day} ${MONTHS[month]}`;
  const shortLabel = `${WEEKDAYS[dow]} ${day} ${MONTHS[month]} ${timeLabel}`;

  return {
    year,
    month,
    day,
    dow,
    hour,
    minute,
    minutesOfDay: hour * 60 + minute,
    dateKey,
    dayDateLabel,
    timeLabel,
    shortLabel
  };
}

export function istDateMinuteToUtcMs(year, month, day, minutesOfDay) {
  const utcMidnight = Date.UTC(year, month, day, 0, 0, 0, 0) - IST_OFFSET_MS;
  return utcMidnight + minutesOfDay * ONE_MIN_MS;
}

export function getPeriodKeyForMinutes(minutesOfDay) {
  if (minutesOfDay >= 10 * 60 && minutesOfDay < 13 * 60) return 'morning';
  if (minutesOfDay >= 13 * 60 && minutesOfDay < 17 * 60) return 'afternoon';
  if (minutesOfDay >= 17 * 60 && minutesOfDay < 22 * 60) return 'evening';
  return 'other';
}

export const PERIOD_LABELS = {
  morning: 'Morning (10 AM–1 PM)',
  afternoon: 'Afternoon (1–5 PM)',
  evening: 'Evening (5–10 PM)'
};

export async function loadActiveCallBookings(supabase, callOwner, fromIso, toIso) {
  const { data, error } = await supabase
    .from('call_bookings')
    .select('id, lead_id, slot_start, slot_end, status')
    .eq('call_owner', callOwner)
    .in('status', ['booked', 'blocked']);

  if (error) {
    throw new Error(`Failed to load call_bookings: ${error.message}`);
  }

  const fromMs = Date.parse(fromIso);
  const toMs = Date.parse(toIso);
  return (data || [])
    .map((b) => ({
      ...b,
      startMs: Date.parse(b.slot_start),
      endMs: Date.parse(b.slot_end)
    }))
    .filter((b) => b.endMs > fromMs && b.startMs < toMs);
}

export async function generateFreeSlots(supabase, settings, nowMs = Date.now()) {
  const callOwner = settings?.call_owner || 'Maaz';
  const startMin = parseHmToMinutes(settings?.call_hours_start, 10 * 60);
  const endMin = parseHmToMinutes(settings?.call_hours_end, 22 * 60);
  const slotLen = Math.max(15, Number(settings?.slot_length_minutes || 30));

  const minStartMs = nowMs + ONE_HOUR_MS;
  const maxStartMs = nowMs + SEVEN_DAYS_MS;

  const busy = await loadActiveCallBookings(
    supabase,
    callOwner,
    new Date(minStartMs).toISOString(),
    new Date(maxStartMs + slotLen * ONE_MIN_MS).toISOString()
  );

  const startIst = toIstParts(nowMs);
  const slots = [];

  for (let dayOffset = 0; dayOffset <= 7; dayOffset++) {
    const baseIst = toIstParts(istDateMinuteToUtcMs(startIst.year, startIst.month, startIst.day, 0) + dayOffset * 24 * ONE_HOUR_MS);
    for (let m = startMin; m + slotLen <= endMin; m += slotLen) {
      const slotStartMs = istDateMinuteToUtcMs(baseIst.year, baseIst.month, baseIst.day, m);
      const slotEndMs = slotStartMs + slotLen * ONE_MIN_MS;

      if (slotStartMs < minStartMs || slotStartMs > maxStartMs) continue;

      const overlaps = busy.some((b) => b.startMs < slotEndMs && b.endMs > slotStartMs);
      if (overlaps) continue;

      const ist = toIstParts(slotStartMs);
      slots.push({
        slotStartIso: new Date(slotStartMs).toISOString(),
        slotEndIso: new Date(slotEndMs).toISOString(),
        slotStartMs,
        slotEndMs,
        dateKey: ist.dateKey,
        dayDateLabel: ist.dayDateLabel,
        timeLabel: ist.timeLabel,
        shortLabel: ist.shortLabel,
        periodKey: getPeriodKeyForMinutes(ist.minutesOfDay)
      });
    }
  }

  return slots;
}

export function isSlotValidForSettings(slotStartMs, settings, nowMs = Date.now()) {
  if (!Number.isFinite(slotStartMs)) return false;
  const minStartMs = nowMs + ONE_HOUR_MS;
  const maxStartMs = nowMs + SEVEN_DAYS_MS;
  if (slotStartMs < minStartMs || slotStartMs > maxStartMs) return false;

  const startMin = parseHmToMinutes(settings?.call_hours_start, 10 * 60);
  const endMin = parseHmToMinutes(settings?.call_hours_end, 22 * 60);
  const slotLen = Math.max(15, Number(settings?.slot_length_minutes || 30));

  const ist = toIstParts(slotStartMs);
  if (ist.minutesOfDay < startMin || ist.minutesOfDay + slotLen > endMin) return false;
  if ((ist.minutesOfDay - startMin) % slotLen !== 0) return false;
  return true;
}

export function summarizeDaysFromSlots(slots) {
  const byDay = new Map();
  for (const s of slots) {
    if (!byDay.has(s.dateKey)) {
      byDay.set(s.dateKey, { dateKey: s.dateKey, dayLabel: s.dayDateLabel, freeCount: 0 });
    }
    byDay.get(s.dateKey).freeCount++;
  }
  return Array.from(byDay.values());
}

export function summarizePeriodsForDay(slots, dateKey) {
  const daySlots = slots.filter((s) => s.dateKey === dateKey);
  const order = ['morning', 'afternoon', 'evening'];
  const out = [];
  for (const key of order) {
    const count = daySlots.filter((s) => s.periodKey === key).length;
    if (count > 0) {
      out.push({ key, label: PERIOD_LABELS[key], freeCount: count });
    }
  }
  return out;
}

export async function bookCallSlot(
  supabase,
  { conversation, leadId, slotStartIso, settings, nowMs = Date.now() }
) {
  const slotStartMs = Date.parse(String(slotStartIso || ''));
  if (!isSlotValidForSettings(slotStartMs, settings, nowMs)) {
    return { booked: false, reason: 'slot_expired_or_invalid' };
  }

  const slotLen = Math.max(15, Number(settings?.slot_length_minutes || 30));
  const slotEndIso = new Date(slotStartMs + slotLen * ONE_MIN_MS).toISOString();
  const callOwner = settings?.call_owner || 'Maaz';
  const bookingId = `wabk-${Date.now()}-${crypto.randomBytes(4).toString('hex')}`;

  const { data, error } = await supabase
    .rpc('book_whatsapp_call_slot', {
      p_booking_id: bookingId,
      p_lead_id: leadId || '',
      p_conversation_id: conversation.id,
      p_call_owner: callOwner,
      p_slot_start: new Date(slotStartMs).toISOString(),
      p_slot_end: slotEndIso,
      p_notes: 'Booked via WhatsApp qualification flow'
    })
    .single();

  if (error) {
    throw new Error(`Failed to book call slot: ${error.message}`);
  }

  if (!data?.booked) {
    return {
      booked: false,
      reason: data?.reason || 'slot_taken',
      existingBookingId: data?.booking_id || null,
      existingSlotStartIso: data?.slot_start ? new Date(data.slot_start).toISOString() : null
    };
  }

  const ist = toIstParts(slotStartMs);
  const nowIso = new Date(nowMs).toISOString();
  const followUpErrors = [];

  // Update LeadOS lead next step & timeline (#7: check errors, never silently ignore)
  if (leadId) {
    const { error: leadUpdErr } = await supabase
      .from('leads')
      .update({
        next_step: `Call with ${callOwner} on ${ist.dayDateLabel} at ${ist.timeLabel} IST`,
        next_step_at: new Date(slotStartMs).toISOString(),
        next_step_type: 'Call with Maaz',
        updated_at: nowIso
      })
      .eq('id', leadId);
    if (leadUpdErr) {
      followUpErrors.push(`leads update failed: ${leadUpdErr.message}`);
    }

    const { error: tlErr } = await supabase.from('lead_timeline').insert({
      id: `evt-${Date.now()}-${crypto.randomBytes(4).toString('hex')}`,
      lead_id: leadId,
      event_type: 'call_booked',
      performed_by: 'WhatsApp Automation',
      performed_by_name: 'WhatsApp Automation',
      details: {
        bookingId,
        callOwner,
        slotStart: new Date(slotStartMs).toISOString(),
        slotEnd: slotEndIso,
        istLabel: `${ist.dayDateLabel} at ${ist.timeLabel} IST`
      },
      created_at: nowIso
    });
    if (tlErr) {
      followUpErrors.push(`timeline insert failed: ${tlErr.message}`);
    }
  }

  // Alert Maaz and assignee
  const assignee = conversation.assignee || settings?.default_assignee || 'Yameen';
  const { error: notifErr } = await supabase.from('notifications').insert({
    id: `notif-${Date.now()}-${crypto.randomBytes(4).toString('hex')}`,
    title: `New Call Booked (${callOwner})`,
    content: `WhatsApp lead (${conversation.phone || conversation.id}, assignee: ${assignee}) booked a call with ${callOwner} for ${ist.dayDateLabel} at ${ist.timeLabel} IST.`,
    read: false,
    created_at: nowIso
  });
  if (notifErr) {
    followUpErrors.push(`notification insert failed: ${notifErr.message}`);
  }

  if (followUpErrors.length > 0) {
    const errSummary = followUpErrors.join('; ');
    await supabase
      .from('call_bookings')
      .update({
        needs_review: true,
        notes: `Booking follow-up error: ${errSummary}`,
        updated_at: new Date().toISOString()
      })
      .eq('id', bookingId);
    throw new Error(`Booking created (${bookingId}) but follow-up failed: ${errSummary}`);
  }

  return {
    booked: true,
    bookingId,
    slotStartIso: new Date(slotStartMs).toISOString(),
    slotEndIso,
    dayDateLabel: ist.dayDateLabel,
    timeLabel: ist.timeLabel
  };
}

// ---------------------------------------------------------------------------
// Admin-only booking management functions (server-verified Supabase session)
// ---------------------------------------------------------------------------
async function assertAdminUser(supabase, accessToken) {
  const token = typeof accessToken === 'string' ? accessToken.trim() : '';
  if (!token || !supabase?.auth?.getUser) {
    const err = new Error('Unauthorized: Server-verified admin session token required.');
    err.statusCode = 401;
    throw err;
  }

  const { data: userData, error: userErr } = await supabase.auth.getUser(token);
  const user = userData?.user;
  if (userErr || !user?.email || !user.email_confirmed_at) {
    const err = new Error('Unauthorized: Invalid or unconfirmed Supabase session.');
    err.statusCode = 401;
    throw err;
  }

  const email = user.email.trim().toLowerCase();
  const { data: roster, error } = await supabase
    .from('leados_access_roster')
    .select('email, role')
    .eq('email', email)
    .maybeSingle();

  if (error || !roster || roster.role !== 'admin') {
    const err = new Error('Forbidden: Admin access required for booking management.');
    err.statusCode = 403;
    throw err;
  }
  return email;
}

function actionError(message, statusCode) {
  const err = new Error(message);
  err.statusCode = statusCode;
  return err;
}

const UNAVAILABLE = 'Overlapping active call booking or blocked time: that time is not available.';

function isClash(error) {
  return ['23P01', '23505'].includes(error?.code) || /overlap|excl_call_bookings|duplicate key/i.test(error?.message || '');
}

function parseSlot(start, end) {
  const startMs = Date.parse(start);
  const endMs = Date.parse(end);
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs <= startMs) {
    throw actionError('Enter a start time and a later end time.', 400);
  }
  return { startIso: new Date(startMs).toISOString(), endIso: new Date(endMs).toISOString(), startMs, endMs };
}

async function loadOpenBooking(supabase, bookingId, allowed) {
  const { data, error } = await supabase.from('call_bookings').select('*').eq('id', bookingId).maybeSingle();
  if (error) throw new Error(`Failed to load booking: ${error.message}`);
  if (!data) throw actionError('Booking not found.', 404);
  if (!allowed.includes(data.status)) {
    throw actionError(`This booking is already ${data.status}. Refresh the list.`, 409);
  }
  return data;
}

// Keep the lead's "next step" in line with the call. Never overwrites a next step someone else set.
async function syncLeadNextStep(supabase, leadId, fields) {
  if (!leadId) return;
  const { error } = await supabase
    .from('leads')
    .update({ ...fields, updated_at: new Date().toISOString() })
    .eq('id', leadId)
    .eq('next_step_type', 'Call with Maaz');
  if (error) console.error('[whatsapp-booking] lead next step not updated:', error.message);
}

export async function adminBlockCallTime(supabase, accessToken, { callOwner, slotStart, slotEnd, notes = '' }) {
  const adminEmail = await assertAdminUser(supabase, accessToken);
  const slot = parseSlot(slotStart, slotEnd);
  let owner = callOwner;
  if (!owner) {
    const { data: settings } = await supabase.from('whatsapp_settings').select('call_owner').eq('id', 'default').maybeSingle();
    owner = settings?.call_owner || 'Maaz';
  }
  const id = `wabk-blk-${Date.now()}-${crypto.randomBytes(4).toString('hex')}`;
  const nowIso = new Date().toISOString();

  const { data, error } = await supabase
    .from('call_bookings')
    .insert({
      id,
      call_owner: owner,
      slot_start: slot.startIso,
      slot_end: slot.endIso,
      status: 'blocked',
      notes: String(notes || ''),
      updated_by: adminEmail,
      created_at: nowIso,
      updated_at: nowIso
    })
    .select('*')
    .single();

  if (error) {
    if (isClash(error)) throw actionError(UNAVAILABLE, 409);
    throw new Error(`Failed to block call time: ${error.message}`);
  }
  return data;
}

export async function adminCancelCallBooking(supabase, accessToken, { bookingId, reason = '' }) {
  const adminEmail = await assertAdminUser(supabase, accessToken);
  const booking = await loadOpenBooking(supabase, bookingId, ['booked', 'blocked']);
  const nowIso = new Date().toISOString();

  const { data, error } = await supabase
    .from('call_bookings')
    .update({
      status: 'cancelled',
      notes: String(reason || ''),
      updated_by: adminEmail,
      updated_at: nowIso
    })
    .eq('id', bookingId)
    .eq('status', booking.status)
    .select('*')
    .single();

  if (error) {
    throw new Error(`Failed to cancel booking: ${error.message}`);
  }
  if (booking.status === 'booked') {
    await syncLeadNextStep(supabase, booking.lead_id, { next_step: null, next_step_at: null, next_step_type: null });
  }
  return data;
}

export async function adminRescheduleCallBooking(supabase, accessToken, { bookingId, newSlotStart, newSlotEnd, notes = '' }) {
  const adminEmail = await assertAdminUser(supabase, accessToken);
  const slot = parseSlot(newSlotStart, newSlotEnd);
  await loadOpenBooking(supabase, bookingId, ['booked']);
  const newId = `wabk-${Date.now()}-${crypto.randomBytes(4).toString('hex')}`;
  // One transaction: if the new time clashes, the original booking stays
  const { data: created, error } = await supabase
    .rpc('admin_reschedule_call_booking', {
      p_booking_id: bookingId,
      p_new_booking_id: newId,
      p_new_slot_start: slot.startIso,
      p_new_slot_end: slot.endIso,
      p_notes: String(notes || ''),
      p_admin_email: adminEmail
    })
    .single();

  if (error || !created) {
    if (isClash(error)) throw actionError(UNAVAILABLE, 409);
    throw new Error(`Failed to reschedule booking: ${error?.message || 'Unknown error'}`);
  }
  const ist = toIstParts(slot.startMs);
  await syncLeadNextStep(supabase, created.lead_id, {
    next_step: `Call with ${created.call_owner} on ${ist.dayDateLabel} at ${ist.timeLabel} IST`,
    next_step_at: slot.startIso
  });
  return created;
}

export async function adminMarkCallOutcome(supabase, accessToken, { bookingId, outcome, notes = '' }) {
  const adminEmail = await assertAdminUser(supabase, accessToken);
  if (!['completed', 'missed'].includes(outcome)) {
    throw actionError('Outcome must be "completed" or "missed".', 400);
  }
  await loadOpenBooking(supabase, bookingId, ['booked']);
  const nowIso = new Date().toISOString();
  const { data, error } = await supabase
    .from('call_bookings')
    .update({
      status: outcome,
      completed_at: nowIso,
      notes: String(notes || ''),
      updated_by: adminEmail,
      updated_at: nowIso
    })
    .eq('id', bookingId)
    .eq('status', 'booked')
    .select('*')
    .single();

  if (error) {
    throw new Error(`Failed to mark booking outcome: ${error.message}`);
  }
  return data;
}
