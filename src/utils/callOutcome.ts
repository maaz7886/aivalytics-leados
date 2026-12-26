// src/utils/callOutcome.ts
// The call outcomes a salesperson picks from, and what each one does to the 10-day journey.

export type CallOutcomeValue =
  | 'Interested'
  | 'Need More Information'
  | 'Details Sent on WhatsApp'
  | 'Follow-Up Required'
  | 'Qualified'
  | 'Unqualified'
  | 'Not Interested'
  | 'Did Not Receive Call'
  | 'Invalid number';

export const CALL_OUTCOMES: Array<{ value: CallOutcomeValue; label: string }> = [
  { value: 'Interested', label: 'Interested' },
  { value: 'Need More Information', label: 'Need more information' },
  { value: 'Details Sent on WhatsApp', label: 'Details sent' },
  { value: 'Follow-Up Required', label: 'Follow-up required' },
  { value: 'Qualified', label: 'Qualified' },
  { value: 'Unqualified', label: 'Unqualified' },
  { value: 'Not Interested', label: 'Not interested' },
  { value: 'Did Not Receive Call', label: 'Did not receive the call' },
  { value: 'Invalid number', label: 'Invalid number' }
];

const MISSED = ['No answer', 'Busy', 'Did Not Receive Call', 'Did Not Pick The Call'];
const NOT_CONNECTED = [...MISSED, 'Invalid number', 'Call Initiated'];

export const isMissedOutcome = (outcome: string) => MISSED.includes(outcome);
export const isConnectedOutcome = (outcome: string) => Boolean(outcome) && !NOT_CONNECTED.includes(outcome);
export const isExitOutcome = (outcome: string) =>
  outcome === 'Unqualified' || outcome === 'Not Interested' || outcome === 'Invalid number';

// Strongest first: the one that decides where the lead goes when several are picked
const PRIORITY: CallOutcomeValue[] = [
  'Qualified',
  'Interested',
  'Details Sent on WhatsApp',
  'Need More Information',
  'Follow-Up Required'
];

/** A connected call can have several outcomes. A missed or closing outcome always stands alone. */
export function toggleOutcome(selected: CallOutcomeValue[], value: CallOutcomeValue): CallOutcomeValue[] {
  if (selected.includes(value)) return selected.filter((o) => o !== value);
  if (!PRIORITY.includes(value)) return [value];
  return [...selected.filter((o) => PRIORITY.includes(o)), value];
}

export function primaryOutcome(selected: CallOutcomeValue[]): CallOutcomeValue | '' {
  return PRIORITY.find((o) => selected.includes(o)) ?? selected[0] ?? '';
}

/**
 * The stage a call leaves the lead in. `status` is the journey status before the call.
 * A call never moves a lead back to an earlier stage, or reopens one that has exited.
 */
export function planCallOutcome(
  outcome: CallOutcomeValue,
  status: string,
  currentStage: string,
  followUpsDone: number,
  pitched: boolean
): { stage: string; followUpNumber?: number } {
  if (outcome === 'Unqualified' || outcome === 'Invalid number') return { stage: 'Unqualified' };
  if (outcome === 'Not Interested') return { stage: 'Not Interested' };
  if (status === 'Won' || status === 'Disqualified' || status === 'Nurture') return { stage: currentStage };
  if (isMissedOutcome(outcome)) {
    return { stage: status === 'New' || status === 'Contacting' ? 'Contacting' : currentStage };
  }
  if (status === 'Pitched' || status === 'Follow-up') {
    const followUpNumber = Math.min(3, followUpsDone + 1);
    return { stage: `Follow-Up ${followUpNumber}`, followUpNumber };
  }
  if (pitched) return { stage: 'Pitched' };
  if (outcome === 'Interested' || outcome === 'Qualified' || outcome === 'Details Sent on WhatsApp') {
    return { stage: outcome };
  }
  return { stage: 'Connected' };
}

/** How many calls reached the lead, and when the latest one did, from the call notes. */
export function connectionSummary(history?: { rawNotes?: string; date?: string }[]): {
  count: number;
  lastAt?: string;
} {
  let count = 0;
  let lastAt: string | undefined;
  for (const note of history || []) {
    const outcome = note.rawNotes?.match(/\[Outcome: ([^\]]+)\]/)?.[1];
    if (!outcome || !isConnectedOutcome(outcome)) continue;
    count += 1;
    if (note.date && (!lastAt || new Date(note.date) > new Date(lastAt))) lastAt = note.date;
  }
  return { count, lastAt };
}
