// src/components/CallLogForm.tsx
import React, { useState } from 'react';
import type { Lead, Stage } from '../types';
import { useApp } from '../context/AppContext';
import { Button } from './ui/Button';
import { getJourneyStatus, getLimitState, isJourneyExited, type JourneyNextStepType } from '../utils/leadJourney';
import { byFollowUpTime, dayKey, followUpAt as followUpOf, timeLabel } from '../utils/followUps';
import { getAiPmFallbackToBuilderWhatsApp } from '../utils/offeringTemplates';
import {
  CALL_OUTCOMES,
  isConnectedOutcome,
  isExitOutcome,
  isMissedOutcome,
  planCallOutcome,
  type CallOutcomeValue
} from '../utils/callOutcome';

const BANT_FIELDS = [
  { key: 'bantNeed', placeholder: 'Need: gap and hardest part of their day' },
  { key: 'bantBudget', placeholder: 'Budget: comfortable with ₹68,999?' },
  { key: 'bantAuthority', placeholder: 'Authority: who decides?' },
  { key: 'bantTimeline', placeholder: 'Timeline: next batch?' }
] as const;

const PRESETS = [
  { label: 'In 2 hrs', hours: 2 },
  { label: 'Tomorrow 11 AM', days: 1, at: 11 },
  { label: 'Tomorrow 5 PM', days: 1, at: 17 },
  { label: 'In 2 days', days: 2, at: 11 }
];

const QUICK_NOTES = [
  'Call back in the evening.',
  'Asked for the brochure.',
  'Will discuss with family.',
  'Asked about EMI.',
  'Wants the weekend batch.'
];

