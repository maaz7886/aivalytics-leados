// src/components/FollowUpsDue.tsx
import React, { useState } from 'react';
import { Link } from 'react-router-dom';
import type { Lead } from '../types';
import { useFollowUpLeads } from '../utils/useFollowUpLeads';
import { dueFollowUps, followUpAt, timeLabel } from '../utils/followUps';
import { SidePanel } from './ui/SidePanel';
import { LeadPanel } from './LeadPanel';

/** Everyone to call today, plus anyone missed. */
export const FollowUpsDue: React.FC<{ leads?: Lead[]; showCalendarLink?: boolean }> = ({ leads, showCalendarLink = true }) => {
  const mine = useFollowUpLeads();
  const { missed, today } = dueFollowUps(leads || mine);
  const [openId, setOpenId] = useState<string | null>(null);

  const row = (lead: Lead, late: boolean) => (
    <li key={lead.id}>
      <button
        type="button"
        onClick={() => setOpenId(lead.id)}
        className="w-full flex items-center justify-between gap-3 px-3 py-1.5 text-left text-[13px] hover:bg-[#F7F7F5] cursor-pointer"
      >
        <span className="font-medium truncate">{lead.fullName}</span>
        <span className={`shrink-0 text-[12px] tabular-nums ${late ? 'text-[#B42318]' : 'text-[#6B6B66]'}`}>
          {late
            ? `Missed · ${new Date(followUpAt(lead).slice(0, 10) + 'T12:00').toLocaleDateString('en-IN', { day: 'numeric', month: 'short' })}`
            : timeLabel(followUpAt(lead))}
        </span>
      </button>
    </li>
  );

  return (
    <section className="bg-white border border-[#E6E6E3] rounded-lg text-[#1F1F1D]">
      <div className="flex items-center justify-between px-3 py-2 border-b border-[#E6E6E3]">
        <h2 className="text-[13px] font-semibold">
          Follow-ups: {today.length} today
          {missed.length > 0 && <span className="text-[#B42318]"> · {missed.length} missed</span>}
        </h2>
        {showCalendarLink && (
          <Link to="/calendar" className="text-[12px] font-medium text-[#3B4BDB] hover:underline">
            Open calendar
          </Link>
        )}
      </div>
      {today.length + missed.length === 0 ? (
        <p className="px-3 py-2 text-[12px] text-[#6B6B66]">Nobody is waiting for a call today.</p>
      ) : (
        <ul className="max-h-56 overflow-y-auto divide-y divide-[#E6E6E3]">
          {today.map((l) => row(l, false))}
          {missed.map((l) => row(l, true))}
        </ul>
      )}
      <SidePanel isOpen={Boolean(openId)} onClose={() => setOpenId(null)}>
        <LeadPanel leadId={openId} onClose={() => setOpenId(null)} />
      </SidePanel>
    </section>
  );
};
