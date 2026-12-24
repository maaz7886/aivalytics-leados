// Manual "was it sent?" ticks kept for each lead.
export const SENT_ITEMS = [
  { key: 'after_call', label: 'After-call messages sent' },
  { key: 'day3', label: 'Day 3 message sent' },
  { key: 'day5', label: 'Day 5 message sent' },
  { key: 'day7', label: 'Day 7 message sent' },
  { key: 'offer_card', label: 'Personalised card sent' }
] as const;

export type SentKey = (typeof SENT_ITEMS)[number]['key'];

export interface SentRow {
  lead_id?: string;
  details?: { key?: string; checked?: boolean } | null;
  performed_by_name?: string | null;
  created_at?: string | null;
}

export interface SentMark {
  checked: boolean;
  by: string;
  at: string;
}

export type SentMarks = Partial<Record<SentKey, SentMark>>;

/** Reads ticks from saved rows given newest first: the newest row for each item wins. */
export function latestSentMarks(rows: SentRow[]): SentMarks {
  const marks: SentMarks = {};
  for (const row of rows) {
    const key = row.details?.key as SentKey | undefined;
    if (key && !(key in marks)) {
      marks[key] = { checked: row.details?.checked === true, by: row.performed_by_name || '', at: row.created_at || '' };
    }
  }
  return marks;
}

export function sentMarksByLead(rows: SentRow[]): Record<string, SentMarks> {
  const grouped: Record<string, SentRow[]> = {};
  for (const row of rows) {
    if (row.lead_id) (grouped[row.lead_id] ||= []).push(row);
  }
  return Object.fromEntries(Object.entries(grouped).map(([id, list]) => [id, latestSentMarks(list)]));
}

export const sentLabels = (marks: SentMarks = {}): string[] =>
  SENT_ITEMS.filter((item) => marks[item.key]?.checked).map((item) => item.label);
