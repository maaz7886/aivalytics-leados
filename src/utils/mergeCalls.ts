// src/utils/mergeCalls.ts
// A logged call is held twice: as the activity this browser saved (id "call-…") and as the
// note on the lead in the database (id "note-…"). Both carry the same lead and timestamp.
// Keep one row per call, preferring the saved activity because it holds more detail.

interface CallRow {
  id: string;
  leadId: string;
  timestamp: string;
}

export function mergeCallActivities<T extends CallRow>(saved: T[], fromDb: T[]): T[] {
  const savedIds = new Set(saved.map((c) => c.id));
  const all = [...fromDb.filter((c) => !savedIds.has(c.id)), ...saved];
  const key = (c: T) => `${c.leadId}|${c.timestamp}`;
  const isFromNote = (c: T) => c.id.startsWith('note-');

  // How many saved activities each lead and time has, so that each one hides only one note
  const unmatched = new Map<string, number>();
  all.filter((c) => !isFromNote(c)).forEach((c) => unmatched.set(key(c), (unmatched.get(key(c)) || 0) + 1));

  return all.filter((c) => {
    if (!isFromNote(c)) return true;
    const left = unmatched.get(key(c)) || 0;
    if (left === 0) return true;
    unmatched.set(key(c), left - 1);
    return false;
  });
}
