// When each lead is due a follow-up, for the calendar and the "due today" list.

interface FollowUpSource {
  nextStepAt?: string;
  nextTask?: { dueDateTime?: string } | null;
  nextFollowUp?: string;
}

export const followUpAt = (lead: FollowUpSource): string =>
  lead.nextStepAt || lead.nextTask?.dueDateTime || lead.nextFollowUp || '';

function parse(value: string): Date | null {
  // A date without a time is that day here, not midnight UTC
  const d = new Date(value.length === 10 ? `${value}T00:00` : value.replace(' ', 'T'));
  return Number.isNaN(d.getTime()) ? null : d;
}

/** The calendar day in the user's own time zone, as YYYY-MM-DD. */
export function dayKey(value: Date | string): string {
  const d = typeof value === 'string' ? parse(value) : value;
  if (!d) return '';
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

export function timeLabel(value: string): string {
  const d = value.length > 10 ? parse(value) : null;
  return d ? d.toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit' }) : 'Any time';
}

export const byFollowUpTime = <T extends FollowUpSource>(a: T, b: T) =>
  (parse(followUpAt(a))?.getTime() || 0) - (parse(followUpAt(b))?.getTime() || 0);

/** Follow-ups from earlier days that are still open, and the ones for today, earliest first. */
export function dueFollowUps<T extends FollowUpSource>(leads: T[], now = new Date()): { missed: T[]; today: T[] } {
  const today = dayKey(now);
  const dated = leads.filter((l) => dayKey(followUpAt(l))).sort(byFollowUpTime);
  return {
    missed: dated.filter((l) => dayKey(followUpAt(l)) < today),
    today: dated.filter((l) => dayKey(followUpAt(l)) === today)
  };
}
