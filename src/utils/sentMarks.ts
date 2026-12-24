// Manual "was it sent?" ticks kept for each lead.
export const SENT_ITEMS = [
  { key: 'after_call', label: 'After-call messages sent' },
  { key: 'day3', label: 'Day 3 message sent' },
  { key: 'day5', label: 'Day 5 message sent' },
  { key: 'day7', label: 'Day 7 message sent' },
  { key: 'offer_card', label: 'Personalised card sent' }
] as const;

export type SentKey = (typeof SENT_ITEMS)[number]['key'];

/** Reads ticks from saved rows given newest first: the newest row for each item wins. */
export function latestSentMarks(
  rows: Array<{ details?: { key?: string; checked?: boolean } | null }>
): Partial<Record<SentKey, boolean>> {
  const marks: Partial<Record<SentKey, boolean>> = {};
  for (const row of rows) {
    const key = row.details?.key as SentKey | undefined;
    if (key && !(key in marks)) marks[key] = row.details?.checked === true;
  }
  return marks;
}
