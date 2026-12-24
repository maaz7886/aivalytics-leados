// src/components/CallOutcomeCard.tsx
import React, { useEffect, useState } from 'react';
import type { Lead } from '../types';
import { useApp } from '../context/AppContext';
import { Button } from './ui/Button';
import { AfterCallMessages } from './AfterCallMessages';
import { getLimitState } from '../utils/leadJourney';
import { lastCallOutcome } from '../utils/followUp';

const OUTCOMES = [
  { label: 'Connected', value: 'Connected', activeCls: 'bg-[#DDF4E4] text-[#17673A] border-[#17673A]/40' },
  { label: 'Not Connected', value: 'No answer', activeCls: 'bg-[#FFFAEB] text-[#B54708] border-[#F59E0B]/50' },
  { label: 'Invalid Number', value: 'Invalid number', activeCls: 'bg-[#FEE4E2] text-[#B42318] border-[#B42318]/40' }
];

const toInput = (at?: string) => (at ? at.replace(' ', 'T').slice(0, 16) : '');

export const CallOutcomeCard: React.FC<{ lead: Lead }> = ({ lead }) => {
  const { logCall, updateLead, recordJourneyEvent, currentUser } = useApp();
  const [followUpAt, setFollowUpAt] = useState(toInput(lead.nextStepAt));
  const [message, setMessage] = useState('');
  const [confirmInvalid, setConfirmInvalid] = useState(false);

  useEffect(() => {
    setFollowUpAt(toInput(lead.nextStepAt));
  }, [lead.id, lead.nextStepAt]);

  useEffect(() => {
    setMessage('');
    setConfirmInvalid(false);
  }, [lead.id]);

  const selected = lastCallOutcome(lead.callNotesHistory);

  const saveOutcome = (outcome: string) => {
    setConfirmInvalid(false);
    if (outcome === 'No answer' && getLimitState(lead).callsAtLimit && currentUser?.role !== 'Admin') {
      setMessage('Missed-call limit reached. Send the last-try WhatsApp or move this lead to Nurture.');
      return;
    }

    if (outcome === 'Invalid number') {
      // Same exit that "Log a Call" records for an invalid number.
      logCall(
        lead.id,
        outcome,
        'Invalid phone number',
        undefined,
        undefined,
        {
          crmStage: 'Unqualified',
          exitReason: 'Invalid number',
          exitNote: 'Invalid phone number on call',
          exitedAt: new Date().toISOString(),
          nextStep: undefined,
          nextStepAt: undefined,
          nextStepType: undefined
        },
        { eventType: 'journey_exited', details: { exitType: 'Disqualified', reason: 'Invalid number' } }
      );
    } else if (outcome === 'No answer' && lead.crmStage === 'New Lead') {
      logCall(lead.id, outcome, '', undefined, undefined, { crmStage: 'Contacting' }, {
        eventType: 'journey_status_changed',
        details: { toStage: 'Contacting' }
      });
    } else {
      logCall(lead.id, outcome);
    }
    setMessage('Saved ✓');
  };

  const saveFollowUp = () => {
    if (!followUpAt) {
      setMessage('Pick a date and time first.');
      return;
    }
    const at = followUpAt.replace('T', ' ');
    const nextStep = lead.nextStep || 'Follow-up call';
    const nextStepType = lead.nextStepType || 'Call';
    updateLead(lead.id, { nextStep, nextStepType, nextStepAt: at, nextFollowUp: at });
    recordJourneyEvent(lead.id, 'journey_status_changed', {
      action: 'next_step_updated',
      nextStep,
      nextStepType,
      nextStepAt: at
    });
    setMessage('Saved ✓');
  };

  return (
    <div className="border border-[#E6E6E3] rounded-[8px] p-3.5 bg-white space-y-3 text-xs">
      <div className="flex items-center justify-between gap-2">
        <span className="text-[11px] font-semibold text-[#6B6B66] uppercase tracking-wider">
          Call Status & Follow-up
        </span>
        {message && (
          <span role="status" className="text-[11px] font-medium text-[#17673A] text-right">{message}</span>
        )}
      </div>

      <div className="grid grid-cols-3 gap-1.5">
        {OUTCOMES.map((opt) => (
          <button
            key={opt.value}
            type="button"
            aria-pressed={selected === opt.value}
            onClick={() => (opt.value === 'Invalid number' ? setConfirmInvalid(true) : saveOutcome(opt.value))}
            className={`h-8 px-2 rounded-[6px] border text-[11px] font-semibold transition-colors cursor-pointer ${
              selected === opt.value
                ? opt.activeCls
                : 'bg-[#FAFAF9] text-[#1F1F1D] border-[#E6E6E3] hover:bg-[#F3F4F6]'
            }`}
          >
            {opt.label}
          </button>
        ))}
      </div>

      {confirmInvalid && (
        <div className="flex flex-wrap items-center justify-between gap-2 p-2 rounded-[6px] border border-[#FECDCA] bg-[#FEF3F2] text-[#B42318]">
          <span>This marks the lead Unqualified and clears the follow-up.</span>
          <span className="flex gap-3 font-semibold">
            <button type="button" onClick={() => saveOutcome('Invalid number')} className="cursor-pointer underline">
              Mark invalid
            </button>
            <button type="button" onClick={() => setConfirmInvalid(false)} className="cursor-pointer text-[#6B6B66]">
              Cancel
            </button>
          </span>
        </div>
      )}

      <div className="flex flex-wrap items-center gap-2">
        <label htmlFor="follow-up-at" className="text-[11px] text-[#6B6B66] shrink-0">
          Follow-up Date & Time:
        </label>
        <input
          id="follow-up-at"
          type="datetime-local"
          value={followUpAt}
          onChange={(e) => setFollowUpAt(e.target.value)}
          className="flex-1 min-w-[170px] h-8 px-2 bg-[#FAFAF9] border border-[#E6E6E3] rounded-[6px] text-xs text-[#1F1F1D] focus:bg-white focus:border-[#3B4BDB] outline-none"
        />
        <Button type="button" variant="secondary" size="sm" onClick={saveFollowUp} className="h-8 text-xs">
          Save Follow-up
        </Button>
      </div>

      {selected === 'Connected' && <AfterCallMessages lead={lead} />}
    </div>
  );
};
