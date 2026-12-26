// What a salesperson has written about a lead, in the shape the lead panel shows it.

export interface PastCallNote {
  id: string;
  date?: string;
  salesperson?: string;
  outcome?: string;
  also?: string;
  nextAt?: string;
  text: string;
}

// Written by logCall when the call notes box was left empty
const NO_NOTES = 'Direct outreach call placed';

export function pastCallNotes(
  history?: { id?: string; date?: string; salesperson?: string; rawNotes?: string }[]
): PastCallNote[] {
  const time = (value?: string) => new Date(value || '').getTime() || 0;
  // Newest call first, also when an earlier call is written up later
  return [...(history || [])].sort((a, b) => time(b.date) - time(a.date)).map((note, i) => {
    const raw = (note.rawNotes || '').trim();
    const outcome = raw.match(/^\[Outcome: ([^\]]+)\]/)?.[1];
    const nextAt = raw.match(/\| Next: [^|]*\(([^()]*)\)\s*$/)?.[1];
    let text = raw
      .replace(/^\[Outcome: [^\]]+\]\s*/, '')
      .replace(/\s*\| Next: [^|]*$/, '')
      .trim();
    const also = text.match(/^\[Also: ([^\]]+)\]/)?.[1];
    text = text.replace(/^\[Also: [^\]]+\]\s*/, '');
    if (text === NO_NOTES) text = '';
    return { id: note.id || `note-${i}`, date: note.date, salesperson: note.salesperson, outcome, also, nextAt, text };
  });
}
