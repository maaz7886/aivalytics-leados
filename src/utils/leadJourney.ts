// src/utils/leadJourney.ts
// Pure helpers & constants for AIValytics "Lead Journey — AI-Native PM Sales Funnel"

import type { Lead, Stage } from '../types';

export const JOURNEY_LIMITS = {
  MAX_DAYS_IN_FUNNEL: 10,
  SPEED_TO_LEAD_TARGET_MINUTES: 5,
  SPEED_TO_LEAD_MAX_MINUTES: 60,
  MAX_CONTACT_CALLS: 6,
  MAX_CONTACT_WHATSAPPS: 3,
  CONTACT_WINDOW_DAYS: 3,
  MAX_FOLLOWUPS: 3,
  NURTURE_REVISIT_DAYS: 45,
} as const;

export type JourneyStatus =
  | 'New'
  | 'Contacting'
  | 'Qualified'
  | 'Pitched'
  | 'Follow-up'
  | 'Won'
  | 'Disqualified'
  | 'Nurture';

export type JourneyNextStepType =
  | 'Call'
  | 'WhatsApp'
  | 'Demo callback'
  | 'Live session'
  | 'Call with Maaz'
  | 'Close the file'
  | 'Payment';

export const DISQUALIFIED_REASONS = [
  'No need',
  'No budget',
  'Wrong programme',
  'Invalid number',
  'Other',
] as const;

export const NURTURE_REASONS = [
  'No contact after 6 calls',
  'Not now / next batch',
  'Replied 2 or 3 to close-the-file',
  'Silent after close-the-file',
  'Other',
] as const;

export const JOURNEY_STAGES = [
  { step: 1, key: 'contact', label: 'Contact', subtitle: 'Day 0–3 · Max 6 calls' },
  { step: 2, key: 'qualify', label: 'Qualify', subtitle: 'BANT check (~5 min)' },
  { step: 3, key: 'pitch', label: 'Pitch & ask', subtitle: 'Offer + next step' },
  { step: 4, key: 'followup', label: 'Follow-up', subtitle: 'Day 1–7 · Max 3' },
  { step: 5, key: 'close', label: 'Close the file', subtitle: 'Day 7–10 · Final' },
] as const;

export const ALLOWED_TRANSITIONS: Record<JourneyStatus, JourneyStatus[]> = {
  New: ['Contacting', 'Qualified', 'Pitched', 'Won', 'Disqualified', 'Nurture'],
  Contacting: ['Contacting', 'Qualified', 'Pitched', 'Won', 'Disqualified', 'Nurture'],
  Qualified: ['Pitched', 'Follow-up', 'Won', 'Disqualified', 'Nurture'],
  Pitched: ['Follow-up', 'Won', 'Disqualified', 'Nurture'],
  'Follow-up': ['Follow-up', 'Won', 'Disqualified', 'Nurture'],
  Won: [],
  Disqualified: ['Contacting', 'Qualified'],
  Nurture: ['Contacting', 'Qualified'],
};

const NOT_A_FIT_REASONS = [
  'no need',
  'no budget',
  'price',
  'wrong programme',
  'wrong program',
  'invalid number',
  'not eligible',
  'unqualified',
  'not a fit',
  'experience',
];

function parseDateSafe(val?: string | null): Date | null {
  if (!val) return null;
  const d = new Date(val);
  return isNaN(d.getTime()) ? null : d;
}

