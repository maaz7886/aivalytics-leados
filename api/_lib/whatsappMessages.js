// api/_lib/whatsappMessages.js
// Single source of truth for all Phase 3 WhatsApp automated message wording, buttons, and lists.
// Meta limits:
// - Interactive reply buttons: max 3 buttons, title <= 20 chars
// - Interactive list: max 10 rows total, list button <= 20 chars, section title <= 24 chars, row title <= 24 chars

export function formatInrFee(fee) {
  const num = Number(fee);
  if (!Number.isFinite(num) || num <= 0) return '68,999';
  return num.toLocaleString('en-IN');
}

export function extractFirstName(fullName) {
  const raw = String(fullName || '').trim();
  if (!raw) return '';
  const lower = raw.toLowerCase();
  if (['whatsapp lead', 'unknown', 'lead', 'user', 'test'].includes(lower)) return '';
  const first = raw.split(/\s+/)[0].replace(/[^a-zA-Z'-]/g, '');
  if (!first || first.length < 2) return '';
  return first;
}

export function buildStep1Message({ firstName = '', isFreeLearning = false } = {}) {
  const greeting = firstName ? `Hi ${firstName}!` : 'Hi!';
  const intro = isFreeLearning
    ? 'One quick question so we can guide you properly.'
    : 'Two quick questions so we can guide you properly.';

  return {
    messageType: 'interactive_buttons',
    textBody:
      `${greeting} Thanks for your interest in the AIValytics AI-Native PM Program. ${intro}\n\n` +
      `When would you like to start the AI-Native PM Program?`,
    buttons: [
      { id: 'step1:this_month', title: 'This month' },
      { id: 'step1:1_3_months', title: 'In 1–3 months' },
      { id: 'step1:just_exploring', title: 'Just exploring' }
    ]
  };
}

export function buildStep2Message({ programFee = 68999 } = {}) {
  return {
    messageType: 'interactive_buttons',
    textBody: `The program fee is ₹${formatInrFee(programFee)}. Which option suits you best?`,
    buttons: [
      { id: 'step2:full', title: 'Pay in full' },
      { id: 'step2:installments', title: 'Pay in installments' },
      { id: 'step2:not_budget', title: 'Not in my budget' }
    ]
  };
}

export function buildStep3AMessage({ slots = [], bodyOverride = '' } = {}) {
  const rows = slots.slice(0, 3).map((s) => ({
    id: `step3a:slot:${s.slotStartIso}`,
    title: s.shortLabel.slice(0, 24),
    description: `${s.dayDateLabel} at ${s.timeLabel} IST`.slice(0, 72)
  }));
  rows.push({
    id: 'step3a:another_time',
    title: 'Another time',
    description: 'Pick another day and time in IST'
  });

  return {
    messageType: 'interactive_list',
    textBody:
      bodyOverride ||
      "Great, let's set up a short call to see if the program is right for you. Which time works best? All times are in IST.",
    listButtonText: 'Pick a time',
    sections: [
      {
        title: 'Available IST slots',
        rows
      }
    ]
  };
}

export function buildStep3BMessage({ curriculumLink = '' } = {}) {
  const link = String(curriculumLink || '').trim();
  const textBody = link
    ? `No problem. Here's the curriculum so you can take a look: ${link}\n\nIf you'd like to talk it through, you can book a short call.`
    : `No problem. If you'd like to talk it through, you can book a short call.`;

  return {
    messageType: 'interactive_buttons',
    textBody,
    buttons: [{ id: 'step3b:book_call', title: 'Book a call' }]
  };
}

export function buildStep4BookedMessage({ dayDateLabel, timeLabel }) {
  return {
    messageType: 'text',
    textBody: `You're booked for ${dayDateLabel} at ${timeLabel} IST. Maaz from AIValytics will call you on this number. If you need to change the time, just reply here.`
  };
}

export function buildAnotherTimeDaysMessage(days = []) {
  return {
    messageType: 'interactive_list',
    textBody: 'Which day works best for your call? All times are in IST.',
    listButtonText: 'Choose a day',
    sections: [
      {
        title: 'Available days',
        rows: days.slice(0, 10).map((d) => ({
          id: `day:${d.dateKey}`,
          title: d.dayLabel.slice(0, 24),
          description: `${d.freeCount} free slot${d.freeCount === 1 ? '' : 's'}`
        }))
      }
    ]
  };
}

export function buildAnotherTimePeriodsMessage(dateKey, dayLabel, periods = []) {
  return {
    messageType: 'interactive_list',
    textBody: `Which part of the day on ${dayLabel} works best (IST)?`,
    listButtonText: 'Choose time of day',
    sections: [
      {
        title: dayLabel.slice(0, 24),
        rows: periods.slice(0, 10).map((p) => ({
          id: `period:${dateKey}:${p.key}`,
          title: p.label.slice(0, 24),
          description: `${p.freeCount} free slot${p.freeCount === 1 ? '' : 's'}`
        }))
      }
    ]
  };
}

export function buildAnotherTimeSlotsMessage(dayLabel, periodLabel, slots = []) {
  return {
    messageType: 'interactive_list',
    textBody: `Choose a ${periodLabel.toLowerCase()} slot on ${dayLabel} (IST):`,
    listButtonText: 'Pick a slot',
    sections: [
      {
        title: `${dayLabel}`.slice(0, 24),
        rows: slots.slice(0, 10).map((s) => ({
          id: `slot:${s.slotStartIso}`,
          title: `${s.timeLabel} IST`.slice(0, 24),
          description: `${s.dayDateLabel}`.slice(0, 72)
        }))
      }
    ]
  };
}

export const PHASE3_TEXT = {
  QUESTION_OR_MEDIA_HANDOFF:
    "Thanks for your question. I've passed it to our team, and someone will reply here.",
  OPT_OUT_CONFIRMATION:
    "You won't receive any more automatic messages from us.",
  REMINDER:
    'Just checking in. Would you like to continue? You can pick an option above, or reply here if you have a question.',
  SLOT_TAKEN_APOLOGY:
    'Sorry, that slot was just taken. Please pick another time below (all times in IST).',
  NO_SLOTS_AVAILABLE:
    "Thanks! Our call slots are currently full. Our team will message you here with a time shortly.",
  FORM_TEMPLATE_BODY:
    'Hi {{1}}, thanks for applying to the AIValytics AI-Native PM Program. When would you like to start?',
  FORM_TEMPLATE_BUTTONS: ['This month', 'In 1–3 months', 'Just exploring']
};
