// src/pages/FollowUpCalendar.tsx
import { useState } from 'react';
import { useApp } from '../context/AppContext';
import { useFollowUpLeads } from '../utils/useFollowUpLeads';
import { CalendarView } from '../components/ui/CalendarView';
import { FollowUpsDue } from '../components/FollowUpsDue';
import { SidePanel } from '../components/ui/SidePanel';
import { LeadPanel } from '../components/LeadPanel';

export default function FollowUpCalendar() {
  const { currentUser } = useApp();
  const all = useFollowUpLeads();
  const [owner, setOwner] = useState('');
  const [openId, setOpenId] = useState<string | null>(null);

  const owners = [...new Set(all.map((l) => l.assignedSalesperson).filter(Boolean))] as string[];
  const leads = owner ? all.filter((l) => l.assignedSalesperson === owner) : all;

  return (
    <div className="space-y-4 pb-12">
      <div className="flex items-center justify-between gap-3">
        <h1 className="text-[20px] font-semibold text-[#1F1F1D]">Follow-up calendar</h1>
        {currentUser?.role === 'Admin' && (
          <select
            aria-label="Whose follow-ups"
            value={owner}
            onChange={(e) => setOwner(e.target.value)}
            className="h-8 px-2 text-xs bg-white border border-[#E6E6E3] rounded-[6px]"
          >
            <option value="">Everyone</option>
            {owners.map((name) => (
              <option key={name} value={name}>{name}</option>
            ))}
          </select>
        )}
      </div>
      <FollowUpsDue leads={leads} showCalendarLink={false} />
      <div className="h-[640px] border border-[#E6E6E3] rounded-lg overflow-hidden">
        <CalendarView leads={leads} onOpenLead={(lead) => setOpenId(lead.id)} />
      </div>
      <SidePanel isOpen={Boolean(openId)} onClose={() => setOpenId(null)}>
        <LeadPanel leadId={openId} onClose={() => setOpenId(null)} />
      </SidePanel>
    </div>
  );
}