export function getJourneyStatus(lead: Lead): {
  status: JourneyStatus;
  attemptCount: number;
  maxAttempts: number;
  label: string;
} {
  const stage = (lead.crmStage || 'New Lead').trim();
  const contactAttempts = lead.journeyContactAttempts ?? lead.numberOfCalls ?? 0;
  const followupCount = lead.journeyFollowupCount ?? 0;

  if (stage === 'Converted' || lead.enrollmentStatus === 'Enrolled' || lead.paymentStatus === 'Paid') {
    return { status: 'Won', attemptCount: 0, maxAttempts: 0, label: 'Won' };
  }

  if (stage === 'Unqualified' || lead.bantResult === 'Not fit') {
    return { status: 'Disqualified', attemptCount: 0, maxAttempts: 0, label: 'Disqualified' };
  }

  if (stage === 'Nurture') {
    return { status: 'Nurture', attemptCount: 0, maxAttempts: 0, label: 'Nurture' };
  }

  if (stage === 'Not Interested' || stage === 'Lost') {
    const reasonText = `${lead.exitReason || ''} ${lead.objection || ''}`.toLowerCase();
    const isNotFit = NOT_A_FIT_REASONS.some((r) => reasonText.includes(r));
    if (isNotFit) {
      return { status: 'Disqualified', attemptCount: 0, maxAttempts: 0, label: 'Disqualified' };
    }
    return { status: 'Nurture', attemptCount: 0, maxAttempts: 0, label: 'Nurture' };
  }

  if (stage === 'Follow-Up 1' || stage === 'Follow-Up 2' || stage === 'Follow-Up 3') {
    const n = stage === 'Follow-Up 3' ? 3 : stage === 'Follow-Up 2' ? 2 : 1;
    const count = Math.max(n, followupCount);
    return {
      status: 'Follow-up',
      attemptCount: count,
      maxAttempts: JOURNEY_LIMITS.MAX_FOLLOWUPS,
      label: `Follow-up (${count}/${JOURNEY_LIMITS.MAX_FOLLOWUPS})`,
    };
  }

  if (
    stage === 'Pitched' ||
    stage === 'Payment Discussion' ||
    stage === 'Payment Pending' ||
    stage === 'Mentor Session Scheduled' ||
    stage === 'Demo Session Scheduled' ||
    stage === 'Joined Session'
  ) {
    return { status: 'Pitched', attemptCount: 0, maxAttempts: 0, label: 'Pitched' };
  }

  if (stage === 'Qualified' || stage === 'Connected' || stage === 'Interested' || stage === 'Details Sent on WhatsApp') {
    return { status: 'Qualified', attemptCount: 0, maxAttempts: 0, label: 'Qualified' };
  }

  if (
    stage === 'Contacting' ||
    stage === 'Call Pending' ||
    stage === 'Call Later' ||
    stage === 'Did Not Pick The Call' ||
    stage === 'Did Not Receive Call' ||
    stage === 'Follow-Up Needed'
  ) {
    const n = Math.max(1, contactAttempts);
    return {
      status: 'Contacting',
      attemptCount: n,
      maxAttempts: JOURNEY_LIMITS.MAX_CONTACT_CALLS,
      label: `Contacting (${n}/${JOURNEY_LIMITS.MAX_CONTACT_CALLS})`,
    };
  }

  // New Lead (or unknown stage defaults safely)
  if (stage === 'New Lead' || stage === 'New') {
    return { status: 'New', attemptCount: 0, maxAttempts: JOURNEY_LIMITS.MAX_CONTACT_CALLS, label: 'New' };
  }

  return {
    status: 'Contacting',
    attemptCount: Math.max(1, contactAttempts),
    maxAttempts: JOURNEY_LIMITS.MAX_CONTACT_CALLS,
    label: `Contacting (${Math.max(1, contactAttempts)}/${JOURNEY_LIMITS.MAX_CONTACT_CALLS})`,
  };
}

export function isJourneyExited(lead: Lead): boolean {
  const { status } = getJourneyStatus(lead);
  return status === 'Won' || status === 'Disqualified' || status === 'Nurture';
}

export function getJourneyStageNumber(lead: Lead): 1 | 2 | 3 | 4 | 5 {
  const { status, attemptCount } = getJourneyStatus(lead);
  const days = getDaysInFunnel(lead);
  if (status === 'New' || status === 'Contacting') return 1;
  if (status === 'Qualified') return 2;
  if (status === 'Pitched') return 3;
  if (status === 'Follow-up') {
    if (Boolean(lead.closeFileReply) || (attemptCount >= JOURNEY_LIMITS.MAX_FOLLOWUPS && days >= 7)) {
      return 5;
    }
    return 4;
  }
  return 5;
}