function presetTime(preset: { hours?: number; days?: number; at?: number }): string {
  const d = new Date();
  if (preset.hours) d.setHours(d.getHours() + preset.hours);
  if (preset.days) d.setDate(d.getDate() + preset.days);
  if (preset.at !== undefined) d.setHours(preset.at, 0, 0, 0);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

interface CallLogFormProps {
  lead: Lead;
  outcome: CallOutcomeValue | '';
  /** Further outcomes of the same call */
  also?: CallOutcomeValue[];
  onClose: () => void;
  onSaved: (outcome: CallOutcomeValue) => void;
}

export const CallLogForm: React.FC<CallLogFormProps> = ({ lead, outcome, also = [], onClose, onSaved }) => {
  const { logCall, logJourneyWhatsapp, currentUser, allLeads } = useApp();
  const [notes, setNotes] = useState('');
  const [followUpAt, setFollowUpAt] = useState('');
  // Empty means "just now"
  const [calledAt, setCalledAt] = useState('');
  const [stepType, setStepType] = useState<JourneyNextStepType>('Call');
  const [pitched, setPitched] = useState(false);
  const [error, setError] = useState('');
  const [bant, setBant] = useState({
    bantNeed: lead.bantNeed || '',
    bantBudget: lead.bantBudget || '',
    bantAuthority: lead.bantAuthority || '',
    bantTimeline: lead.bantTimeline || ''
  });

  // What is already booked on the chosen day, so two calls are not promised for the same time
  const booked = followUpAt
    ? (allLeads || [])
        .filter((l) => l.id !== lead.id && l.assignedSalesperson === lead.assignedSalesperson && !isJourneyExited(l))
        .filter((l) => dayKey(followUpOf(l)) === followUpAt.slice(0, 10))
        .sort(byFollowUpTime)
    : [];

  const status = getJourneyStatus(lead).status;
  const limits = getLimitState(lead);
  const isAdmin = currentUser?.role === 'Admin';
  const exits = isExitOutcome(outcome);
  const connected = isConnectedOutcome(outcome) && !exits;

  const save = (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    if (!outcome) return setError('Choose a call outcome first.');
    if (isMissedOutcome(outcome) && limits.callsAtLimit && !isAdmin) {
      return setError('Missed-call limit reached. Send the last-try WhatsApp or move this lead to Nurture.');
    }

    const plan = planCallOutcome(outcome, status, lead.crmStage, lead.journeyFollowupCount ?? 0, pitched);
    if (connected && plan.followUpNumber && limits.followupsAtLimit && !isAdmin) {
      return setError('Max 3 follow-ups reached. Send the close-the-file message or move this lead to Nurture.');
    }
    if (calledAt && new Date(calledAt).getTime() > Date.now()) return setError('The call date cannot be in the future.');
    const now = (calledAt ? new Date(calledAt) : new Date()).toISOString();
    // A follow-up is something agreed with the person, so only a connected call books one
    const due = connected ? followUpAt.replace('T', ' ') : '';
    const nextStep = stepType === 'Call' ? 'Follow-up call' : stepType;
    const updates: Partial<Lead> = { crmStage: plan.stage as Stage };

    if (exits) {
      const reason =
        outcome === 'Invalid number' ? 'Invalid number' : outcome === 'Not Interested' ? 'Not interested' : 'Not a fit';
      Object.assign(updates, { exitReason: reason, exitNote: notes, exitedAt: now });
      if (outcome === 'Unqualified') updates.bantResult = 'Not fit';
    } else if (due) {
      Object.assign(updates, { nextStep, nextStepType: stepType, nextStepAt: due });
    } else if (connected && followUpOf(lead) && dayKey(followUpOf(lead)) <= dayKey(new Date())) {
      // They were reached and no new date was agreed, so the one that was due is done
      Object.assign(updates, {
        nextStep: undefined,
        nextStepType: undefined,
        nextStepAt: undefined,
        nextTask: undefined,
        nextFollowUp: undefined
      });
    }
    if (connected) {
      Object.assign(updates, bant, { connectedAt: lead.connectedAt || now });
      if (outcome === 'Qualified') updates.bantResult = 'Fit';
      if (pitched) updates.pitchedAt = lead.pitchedAt || now;
      if (plan.followUpNumber) updates.journeyFollowupCount = plan.followUpNumber;
    }

    const alsoLabels = CALL_OUTCOMES.filter((o) => also.includes(o.value)).map((o) => o.label);
    logCall(
      lead.id,
      outcome,
      alsoLabels.length ? `[Also: ${alsoLabels.join(', ')}] ${notes}`.trim() : notes,
      due && !exits ? { action: stepType, dueDateTime: due, notes: nextStep } : undefined,
      undefined,
      updates,
      {
        eventType: exits ? 'journey_exited' : outcome === 'Qualified' ? 'bant_captured' : 'journey_status_changed',
        details: { outcome, toStage: plan.stage, ...(exits ? { reason: updates.exitReason } : due ? { nextStepAt: due } : {}) }
      },
      now
    );
    onSaved(outcome);
  };

  return (
    <form onSubmit={save} className="p-3 bg-[#F7F7F5] border border-[#E6E6E3] rounded-[6px] space-y-2.5">
      {error && (
        <div role="alert" className="p-2 bg-[#FEE4E2] border border-[#FECDCA] rounded text-[#B42318] text-[11px]">
          {error}
        </div>
      )}

      {exits && (
        <div className="p-2 rounded-[6px] border border-[#FECDCA] bg-[#FEF3F2] text-[11px] text-[#B42318]">
          Saving takes this lead out of the calling list and clears the follow-up.
        </div>
      )}

      {outcome === 'Unqualified' && lead.phone && (
        <a
          href={`https://wa.me/${lead.phone.replace(/\D/g, '')}?text=${encodeURIComponent(
            getAiPmFallbackToBuilderWhatsApp(lead.fullName)
          )}`}
          target="_blank"
          rel="noreferrer"
          onClick={() => logJourneyWhatsapp(lead.id, 'builder_handover')}
          className="inline-block text-[11px] text-[#0A6F3D] font-semibold hover:underline"
        >
          Wants AI but not PM? Send the AI Builder WhatsApp →
        </a>
      )}

      <label className="block space-y-1">
        <span className="text-[11px] font-semibold text-[#1F1F1D]">Call date and time (leave empty for now)</span>
        <input
          type="datetime-local"
          value={calledAt}
          onChange={(e) => setCalledAt(e.target.value)}
          className="w-full h-8 px-2 bg-white border border-[#E6E6E3] rounded text-[11px]"
        />
      </label>

      <label className="block space-y-1">
        <span className="text-[11px] font-semibold text-[#1F1F1D]">Call notes</span>
        <textarea
          rows={3}
          value={notes}
          onChange={(e) => setNotes(e.target.value)}
          placeholder="What did they say?"
          className="w-full px-2.5 py-1.5 bg-white border border-[#E6E6E3] rounded text-xs outline-none"
        />
      </label>

      <div className="flex flex-wrap gap-1">
        {QUICK_NOTES.map((text) => (
          <button
            key={text}
            type="button"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => setNotes((prev) => (prev.trim() ? `${prev.trim()} ${text}` : text))}
            className="px-2 py-0.5 rounded bg-white border border-[#E6E6E3] text-[10px] text-[#6B6B66] hover:border-[#3B4BDB] hover:text-[#3B4BDB] cursor-pointer"
          >
            + {text}
          </button>
        ))}
      </div>

      {connected && (
        <>
          {status !== 'Pitched' && status !== 'Follow-up' && (
            <label className="flex items-center gap-2 text-[11px] text-[#1F1F1D] cursor-pointer">
              <input type="checkbox" checked={pitched} onChange={(e) => setPitched(e.target.checked)} />
              I told them the offer and the price
            </label>
          )}
          <details>
            <summary className="cursor-pointer text-[11px] text-[#3B4BDB] font-medium">Fit check answers (BANT)</summary>
            <div className="grid grid-cols-1 gap-1.5 mt-1.5">
              {BANT_FIELDS.map((f) => (
                <input
                  key={f.key}
                  type="text"
                  aria-label={f.placeholder}
                  placeholder={
                    /builder|workshop/i.test(lead.programName || '') ? f.placeholder.replace('68,999', '6,999') : f.placeholder
                  }
                  value={bant[f.key]}
                  onChange={(e) => setBant((prev) => ({ ...prev, [f.key]: e.target.value }))}
                  className="h-7 px-2 bg-white border border-[#E6E6E3] rounded text-[11px]"
                />
              ))}
            </div>
          </details>
        </>
      )}

      {connected && (
        <div className="space-y-1.5">
          <div className="text-[11px] font-semibold text-[#1F1F1D]">Next follow-up date and time (optional)</div>
          <div className="flex flex-wrap gap-1">
            {PRESETS.map((p) => (
              <button
                key={p.label}
                type="button"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => setFollowUpAt(presetTime(p))}
                className="px-2 py-1 rounded bg-white border border-[#E6E6E3] text-[10px] font-medium text-[#1F1F1D] hover:border-[#3B4BDB] cursor-pointer"
              >
                {p.label}
              </button>
            ))}
          </div>
          {booked.length > 0 && (
            <div className="text-[10px] text-[#8A4B00]">
              Already booked that day: {booked.map((l) => `${timeLabel(followUpOf(l))} ${l.fullName}`).join(', ')}
            </div>
          )}
          <div className="grid grid-cols-2 gap-1.5">
            <input
              type="datetime-local"
              aria-label="Next follow-up date and time"
              value={followUpAt}
              onChange={(e) => setFollowUpAt(e.target.value)}
              className="h-8 px-2 bg-white border border-[#E6E6E3] rounded text-[11px]"
            />
            <select
              aria-label="Next step"
              value={stepType}
              onChange={(e) => setStepType(e.target.value as JourneyNextStepType)}
              className="h-8 px-2 bg-white border border-[#E6E6E3] rounded text-[11px]"
            >
              <option value="Call">Call</option>
              <option value="WhatsApp">WhatsApp</option>
              <option value="Demo callback">Demo + 24h callback</option>
              <option value="Live session">Live session</option>
              <option value="Call with Maaz">Call with Maaz</option>
              <option value="Payment">Payment</option>
            </select>
          </div>
        </div>
      )}

      <div className="flex justify-end gap-2">
        <Button type="button" variant="ghost" size="sm" onClick={onClose}>
          Cancel
        </Button>
        <Button type="submit" variant="primary" size="sm">
          Save Call
        </Button>
      </div>
    </form>
  );
};
