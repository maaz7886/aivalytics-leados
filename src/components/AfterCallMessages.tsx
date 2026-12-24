// src/components/AfterCallMessages.tsx
import React, { useState } from 'react';
import type { Lead } from '../types';
import { useApp } from '../context/AppContext';
import { Button } from './ui/Button';
import { getAfterCallMessages } from '../utils/offeringTemplates';

export const AfterCallMessages: React.FC<{ lead: Lead }> = ({ lead }) => {
  const { recordJourneyEvent } = useApp();
  const [copiedId, setCopiedId] = useState('');
  // These messages sell the AI PM programme, so Builder and workshop leads do not get them
  const isBuilderLead =
    /builder|workshop/i.test(lead.programName || '') || lead.programId === 'workshop-3day';

  // Timeline entry only: these do not count towards the missed-call WhatsApp limit.
  const record = (templateType: string) => recordJourneyEvent(lead.id, 'whatsapp_logged', { templateType });

  const copy = async (id: string, text: string) => {
    await navigator.clipboard.writeText(text);
    setCopiedId(id);
    record(id);
  };

  const open = (id: string, text: string) => {
    const phone = (lead.phone || '').replace(/\D/g, '');
    window.open(`https://wa.me/${phone}?text=${encodeURIComponent(text)}`, '_blank');
    record(id);
  };

  if (isBuilderLead) return null;

  return (
    <div className="border-t border-[#E6E6E3] pt-3 space-y-2">
      <div className="font-semibold text-[#1F1F1D]">After the call: send these in order</div>
      {getAfterCallMessages(lead.fullName).map((m, i) => (
        <div key={m.id} className="rounded-[6px] border border-[#E6E6E3] bg-[#FAFAF9] p-2 space-y-1.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="font-medium text-[#1F1F1D]">
              {i + 1}. {m.title}
            </span>
            <span className="flex gap-1.5">
              <Button type="button" variant="secondary" size="sm" onClick={() => copy(m.id, m.text)} className="h-7 text-[11px]">
                {copiedId === m.id ? 'Copied' : 'Copy'}
              </Button>
              <Button type="button" variant="primary" size="sm" onClick={() => open(m.id, m.text)} className="h-7 text-[11px]">
                Open WhatsApp
              </Button>
            </span>
          </div>
          {m.id === 'after_call_lms' && (
            <div className="text-[11px] text-[#8A4B00]">Type the LMS link after "Access the LMS:" before you send.</div>
          )}
          <details>
            <summary className="cursor-pointer text-[11px] text-[#3B4BDB]">Read message</summary>
            <pre className="mt-1 max-h-48 overflow-y-auto whitespace-pre-wrap font-sans text-[11px] text-[#1F1F1D]">{m.text}</pre>
          </details>
        </div>
      ))}
    </div>
  );
};