export function getJourneyEnteredDate(lead: Lead): Date {
  return (
    parseDateSafe(lead.journeyEnteredAt) ||
    parseDateSafe(lead.dateCaptured) ||
    parseDateSafe(lead.createdTime) ||
    new Date()
  );
}

export function getDaysInFunnel(lead: Lead, now: Date = new Date()): number {
  const start = getJourneyEnteredDate(lead);
  const end = parseDateSafe(lead.exitedAt) || now;
  const diffMs = Math.max(0, end.getTime() - start.getTime());
  return Math.max(1, Math.ceil(diffMs / (1000 * 60 * 60 * 24)));
}

export function getRealNextStep(lead: Lead): { step: string; at: string; isMissing: boolean } {
  // Never treat synthetic normalizeLeadArchitecture nextTask as a real next step
  const hasRealColumns = Boolean(lead.nextStep && lead.nextStepAt);
  if (hasRealColumns) {
    return { step: lead.nextStep!, at: lead.nextStepAt!, isMissing: false };
  }
  const hasExplicitTask =
    lead.nextTask &&
    !lead.nextTask.id.startsWith('task-init-') &&
    Boolean(lead.nextTask.dueDateTime);
  if (hasExplicitTask && lead.nextTask) {
    return {
      step: lead.nextTask.notes || lead.nextTask.taskType || 'Follow-up',
      at: lead.nextTask.dueDateTime,
      isMissing: false,
    };
  }
  if (lead.nextFollowUp) {
    return { step: 'Scheduled follow-up', at: lead.nextFollowUp, isMissing: false };
  }
  return { step: '', at: '', isMissing: true };
}

export function isStuck(lead: Lead, now: Date = new Date()): {
  stuck: boolean;
  over10Days: boolean;
  missingNextStep: boolean;
  reasons: string[];
} {
  if (isJourneyExited(lead)) {
    return { stuck: false, over10Days: false, missingNextStep: false, reasons: [] };
  }
  const days = getDaysInFunnel(lead, now);
  const over10Days = days > JOURNEY_LIMITS.MAX_DAYS_IN_FUNNEL;
  const { isMissing } = getRealNextStep(lead);

  const reasons: string[] = [];
  if (over10Days) reasons.push(`Day ${days} > 10-day limit`);
  if (isMissing) reasons.push('Missing next step or date');

  return {
    stuck: over10Days || isMissing,
    over10Days,
    missingNextStep: isMissing,
    reasons,
  };
}

export function getSpeedToLead(lead: Lead, now: Date = new Date()): {
  minutes: number;
  completed: boolean;
  level: 'ok' | 'amber' | 'red';
  label: string;
} {
  const captured = parseDateSafe(lead.dateCaptured) || parseDateSafe(lead.createdTime) || getJourneyEnteredDate(lead);
  const firstCall = parseDateSafe(lead.firstCallAt);

  if (firstCall) {
    const mins = Math.max(0, Math.round((firstCall.getTime() - captured.getTime()) / 60000));
    const level = mins <= JOURNEY_LIMITS.SPEED_TO_LEAD_TARGET_MINUTES ? 'ok' : mins <= JOURNEY_LIMITS.SPEED_TO_LEAD_MAX_MINUTES ? 'amber' : 'red';
    return {
      minutes: mins,
      completed: true,
      level,
      label: `First call in ${mins}m`,
    };
  }

  if (typeof lead.timeToFirstCallSeconds === 'number' && lead.timeToFirstCallSeconds >= 0) {
    const mins = Math.round(lead.timeToFirstCallSeconds / 60);
    const level = mins <= JOURNEY_LIMITS.SPEED_TO_LEAD_TARGET_MINUTES ? 'ok' : mins <= JOURNEY_LIMITS.SPEED_TO_LEAD_MAX_MINUTES ? 'amber' : 'red';
    return { minutes: mins, completed: true, level, label: `First call in ${mins}m` };
  }

  const elapsedMins = Math.max(0, Math.round((now.getTime() - captured.getTime()) / 60000));
  const level = elapsedMins <= JOURNEY_LIMITS.SPEED_TO_LEAD_TARGET_MINUTES ? 'ok' : elapsedMins <= JOURNEY_LIMITS.SPEED_TO_LEAD_MAX_MINUTES ? 'amber' : 'red';
  const remaining = Math.max(0, JOURNEY_LIMITS.SPEED_TO_LEAD_TARGET_MINUTES - elapsedMins);

  return {
    minutes: elapsedMins,
    completed: false,
    level,
    label: remaining > 0 ? `${remaining}m left (<5m SLA)` : `${elapsedMins}m elapsed (>5m SLA)`,
  };
}

