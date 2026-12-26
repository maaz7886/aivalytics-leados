// src/components/LeadRemarks.tsx
import React, { useEffect, useRef, useState } from 'react';
import type { Lead } from '../types';
import { useApp } from '../context/AppContext';
import { Button } from './ui/Button';
import { pastCallNotes } from '../utils/remarks';

const PRESETS = [
  'Customer is very much interested.',
  'Requested to call back tomorrow.',
  'Asked for more details on WhatsApp.',
  'Call was not answered.',
  'Interested, but needs some time to decide.'
];

function formatWhen(value?: string): string {
  if (!value) return '';
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return value;
  return d.toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });
}

/** Give this a key of the lead id, so a half-typed remark never moves to another lead. */
export const LeadRemarks: React.FC<{ lead: Lead }> = ({ lead }) => {
  const { saveLeadRemarks } = useApp();
  const saved = lead.comments || '';
  const [draft, setDraft] = useState(saved);
  const [status, setStatus] = useState<'idle' | 'saving' | 'saved' | 'error'>('idle');
  const lastSaved = useRef(saved);

  // Pick up changes made elsewhere, without wiping what is being typed
  useEffect(() => {
    const previous = lastSaved.current;
    lastSaved.current = saved;
    setDraft((current) => (current === previous ? saved : current));
  }, [saved]);

  const unsaved = draft.trim() !== saved.trim();

  const save = async () => {
    if (!unsaved && status !== 'error') return;
    setStatus('saving');
    setStatus((await saveLeadRemarks(lead.id, draft.trim())) ? 'saved' : 'error');
  };

  const notes = pastCallNotes(lead.callNotesHistory);

  return (
    <div className="border border-[#E6E6E3] rounded-[8px] p-3.5 bg-white space-y-2 text-xs text-[#1F1F1D]">
      <div className="flex items-center justify-between">
        <label className="text-[11px] font-semibold text-[#6B6B66] uppercase tracking-wider">
          Remarks / Comments
        </label>
        <span role="status" className="text-[11px] font-medium">
          {status === 'saving' ? (
            <span className="text-[#6B6B66]">Saving…</span>
          ) : status === 'error' ? (
            <span className="text-[#B42318]">Not saved. Press Save again.</span>
          ) : unsaved ? (
            <span className="text-[#8A4B00]">Not saved yet</span>
          ) : status === 'saved' ? (
            <span className="text-[#17673A]">Saved ✓</span>
          ) : null}
        </span>
      </div>
      <textarea
        rows={Math.min(8, Math.max(2, draft.split('\n').length))}
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={save}
        placeholder="Add conversation notes or remarks about this customer..."
        className="w-full p-2 bg-[#FAFAF9] border border-[#E6E6E3] rounded-[6px] text-xs placeholder-[#9CA3AF] resize-y outline-none focus:bg-white focus:border-[#3B4BDB]"
      />
      <div className="flex flex-wrap gap-1.5">
        {PRESETS.map((preset) => (
          <button
            key={preset}
            type="button"
            onClick={() => setDraft((prev) => (prev.trim() ? `${prev.trim()}\n${preset}` : preset))}
            className="px-2 py-0.5 rounded-[4px] bg-[#F7F7F5] hover:bg-[#EEF0FD] hover:text-[#3B4BDB] border border-[#E6E6E3] text-[11px] text-[#6B6B66] transition-colors cursor-pointer"
          >
            + {preset}
          </button>
        ))}
      </div>
      <div className="flex justify-end">
        <Button type="button" variant="secondary" size="sm" onClick={save} className="h-7 text-xs">
          Save Remarks
        </Button>
      </div>

      {notes.length > 0 && (
        <div className="border-t border-[#E6E6E3] pt-2 space-y-1.5">
          <div className="text-[11px] font-semibold text-[#6B6B66] uppercase tracking-wider">
            Call notes ({notes.length})
          </div>
          <ul className="space-y-1.5 max-h-56 overflow-y-auto">
            {notes.map((note) => (
              <li key={note.id} className="rounded-[6px] bg-[#F7F7F5] border border-[#E6E6E3] p-2">
                <div className="text-[10px] text-[#6B6B66] tabular-nums">
                  {[formatWhen(note.date), note.salesperson, note.outcome, note.also].filter(Boolean).join(' · ')}
                </div>
                {note.text && <p className="whitespace-pre-wrap break-words mt-0.5">{note.text}</p>}
                {note.nextAt && (
                  <div className="text-[11px] font-medium text-[#3B4BDB] mt-0.5">
                    Next follow-up: {formatWhen(note.nextAt.replace(' ', 'T'))}
                  </div>
                )}
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
};
