// src/pages/Nurture.tsx
import { useState } from 'react';
import { useApp } from '../context/AppContext';
import type { Lead } from '../types';
import { getJourneyStatus, getDaysInFunnel } from '../utils/leadJourney';
import { Button } from '../components/ui/Button';
import { StageChip } from '../components/ui/StageChip';
import { EmptyState } from '../components/EmptyState';
import { SidePanel } from '../components/ui/SidePanel';
import { LeadPanel } from '../components/LeadPanel';
import { formatPhoneNumber } from '../utils/tableFormatters';
import { Archive, RotateCcw, Search, Calendar, Phone } from 'lucide-react';

function getOneHourLaterFormatted(): string {
  return new Date(Date.now() + 3600000).toISOString().slice(0, 16).replace('T', ' ');
}

export default function Nurture() {
  const { allLeads, leads, currentUser, recordJourneyEvent } = useApp();
  const isAdmin = currentUser?.role === 'Admin';
  const pool = isAdmin ? (allLeads || leads) : leads;

  const [search, setSearch] = useState('');
  const [selectedLeadId, setSelectedLeadId] = useState<string | null>(null);

  const nurtureLeads = pool.filter((l) => getJourneyStatus(l).status === 'Nurture');

  const filtered = nurtureLeads.filter((l) => {
    if (!search.trim()) return true;
    const q = search.toLowerCase();
    return (
      l.fullName.toLowerCase().includes(q) ||
      (l.phone || '').includes(q) ||
      (l.exitReason || '').toLowerCase().includes(q)
    );
  });

  const handleReopen = (lead: Lead) => {
    if (!isAdmin) return;
    const nextAt = getOneHourLaterFormatted();
    recordJourneyEvent(
      lead.id,
      'journey_status_changed',
      { action: 'Reopened from Nurture by Admin' },
      {
        crmStage: 'Contacting',
        exitedAt: undefined,
        exitReason: undefined,
        exitNote: undefined,
        nextStep: 'Reopened from Nurture — follow-up call',
        nextStepType: 'Call',
        nextStepAt: nextAt,
        nextFollowUp: nextAt
      }
    );
  };

  return (
    <div className="p-6 max-w-7xl mx-auto space-y-6 pb-12 bg-white text-[#1F1F1D]">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h1 className="text-[20px] font-semibold text-[#1F1F1D] tracking-tight flex items-center gap-2">
            <Archive className="w-5 h-5 text-[#3B4BDB]" />
            <span>Nurture Pool ({nurtureLeads.length})</span>
          </h1>
          <p className="text-[13px] text-[#6B6B66] mt-0.5">
            Leads moved off active calling queues with a logged reason and scheduled 30–60 day revisit date.
          </p>
        </div>

        <div className="relative w-full sm:w-64">
          <Search className="w-3.5 h-3.5 text-[#6B6B66] absolute left-2.5 top-2.5 pointer-events-none" />
          <input
            type="text"
            placeholder="Search nurture leads..."
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            className="w-full h-8 pl-8 pr-2.5 bg-[#FAFAF9] border border-[#E6E6E3] rounded-[6px] text-xs outline-none focus:bg-white focus:border-[#3B4BDB]"
          />
        </div>
      </div>

      {filtered.length === 0 ? (
        <EmptyState
          icon={Archive}
          title="No leads in Nurture"
          description="Leads moved to Nurture (no contact after 6 calls, not now, or close-the-file) appear here."
        />
      ) : (
        <div className="border border-[#E6E6E3] rounded-[8px] overflow-x-auto bg-white">
          <table className="w-full text-left text-[13px] border-collapse">
            <thead>
              <tr className="border-b border-[#E6E6E3] bg-[#FAFAF9] text-[#6B6B66] text-[11px] uppercase tracking-wider">
                <th className="py-2.5 px-3 font-semibold">Candidate</th>
                <th className="py-2.5 px-3 font-semibold">Phone</th>
                <th className="py-2.5 px-3 font-semibold">Nurture Reason</th>
                <th className="py-2.5 px-3 font-semibold">Exited</th>
                <th className="py-2.5 px-3 font-semibold">Revisit Date</th>
                <th className="py-2.5 px-3 font-semibold">Owner</th>
                <th className="py-2.5 px-3 font-semibold text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#E6E6E3]">
              {filtered.map((lead) => (
                <tr key={lead.id} className="hover:bg-[#FAFAF9]">
                  <td className="py-2.5 px-3">
                    <button
                      type="button"
                      onClick={() => setSelectedLeadId(lead.id)}
                      className="font-semibold text-[#1F1F1D] hover:text-[#3B4BDB] text-left cursor-pointer"
                    >
                      {lead.fullName}
                    </button>
                    <div className="text-[11px] text-[#6B6B66]">{lead.programName} · Day {getDaysInFunnel(lead)}</div>
                  </td>
                  <td className="py-2.5 px-3 font-mono text-xs text-[#6B6B66]">
                    <span className="inline-flex items-center gap-1">
                      <Phone className="w-3 h-3" />
                      {formatPhoneNumber(lead.phone)}
                    </span>
                  </td>
                  <td className="py-2.5 px-3">
                    <StageChip stage="Nurture" />
                    <div className="text-[11px] text-[#6B6B66] mt-0.5">
                      {lead.exitReason || lead.objection || 'Not now / revisit later'}
                    </div>
                  </td>
                  <td className="py-2.5 px-3 text-xs text-[#6B6B66] tabular-nums">
                    {lead.exitedAt ? lead.exitedAt.slice(0, 10) : '—'}
                  </td>
                  <td className="py-2.5 px-3 text-xs font-medium text-[#1F1F1D] tabular-nums">
                    <span className="inline-flex items-center gap-1">
                      <Calendar className="w-3 h-3 text-[#3B4BDB]" />
                      {lead.nurtureRevisitAt || '—'}
                    </span>
                  </td>
                  <td className="py-2.5 px-3 text-xs text-[#6B6B66]">
                    {lead.assignedSalesperson || 'Unassigned'}
                  </td>
                  <td className="py-2.5 px-3 text-right">
                    <div className="inline-flex items-center gap-1.5">
                      <Button
                        variant="ghost"
                        size="sm"
                        onClick={() => setSelectedLeadId(lead.id)}
                        className="h-7 text-xs text-[#3B4BDB]"
                      >
                        Details
                      </Button>
                      {isAdmin && (
                        <Button
                          variant="secondary"
                          size="sm"
                          onClick={() => handleReopen(lead)}
                          className="h-7 text-xs"
                        >
                          <RotateCcw className="w-3 h-3 mr-1" />
                          Reopen
                        </Button>
                      )}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <SidePanel isOpen={Boolean(selectedLeadId)} onClose={() => setSelectedLeadId(null)}>
        <LeadPanel leadId={selectedLeadId} onClose={() => setSelectedLeadId(null)} />
      </SidePanel>
    </div>
  );
}
