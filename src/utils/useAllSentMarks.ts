import { useEffect, useState } from 'react';
import { fetchAllSentMarkRows, SENT_MARK_EVENT } from '../lib/supabase';
import { sentMarksByLead, type SentMarks } from './sentMarks';

/** Every lead's ticks for the admin table. Null while loading or if they could not be read. */
export function useAllSentMarks(enabled: boolean): Record<string, SentMarks> | null {
  const [byLead, setByLead] = useState<Record<string, SentMarks> | null>(null);

  useEffect(() => {
    if (!enabled) return;
    let active = true;
    const load = () => {
      fetchAllSentMarkRows()
        .then((rows) => active && setByLead(sentMarksByLead(rows)))
        .catch(() => active && setByLead(null));
    };
    load();
    window.addEventListener(SENT_MARK_EVENT, load);
    window.addEventListener('focus', load);
    return () => {
      active = false;
      window.removeEventListener(SENT_MARK_EVENT, load);
      window.removeEventListener('focus', load);
    };
  }, [enabled]);

  return byLead;
}
