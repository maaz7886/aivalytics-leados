// src/utils/followUp.ts
// The app works with follow-up times as local "YYYY-MM-DD HH:mm" strings, while
// leads.next_step_at is a timestamptz. A value sent without a timezone is read by
// the database as UTC, so convert on the way in and out.

export function toDbTimestamp(value?: string): string | null {
  if (!value) return null;
  const date = new Date(value.replace(' ', 'T'));
  return Number.isNaN(date.getTime()) ? value : date.toISOString();
}

export function fromDbTimestamp(value?: string | null): string | undefined {
  if (!value) return undefined;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

// The newest "[Outcome: X]" tag that logCall wrote into the lead's call notes.
export function lastCallOutcome(history?: { rawNotes?: string }[]): string | null {
  for (const note of history || []) {
    const match = note.rawNotes?.match(/\[Outcome: ([^\]]+)\]/);
    if (match) return match[1];
  }
  return null;
}