export function getLimitState(lead: Lead): {
  calls: number;
  maxCalls: number;
  callsAtLimit: boolean;
  whatsapps: number;
  maxWhatsapps: number;
  whatsappsAtLimit: boolean;
  followups: number;
  maxFollowups: number;
  followupsAtLimit: boolean;
  discountOffered: boolean;
} {
  const calls = lead.journeyContactAttempts ?? lead.numberOfCalls ?? 0;
  const whatsapps = lead.journeyWhatsappCount ?? 0;
  const { status, attemptCount } = getJourneyStatus(lead);
  const followups = Math.max(lead.journeyFollowupCount ?? 0, status === 'Follow-up' ? attemptCount : 0);

  return {
    calls,
    maxCalls: JOURNEY_LIMITS.MAX_CONTACT_CALLS,
    callsAtLimit: calls >= JOURNEY_LIMITS.MAX_CONTACT_CALLS,
    whatsapps,
    maxWhatsapps: JOURNEY_LIMITS.MAX_CONTACT_WHATSAPPS,
    whatsappsAtLimit: whatsapps >= JOURNEY_LIMITS.MAX_CONTACT_WHATSAPPS,
    followups,
    maxFollowups: JOURNEY_LIMITS.MAX_FOLLOWUPS,
    followupsAtLimit: followups >= JOURNEY_LIMITS.MAX_FOLLOWUPS,
    discountOffered: Boolean(lead.discountOffered),
  };
}

export function getSuggestedAction(lead: Lead, now: Date = new Date()): string {
  const { status } = getJourneyStatus(lead);
  const limits = getLimitState(lead);
  const days = getDaysInFunnel(lead, now);

  if (status === 'Won') return 'Enrolled & Won';
  if (status === 'Disqualified') return `Disqualified (${lead.exitReason || 'Not a fit'})`;
  if (status === 'Nurture') return `Nurture (${lead.exitReason || 'Revisit later'})`;
  if (days >= 7 && (status === 'Follow-up' || status === 'Pitched')) {
    return 'Stage 5: Send Close-the-file message + 1 final call';
  }
  if (status === 'New') return 'Call within 5 minutes (First contact)';
  if (status === 'Contacting') {
    if (limits.callsAtLimit) return '6 calls reached — send last-try WhatsApp or move to Nurture';
    return `Call attempt ${limits.calls + 1}/6 at a different time of day`;
  }
  if (status === 'Qualified') return 'Complete BANT & Pitch AI-Native PM offer';
  if (status === 'Pitched') return 'Book Follow-up 1 (demo, live session, or Maaz call)';
  if (status === 'Follow-up') {
    if (limits.followupsAtLimit) return '3 follow-ups done — move to Close the file';
    return `Run Follow-up ${limits.followups + 1}/3 with something new`;
  }
  return 'Set next step & date';
}

export function journeyStatusToCanonicalStage(status: JourneyStatus, followUpNum: number = 1): Stage {
  switch (status) {
    case 'New':
      return 'New Lead';
    case 'Contacting':
      return 'Contacting' as Stage;
    case 'Qualified':
      return 'Qualified';
    case 'Pitched':
      return 'Pitched';
    case 'Follow-up':
      return followUpNum >= 3 ? 'Follow-Up 3' : followUpNum === 2 ? 'Follow-Up 2' : 'Follow-Up 1';
    case 'Won':
      return 'Converted';
    case 'Disqualified':
      return 'Unqualified';
    case 'Nurture':
      return 'Nurture';
  }
}
