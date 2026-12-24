import React, { useEffect, useState } from 'react';
import { useApp } from '../context/AppContext';
import { fetchSentMarkRows, saveSentMark } from '../lib/supabase';
import { latestSentMarks, SENT_ITEMS, type SentKey } from '../utils/sentMarks';

/** Render with key={leadId} so ticks never carry over from one lead to the next. */
export const SentChecklist: React.FC<{ leadId: string }> = ({ leadId }) => {
  const { currentUser } = useApp();
  const [marks, setMarks] = useState<Partial<Record<SentKey, boolean>> | null>(null);
  const [saving, setSaving] = useState<SentKey | null>(null);
  const [error, setError] = useState('');

  useEffect(() => {
    let active = true;
    fetchSentMarkRows(leadId)
      .then((rows) => active && setMarks(latestSentMarks(rows)))
      .catch(() => active && setError('Could not load the ticks. Close the lead and open it again.'));
    return () => {
      active = false;
    };
  }, [leadId]);

  const toggle = async (key: SentKey, label: string, checked: boolean) => {
    setError('');
    setSaving(key);
    setMarks((prev) => ({ ...prev, [key]: checked }));
    try {
      await saveSentMark(leadId, key, label, checked, currentUser?.name || 'System');
    } catch {
      setMarks((prev) => ({ ...prev, [key]: !checked }));
      setError('That tick was not saved. Please try again.');
    }
    setSaving(null);
  };

  return (
    <fieldset className="border border-[#E6E6E3] rounded-[8px] p-3 text-xs space-y-1.5">
      <legend className="px-1 font-semibold text-[#1F1F1D]">Sent to this lead</legend>
      {SENT_ITEMS.map(({ key, label }) => (
        <label key={key} className="flex items-center gap-2 text-[#1F1F1D] cursor-pointer">
          <input
            type="checkbox"
            className="w-4 h-4 accent-[#1F6B47]"
            checked={marks?.[key] === true}
            disabled={marks === null || saving !== null}
            onChange={(e) => toggle(key, label, e.target.checked)}
          />
          <span>{label}</span>
        </label>
      ))}
      {error && <p role="alert" className="text-[11px] text-[#B42318]">{error}</p>}
    </fieldset>
  );
};
