// src/components/LeadJourneySection.tsx
import React, { useState, useEffect } from 'react';
import type { Lead, Stage } from '../types';
import { useApp } from '../context/AppContext';
import { StageChip } from './ui/StageChip';
import { Button } from './ui/Button';
import { ExitReasonModal, type ExitMode } from './LostReasonModal';
import {
  JOURNEY_STAGES,
  getJourneyStatus,
  getJourneyStageNumber,
  getDaysInFunnel,
  isStuck,
  isJourneyExited,
  getSpeedToLead,
  getLimitState,
  getRealNextStep,
  getSuggestedAction,
  journeyStatusToCanonicalStage,
  type JourneyNextStepType
} from '../utils/leadJourney';
import {
  getMissedCallWhatsApp,
  getLastTryBeforeNurtureWhatsApp,
  getCloseTheFileWhatsApp,
  getAiPmFallbackToBuilderWhatsApp
} from '../utils/offeringTemplates';
import {
  AlertTriangle,
  CheckCircle2,
  PhoneCall,
  MessageSquare,
  Copy,
  Check,
  Tag,
  ShieldAlert,
  RotateCcw,
  HelpCircle,
  CalendarClock,
  Pencil,
  ChevronDown,
  ChevronUp
} from 'lucide-react';

interface LeadJourneySectionProps {
  lead: Lead;
}

function toLocalDateTimeInput(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function getPresetDateTime(preset: '2h' | '4h' | 'tomorrow11' | 'tomorrow17' | '2days'): string {
  const d = new Date();
  if (preset === '2h') {
    d.setHours(d.getHours() + 2);
  } else if (preset === '4h') {
    d.setHours(d.getHours() + 4);
  } else if (preset === 'tomorrow11') {
    d.setDate(d.getDate() + 1);
    d.setHours(11, 0, 0, 0);
  } else if (preset === 'tomorrow17') {
    d.setDate(d.getDate() + 1);
    d.setHours(17, 0, 0, 0);
  } else if (preset === '2days') {
    d.setDate(d.getDate() + 2);
    d.setHours(11, 0, 0, 0);
  }
  return toLocalDateTimeInput(d);
}

const QUICK_TIME_PRESETS: Array<{ id: '2h' | 'tomorrow11' | 'tomorrow17' | '2days'; label: string }> = [
  { id: '2h', label: 'In 2 hrs' },
  { id: 'tomorrow11', label: 'Tomorrow 11 AM' },
  { id: 'tomorrow17', label: 'Tomorrow 5 PM' },
  { id: '2days', label: 'In 2 days' }
];

export const LeadJourneySection: React.FC<LeadJourneySectionProps> = ({ lead }) => {
  const { currentUser, logCall, logJourneyWhatsapp, recordJourneyEvent } = useApp();
  const isAdmin = currentUser?.role === 'Admin';
  const callerName = currentUser?.name || 'Yameen';

  const statusInfo = getJourneyStatus(lead);
  const currentStepNum = getJourneyStageNumber(lead);
  const daysInFunnel = getDaysInFunnel(lead);
  const stuckInfo = isStuck(lead);
  const exited = isJourneyExited(lead);
  const speedToLead = getSpeedToLead(lead);
  const limits = getLimitState(lead);
  const realNextStep = getRealNextStep(lead);
  const suggestedAction = getSuggestedAction(lead);

  // Help guide toggle
  const [showGuide, setShowGuide] = useState(false);

  // Inline Next Step editor (collapsed unless user clicks Edit/Schedule)
  const [editingNextStep, setEditingNextStep] = useState(false);
  const [nextStepText, setNextStepText] = useState(realNextStep.step || '');
  const [nextStepType, setNextStepType] = useState<JourneyNextStepType>(lead.nextStepType || 'Call');
  const [nextStepAt, setNextStepAt] = useState(
    realNextStep.at ? realNextStep.at.replace(' ', 'T').slice(0, 16) : getPresetDateTime('tomorrow11')
  );

  // Simple Guided Call Drawer
  const [showCallDrawer, setShowCallDrawer] = useState(false);
  const [callChoice, setCallChoice] = useState<'missed' | 'spoke' | 'invalid'>('missed');
  const [spokeFit, setSpokeFit] = useState<'Fit' | 'Not fit' | 'Builder handover'>('Fit');
  const [spokePitched, setSpokePitched] = useState<boolean>(false);
  const [pitchDecision, setPitchDecision] = useState<'Won' | 'Pitched' | 'Demo' | 'Live session' | 'Maaz'>('Demo');
  const [showBantDetails, setShowBantDetails] = useState(false);
  const [callNote, setCallNote] = useState('');
  const [callNextStep, setCallNextStep] = useState('Try calling again');
  const [callNextStepType, setCallNextStepType] = useState<JourneyNextStepType>('Call');
  const [callNextAt, setCallNextAt] = useState(() => getPresetDateTime('4h'));
  const [activeTimePreset, setActiveTimePreset] = useState<string>('4h');
  const [callError, setCallError] = useState<string | null>(null);
  const [missedCallWaPrompt, setMissedCallWaPrompt] = useState(false);

  // BANT fields
  const [bantNeed, setBantNeed] = useState(lead.bantNeed || '');
  const [bantBudget, setBantBudget] = useState(lead.bantBudget || '');
  const [bantAuthority, setBantAuthority] = useState(lead.bantAuthority || '');
  const [bantTimeline, setBantTimeline] = useState(lead.bantTimeline || '');

  // WhatsApp & Close-the-file drawer
  const [showWaDrawer, setShowWaDrawer] = useState(false);
  const [waTemplateKey, setWaTemplateKey] = useState<'missed' | 'last_try' | 'close_file'>('missed');
  const [copiedWa, setCopiedWa] = useState(false);

  // Discount drawer
  const [showDiscountDrawer, setShowDiscountDrawer] = useState(false);
  const [discountDeadline, setDiscountDeadline] = useState(() =>
    new Date(Date.now() + 2 * 86400000).toISOString().slice(0, 10)
  );

  // Exit modal
  const [exitModalMode, setExitModalMode] = useState<ExitMode | null>(null);
  const [exitDefaultReason, setExitDefaultReason] = useState<string | undefined>(undefined);

  useEffect(() => {
    setNextStepText(realNextStep.step || '');
    setNextStepType(lead.nextStepType || 'Call');
    setNextStepAt(
      realNextStep.at ? realNextStep.at.replace(' ', 'T').slice(0, 16) : getPresetDateTime('tomorrow11')
    );
    setBantNeed(lead.bantNeed || '');
    setBantBudget(lead.bantBudget || '');
    setBantAuthority(lead.bantAuthority || '');
    setBantTimeline(lead.bantTimeline || '');
    const st = getJourneyStatus(lead).status;
    if (st === 'Qualified' || st === 'Pitched' || st === 'Follow-up') {
      setCallChoice('spoke');
      if (st === 'Pitched' || st === 'Follow-up') setSpokePitched(true);
    } else {
      setCallChoice('missed');
      setSpokePitched(false);
    }
    setCallError(null);
  }, [
    lead.id,
    lead.crmStage,
    lead.nextStep,
    lead.nextStepAt,
    lead.nextStepType,
    lead.bantNeed,
    lead.bantBudget,
    lead.bantAuthority,
    lead.bantTimeline
  ]);

  // Auto-pick best WhatsApp template when opening WhatsApp drawer
  const openSmartWhatsapp = () => {
    if (daysInFunnel >= 7 || currentStepNum >= 4) {
      setWaTemplateKey('close_file');
    } else if (limits.calls >= 5) {
      setWaTemplateKey('last_try');
    } else {
      setWaTemplateKey('missed');
    }
    setShowWaDrawer((v) => !v);
    setShowCallDrawer(false);
    setShowDiscountDrawer(false);
  };

  const applyTimePreset = (preset: '2h' | '4h' | 'tomorrow11' | 'tomorrow17' | '2days') => {
    setActiveTimePreset(preset);
    setCallNextAt(getPresetDateTime(preset));
  };

  const handleSelectCallChoice = (choice: 'missed' | 'spoke' | 'invalid') => {
    setCallChoice(choice);
    setCallError(null);
    if (choice === 'missed') {
      setCallNextStepType('Call');
      setCallNextStep('Try calling again');
      applyTimePreset('4h');
    } else if (choice === 'spoke') {
      setCallNextStepType('Call');
      setCallNextStep('Follow-up call');
      applyTimePreset('tomorrow11');
    }
  };

  const handleSaveNextStep = (e: React.FormEvent) => {
    e.preventDefault();
    if (!nextStepText.trim() || !nextStepAt) return;
    const formattedAt = nextStepAt.replace('T', ' ');
    recordJourneyEvent(
      lead.id,
      'journey_status_changed',
      { action: 'next_step_updated', nextStep: nextStepText.trim(), nextStepType, nextStepAt: formattedAt },
      {
        nextStep: nextStepText.trim(),
        nextStepType,
        nextStepAt: formattedAt,
        nextFollowUp: formattedAt,
        nextTask: {
          id: `task-${Date.now()}`,
          leadId: lead.id,
          owner: lead.assignedSalesperson || callerName,
          taskType:
            nextStepType === 'WhatsApp'
              ? 'WhatsApp'
              : nextStepType === 'Payment'
              ? 'Payment Follow-Up'
              : 'Call',
          dueDateTime: formattedAt,
          priority: 'High',
          completionStatus: 'Pending',
          notes: nextStepText.trim()
        }
      }
    );
    setEditingNextStep(false);
  };

  const handleGuidedCallSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    setCallError(null);

    if (callChoice === 'invalid') {
      logCall(
        lead.id,
        'Invalid number',
        callNote || 'Invalid phone number',
        undefined,
        undefined,
        {
          crmStage: 'Unqualified',
          exitReason: 'Invalid number',
          exitNote: callNote || 'Invalid phone number on call',
          exitedAt: new Date().toISOString(),
          nextStep: undefined,
          nextStepAt: undefined,
          nextStepType: undefined
        },
        {
          eventType: 'journey_exited',
          details: { exitType: 'Disqualified', reason: 'Invalid number' }
        }
      );
      setShowCallDrawer(false);
      setCallNote('');
      return;
    }

    if (callChoice === 'missed' && limits.callsAtLimit && !isAdmin) {
      setCallError('6 missed calls limit reached over 3 days. Send the last-try WhatsApp or move this lead to Nurture.');
      return;
    }

    if (callChoice === 'spoke' && spokeFit === 'Not fit') {
      logCall(lead.id, 'Not interested', callNote || 'Not a fit for AI-Native PM');
      setExitDefaultReason('No need');
      setExitModalMode('Disqualified');
      setShowCallDrawer(false);
      setCallNote('');
      return;
    }

    if (callChoice === 'spoke' && spokePitched && pitchDecision === 'Won') {
      logCall(
        lead.id,
        'Interested',
        callNote || 'Pitch accepted — Won & Enrolled',
        undefined,
        undefined,
        {
          crmStage: 'Converted',
          paymentStatus: 'Paid',
          enrollmentStatus: 'Enrolled',
          pitchedAt: lead.pitchedAt || new Date().toISOString(),
          exitedAt: new Date().toISOString(),
          exitReason: 'Won — Paid and enrolled',
          nextStep: undefined,
          nextStepAt: undefined,
          nextStepType: undefined
        },
        {
          eventType: 'journey_exited',
          details: { exitType: 'Won', reason: 'Paid and enrolled' }
        }
      );
      setShowCallDrawer(false);
      setCallNote('');
      return;
    }

    if (
      callChoice === 'spoke' &&
      spokePitched &&
      ['Demo', 'Live session', 'Maaz'].includes(pitchDecision) &&
      limits.followupsAtLimit &&
      !isAdmin
    ) {
      setCallError('Max 3 follow-ups reached. Move to Stage 5 ("Close the file") to send final choice or exit to Nurture.');
      return;
    }

    // Active lead calls MUST have next step + date/time
    if (!callNextStep.trim() || !callNextAt) {
      setCallError('Please pick a next step and when to follow up.');
      return;
    }

    const dueFormatted = callNextAt.replace('T', ' ');
    let nextStage: Stage = lead.crmStage;
    const extraUpdates: Partial<Lead> = {
      nextStep: callNextStep.trim(),
      nextStepType: callNextStepType,
      nextStepAt: dueFormatted
    };

    let timelineEventType: 'journey_status_changed' | 'bant_captured' | 'journey_exited' = 'journey_status_changed';
    let timelineDetails: Record<string, any> = {
      toStage: nextStage,
      nextStep: callNextStep.trim(),
      nextStepAt: dueFormatted
    };

    if (callChoice === 'missed') {
      nextStage = 'Contacting';
      extraUpdates.crmStage = 'Contacting';
      timelineDetails.toStage = nextStage;
      setMissedCallWaPrompt(true);
    } else if (callChoice === 'spoke' && !spokePitched) {
      extraUpdates.connectedAt = lead.connectedAt || new Date().toISOString();
      extraUpdates.bantNeed = bantNeed;
      extraUpdates.bantBudget = bantBudget;
      extraUpdates.bantAuthority = bantAuthority;
      extraUpdates.bantTimeline = bantTimeline;
      extraUpdates.bantResult = spokeFit;

      if (spokeFit === 'Builder handover') {
        nextStage = 'Nurture';
        extraUpdates.crmStage = 'Nurture';
        extraUpdates.exitReason = 'Wrong programme';
        extraUpdates.exitNote = 'Wants AI but not PM — handed over to AI Builder script';
        extraUpdates.exitedAt = new Date().toISOString();
        extraUpdates.nextStep = undefined;
        extraUpdates.nextStepAt = undefined;
        extraUpdates.nextStepType = undefined;
        timelineEventType = 'journey_exited';
        timelineDetails = { exitType: 'Nurture', reason: 'Wrong programme', handover: 'AI Builder' };
      } else {
        nextStage = 'Qualified';
        extraUpdates.crmStage = 'Qualified';
        timelineEventType = 'bant_captured';
        timelineDetails = {
          toStage: nextStage,
          bantNeed,
          bantBudget,
          bantAuthority,
          bantTimeline,
          bantResult: spokeFit,
          nextStep: callNextStep.trim(),
          nextStepAt: dueFormatted
        };
      }
    } else if (callChoice === 'spoke' && spokePitched) {
      extraUpdates.connectedAt = lead.connectedAt || new Date().toISOString();
      extraUpdates.pitchedAt = lead.pitchedAt || new Date().toISOString();
      extraUpdates.bantNeed = bantNeed;
      extraUpdates.bantBudget = bantBudget;
      extraUpdates.bantAuthority = bantAuthority;
      extraUpdates.bantTimeline = bantTimeline;
      extraUpdates.bantResult = spokeFit;

      if (pitchDecision === 'Pitched') {
        nextStage = 'Pitched';
        extraUpdates.crmStage = 'Pitched';
      } else {
        const nextFollowNum = Math.min(3, (lead.journeyFollowupCount ?? 0) + 1);
        nextStage = journeyStatusToCanonicalStage('Follow-up', nextFollowNum);
        extraUpdates.crmStage = nextStage;
        extraUpdates.journeyFollowupCount = nextFollowNum;
      }
      timelineDetails = {
        toStage: nextStage,
        pitchDecision,
        nextStep: callNextStep.trim(),
        nextStepAt: dueFormatted
      };
    }

    logCall(
      lead.id,
      callChoice === 'missed' ? 'No answer' : 'Connected',
      callNote,
      extraUpdates.exitedAt
        ? undefined
        : {
            action: callNextStepType,
            dueDateTime: dueFormatted,
            notes: callNextStep.trim()
          },
      undefined,
      extraUpdates,
      {
        eventType: timelineEventType,
        details: timelineDetails
      }
    );

    setShowCallDrawer(false);
    setCallNote('');
  };

  const getActiveWaText = () => {
    if (waTemplateKey === 'missed') return getMissedCallWhatsApp(callerName);
    if (waTemplateKey === 'last_try') return getLastTryBeforeNurtureWhatsApp();
    return getCloseTheFileWhatsApp();
  };

  const handleLogWhatsappSend = (openWa: boolean) => {
    if (waTemplateKey === 'missed' && limits.whatsappsAtLimit && !isAdmin) {
      return;
    }
    const text = getActiveWaText();
    if (openWa && lead.phone) {
      const cleanPhone = lead.phone.replace(/\D/g, '');
      window.open(`https://wa.me/${cleanPhone}?text=${encodeURIComponent(text)}`, '_blank');
    } else {
      navigator.clipboard.writeText(text);
      setCopiedWa(true);
      setTimeout(() => setCopiedWa(false), 2000);
    }
    logJourneyWhatsapp(lead.id, waTemplateKey);
    setMissedCallWaPrompt(false);
  };

  const handleCloseFileReply = (reply: '1' | '2' | '3') => {
    if (reply === '1') {
      const oneHourLater = toLocalDateTimeInput(new Date(Date.now() + 3600000)).replace('T', ' ');
      recordJourneyEvent(
        lead.id,
        'journey_status_changed',
        { closeFileReply: '1', action: 'Callback within 1 hour' },
        {
          closeFileReply: '1',
          crmStage: 'Follow-Up 3',
          nextStep: 'Replied 1 to Close-the-file — call within 1 hour',
          nextStepType: 'Call',
          nextStepAt: oneHourLater,
          nextFollowUp: oneHourLater
        }
      );
    } else {
      const revisit = new Date(Date.now() + 45 * 86400000).toISOString().slice(0, 10);
      recordJourneyEvent(
        lead.id,
        'journey_exited',
        { closeFileReply: reply, reason: 'Replied 2 or 3 to close-the-file' },
        {
          closeFileReply: reply,
          crmStage: 'Nurture',
          exitReason: 'Replied 2 or 3 to close-the-file',
          exitNote: reply === '2' ? 'Interested, not for this batch' : 'Not interested right now',
          exitedAt: new Date().toISOString(),
          nurtureRevisitAt: revisit,
          nextStep: undefined,
          nextStepAt: undefined
        }
      );
    }
  };

  const handleOfferDiscount = () => {
    if (currentStepNum !== 4 && !isAdmin) return;
    if (limits.discountOffered && !isAdmin) return;
    const nowIso = new Date().toISOString();
    recordJourneyEvent(
      lead.id,
      'discount_offered',
      { offeredAt: nowIso, deadline: discountDeadline, overrideByAdmin: limits.discountOffered && isAdmin },
      {
        discountOffered: true,
        discountOfferedAt: nowIso,
        discountDeadline
      }
    );
    setShowDiscountDrawer(false);
  };

  const handleReopenFromNurture = () => {
    if (!isAdmin) return;
    const nextAt = toLocalDateTimeInput(new Date(Date.now() + 3600000)).replace('T', ' ');
    recordJourneyEvent(
      lead.id,
      'journey_status_changed',
      { action: 'Reopened from Nurture by Admin' },
      {
        crmStage: 'Contacting',
        exitedAt: undefined,
        exitReason: undefined,
        exitNote: undefined,
        nextStep: 'Reopened — follow-up call',
        nextStepType: 'Call',
        nextStepAt: nextAt,
        nextFollowUp: nextAt
      }
    );
  };

  // PDF Rule 2: One discount per lead, ONLY in Stage 4, tied to a real deadline
  const showDiscountButton = !exited && (currentStepNum === 4 || limits.discountOffered);

  return (
    <div className="border border-[#E6E6E3] rounded-[8px] p-3.5 bg-white space-y-3 text-xs">
      {/* 1. Simple Header */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2 flex-wrap">
          <span className="font-semibold text-[13px] text-[#1F1F1D]">10-Day Journey</span>
          <StageChip stage={statusInfo.label} />
          <span
            className={`px-2 py-0.5 rounded-full text-[11px] font-semibold tabular-nums ${
              daysInFunnel > 10 && !exited
                ? 'bg-[#FEE4E2] text-[#B42318]'
                : daysInFunnel >= 7 && !exited
                ? 'bg-[#FFF0D6] text-[#8A4B00]'
                : 'bg-[#F7F7F5] text-[#1F1F1D] border border-[#E6E6E3]'
            }`}
          >
            Day {daysInFunnel} of 10
          </span>
        </div>

        <div className="flex items-center gap-1.5">
          <span
            className={`px-2 py-0.5 rounded text-[11px] font-medium tabular-nums ${
              speedToLead.level === 'ok'
                ? 'bg-[#DDF4E4] text-[#17673A]'
                : speedToLead.level === 'amber'
                ? 'bg-[#FFF0D6] text-[#8A4B00]'
                : 'bg-[#FEE4E2] text-[#B42318]'
            }`}
          >
            {speedToLead.label}
          </span>
          <button
            type="button"
            onClick={() => setShowGuide((v) => !v)}
            className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[11px] text-[#6B6B66] hover:text-[#1F1F1D] hover:bg-[#F7F7F5] cursor-pointer"
            title="How the 10-day journey works"
          >
            <HelpCircle className="w-3.5 h-3.5" />
            <span>Guide</span>
          </button>
        </div>
      </div>

      {/* Collapsible 1-Minute Cheat Sheet */}
      {showGuide && (
        <div className="p-2.5 rounded-[6px] bg-[#EEF0FD]/60 border border-[#C7D0FA] text-[11px] text-[#1F1F1D] space-y-1">
          <div className="font-semibold text-[#1E3FA8]">How the 10-Day Funnel Works:</div>
          <ul className="list-disc pl-4 space-y-0.5 text-[#3B3B37]">
            <li><strong>Days 0–3 (Contact):</strong> Call within 5 mins. Max 6 calls + 3 WhatsApps at different times.</li>
            <li><strong>First Call (Qualify & Pitch):</strong> Check fit (goal, ₹68,999 fee, timeline), share the offer, and book a dated next step.</li>
            <li><strong>Days 1–7 (Follow-up):</strong> Max 3 follow-ups. Only 1 deadline-based discount allowed.</li>
            <li><strong>Days 7–10 (Close):</strong> Send Close-the-File WhatsApp → finish as <strong>Won</strong>, <strong>Not a Fit</strong>, or <strong>Nurture</strong>.</li>
          </ul>
        </div>
      )}

      {/* 2. Clean 5-Step Progress Strip */}
      <div className="grid grid-cols-5 gap-1">
        {JOURNEY_STAGES.map((st) => {
          const isCurrent = !exited && currentStepNum === st.step;
          const isCompleted = exited ? statusInfo.status === 'Won' : currentStepNum > st.step;
          return (
            <div
              key={st.key}
              title={`${st.label}: ${st.subtitle}`}
              className={`py-1.5 px-1 rounded-[6px] border text-center transition-colors ${
                isCurrent
                  ? 'bg-[#EEF0FD] border-[#3B4BDB] text-[#3B4BDB] font-semibold'
                  : isCompleted
                  ? 'bg-[#DDF4E4]/60 border-[#C3ECD0] text-[#17673A]'
                  : 'bg-[#FAFAF9] border-[#E6E6E3] text-[#6B6B66]'
              }`}
            >
              <div className="text-[11px] truncate">
                {st.step}. {st.label}
              </div>
            </div>
          );
        })}
      </div>

      {/* Compact Limits Strip */}
      <div className="flex items-center justify-between text-[11px] text-[#6B6B66] px-1">
        <span>
          Calls:{' '}
          <strong className={limits.callsAtLimit ? 'text-[#B42318]' : 'text-[#1F1F1D]'}>
            {limits.calls}/{limits.maxCalls}
          </strong>
        </span>
        <span>
          WhatsApps:{' '}
          <strong className={limits.whatsappsAtLimit ? 'text-[#8A4B00]' : 'text-[#1F1F1D]'}>
            {limits.whatsapps}/{limits.maxWhatsapps}
          </strong>
        </span>
        <span>
          Follow-ups:{' '}
          <strong className={limits.followupsAtLimit ? 'text-[#B42318]' : 'text-[#1F1F1D]'}>
            {limits.followups}/{limits.maxFollowups}
          </strong>
        </span>
      </div>

      {/* Stuck Warning Banner (only if stuck) */}
      {stuckInfo.stuck && (
        <div className="p-2 bg-[#FEF3F2] border border-[#FECDCA] rounded-[6px] flex items-center gap-2 text-[#B42318] font-medium text-[11px]">
          <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
          <span>Needs attention: {stuckInfo.reasons.join(' · ')}</span>
        </div>
      )}

      {/* Exit Summary if Exited */}
      {exited && (
        <div className="p-2.5 rounded-[6px] bg-[#FAFAF9] border border-[#E6E6E3] flex items-center justify-between gap-2">
          <div className="space-y-0.5">
            <div className="font-semibold text-[#1F1F1D]">
              Outcome: {statusInfo.status} {lead.exitReason ? `— ${lead.exitReason}` : ''}
            </div>
            {lead.nurtureRevisitAt && (
              <div className="text-[11px] text-[#6B6B66] tabular-nums">
                Revisit scheduled: {lead.nurtureRevisitAt}
              </div>
            )}
          </div>
          {isAdmin && (statusInfo.status === 'Nurture' || statusInfo.status === 'Disqualified') && (
            <Button variant="secondary" size="sm" onClick={handleReopenFromNurture} className="h-7 text-xs">
              <RotateCcw className="w-3 h-3 mr-1" />
              Reopen
            </Button>
          )}
        </div>
      )}

      {/* 3. Clear "What To Do Next" Card */}
      {!exited && (
        <div
          className={`p-2.5 rounded-[6px] border space-y-2 ${
            realNextStep.isMissing
              ? 'bg-[#FEF3F2] border-[#FECDCA]'
              : 'bg-[#F7F7F5] border-[#E6E6E3]'
          }`}
        >
          <div className="flex items-start justify-between gap-2">
            <div className="space-y-0.5">
              <div className="flex items-center gap-1.5">
                <CalendarClock
                  className={`w-3.5 h-3.5 shrink-0 ${
                    realNextStep.isMissing ? 'text-[#B42318]' : 'text-[#3B4BDB]'
                  }`}
                />
                <span
                  className={`text-[11px] font-semibold ${
                    realNextStep.isMissing ? 'text-[#B42318]' : 'text-[#1F1F1D]'
                  }`}
                >
                  {realNextStep.isMissing
                    ? 'No next step set yet'
                    : `Next: ${realNextStep.step} · ${realNextStep.at}`}
                </span>
              </div>
              <div className="text-[11px] text-[#6B6B66] pl-5">{suggestedAction}</div>
            </div>

            <button
              type="button"
              onClick={() => setEditingNextStep((v) => !v)}
              className="inline-flex items-center gap-1 px-2 py-1 rounded bg-white border border-[#E6E6E3] text-[11px] font-medium text-[#1F1F1D] hover:bg-[#FAFAF9] shrink-0 cursor-pointer"
            >
              <Pencil className="w-3 h-3" />
              {editingNextStep ? 'Cancel' : realNextStep.isMissing ? 'Set' : 'Change'}
            </button>
          </div>

          {editingNextStep && (
            <form onSubmit={handleSaveNextStep} className="pt-2 border-t border-[#E6E6E3] space-y-2">
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-1.5">
                <select
                  value={nextStepType}
                  onChange={(e) => setNextStepType(e.target.value as JourneyNextStepType)}
                  className="h-7 px-2 bg-white border border-[#E6E6E3] rounded text-[11px] outline-none"
                >
                  <option value="Call">Call</option>
                  <option value="WhatsApp">WhatsApp</option>
                  <option value="Demo callback">Demo + 24h callback</option>
                  <option value="Live session">Live session</option>
                  <option value="Call with Maaz">Call with Maaz</option>
                  <option value="Close the file">Close the file</option>
                  <option value="Payment">Payment</option>
                </select>
                <input
                  type="text"
                  required
                  placeholder="What is the next step?"
                  value={nextStepText}
                  onChange={(e) => setNextStepText(e.target.value)}
                  className="sm:col-span-2 h-7 px-2 bg-white border border-[#E6E6E3] rounded text-[11px] outline-none"
                />
              </div>
              <div className="flex flex-wrap gap-1">
                {QUICK_TIME_PRESETS.map((p) => (
                  <button
                    key={p.id}
                    type="button"
                    onClick={() => setNextStepAt(getPresetDateTime(p.id))}
                    className="px-2 py-0.5 rounded bg-white border border-[#E6E6E3] text-[10px] font-medium text-[#1F1F1D] hover:border-[#3B4BDB] cursor-pointer"
                  >
                    {p.label}
                  </button>
                ))}
              </div>
              <div className="flex items-center gap-1.5">
                <input
                  type="datetime-local"
                  required
                  value={nextStepAt}
                  onChange={(e) => setNextStepAt(e.target.value)}
                  className="flex-1 h-7 px-2 bg-white border border-[#E6E6E3] rounded text-[11px] outline-none"
                />
                <Button type="submit" variant="primary" size="sm" className="h-7 text-[11px]">
                  Save
                </Button>
              </div>
            </form>
          )}
        </div>
      )}

      {/* BANT & Discount Summary (only when present) */}
      {(lead.bantResult || lead.discountOffered) && (
        <div className="p-2 rounded-[6px] bg-[#FAFAF9] border border-[#E6E6E3] space-y-1 text-[11px]">
          {lead.bantResult && (
            <div>
              <span className="font-semibold">Fit Check ({lead.bantResult}): </span>
              {[lead.bantNeed, lead.bantBudget, lead.bantAuthority, lead.bantTimeline]
                .filter(Boolean)
                .join(' · ') || 'Saved'}
            </div>
          )}
          {lead.discountOffered && (
            <div className="text-[#8A4B00] font-medium">
              Discount offered on {lead.discountOfferedAt?.slice(0, 10) || '—'}
              {lead.discountDeadline ? ` · deadline ${lead.discountDeadline}` : ''}
            </div>
          )}
        </div>
      )}

      {/* 4. Primary Actions (2 Big Buttons) + Secondary Exit Row */}
      <div className="space-y-2 pt-0.5">
        <div className="grid grid-cols-2 gap-2">
          <Button
            type="button"
            variant="primary"
            size="sm"
            onClick={() => {
              setShowCallDrawer((v) => !v);
              setShowWaDrawer(false);
              setShowDiscountDrawer(false);
            }}
            className="h-8 text-xs justify-center"
          >
            <PhoneCall className="w-3.5 h-3.5 mr-1.5" />
            Log Call
          </Button>

          <Button
            type="button"
            variant="secondary"
            size="sm"
            onClick={openSmartWhatsapp}
            className="h-8 text-xs justify-center"
          >
            <MessageSquare className="w-3.5 h-3.5 mr-1.5 text-[#0A6F3D]" />
            WhatsApp
          </Button>
        </div>

        {!exited && (
          <div className="flex flex-wrap items-center gap-1.5">
            <Button
              type="button"
              variant="secondary"
              size="sm"
              onClick={() =>
                recordJourneyEvent(
                  lead.id,
                  'journey_exited',
                  { exitType: 'Won' },
                  {
                    crmStage: 'Converted',
                    paymentStatus: 'Paid',
                    enrollmentStatus: 'Enrolled',
                    exitedAt: new Date().toISOString(),
                    exitReason: 'Won — Paid and enrolled',
                    nextStep: undefined,
                    nextStepAt: undefined
                  }
                )
              }
              className="h-7 text-[11px] text-[#17673A] border-[#C3ECD0]"
            >
              <CheckCircle2 className="w-3 h-3 mr-1" />
              Mark Won
            </Button>
            <Button
              type="button"
              variant="secondary"
              size="sm"
              onClick={() => {
                setExitDefaultReason(undefined);
                setExitModalMode('Disqualified');
              }}
              className="h-7 text-[11px] text-[#8E2424] border-[#FECDCA]"
            >
              Not a Fit
            </Button>
            <Button
              type="button"
              variant="secondary"
              size="sm"
              onClick={() => {
                setExitDefaultReason(limits.callsAtLimit ? 'No contact after 6 calls' : undefined);
                setExitModalMode('Nurture');
              }}
              className="h-7 text-[11px]"
            >
              Move to Nurture
            </Button>
            {showDiscountButton && (
              <Button
                type="button"
                variant="secondary"
                size="sm"
                onClick={() => {
                  setShowDiscountDrawer((v) => !v);
                  setShowCallDrawer(false);
                  setShowWaDrawer(false);
                }}
                className="h-7 text-[11px]"
              >
                <Tag className="w-3 h-3 mr-1" />
                Discount
              </Button>
            )}
          </div>
        )}
      </div>

      {/* Missed Call -> Suggest No-Answer WhatsApp Prompt */}
      {missedCallWaPrompt && (
        <div className="p-2.5 bg-[#EEF0FD] border border-[#C7D0FA] rounded-[6px] flex items-center justify-between gap-2">
          <span className="text-[11px] font-medium text-[#1E3FA8]">
            Missed call saved. Send the WhatsApp message now?
          </span>
          <Button
            type="button"
            size="sm"
            variant="primary"
            onClick={() => {
              setWaTemplateKey(limits.callsAtLimit ? 'last_try' : 'missed');
              setShowWaDrawer(true);
              setMissedCallWaPrompt(false);
            }}
            className="h-6 text-[11px]"
          >
            Send WhatsApp
          </Button>
        </div>
      )}

      {/* Simple Guided Call Drawer */}
      {showCallDrawer && (
        <form
          onSubmit={handleGuidedCallSubmit}
          className="p-3 bg-[#F7F7F5] border border-[#E6E6E3] rounded-[6px] space-y-3"
        >
          <div className="flex items-center justify-between">
            <span className="font-semibold text-[#1F1F1D]">How did the call go?</span>
            {limits.callsAtLimit && (
              <span className="text-[10px] font-semibold text-[#B42318] flex items-center gap-1">
                <ShieldAlert className="w-3 h-3" />
                6 calls reached — consider Nurture
              </span>
            )}
          </div>

          {callError && (
            <div className="p-2 bg-[#FEE4E2] border border-[#FECDCA] rounded text-[#B42318] text-[11px]">
              {callError}
            </div>
          )}

          {/* 3 Big Visual Choices */}
          <div className="grid grid-cols-3 gap-1.5">
            {[
              { id: 'missed' as const, label: 'No Answer / Busy' },
              { id: 'spoke' as const, label: 'Spoke to Lead' },
              { id: 'invalid' as const, label: 'Wrong Number' }
            ].map((opt) => (
              <button
                key={opt.id}
                type="button"
                onClick={() => handleSelectCallChoice(opt.id)}
                className={`py-2 px-2 rounded-[6px] text-[11px] font-medium border text-center cursor-pointer transition-colors ${
                  callChoice === opt.id
                    ? 'bg-[#EEF0FD] border-[#3B4BDB] text-[#3B4BDB] font-semibold'
                    : 'bg-white border-[#E6E6E3] text-[#1F1F1D] hover:bg-[#FAFAF9]'
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>

          {/* If Spoke to Lead */}
          {callChoice === 'spoke' && (
            <div className="space-y-2.5">
              {/* Question 1: Fit Check */}
              <div className="p-2.5 bg-white border border-[#E6E6E3] rounded space-y-2">
                <div className="font-semibold text-[11px] text-[#1F1F1D]">1. Are they a good fit?</div>
                <div className="grid grid-cols-3 gap-1.5">
                  {([
                    { id: 'Fit', label: 'Good Fit' },
                    { id: 'Not fit', label: 'Not a Fit' },
                    { id: 'Builder handover', label: 'AI Builder' }
                  ] as const).map((r) => (
                    <button
                      key={r.id}
                      type="button"
                      onClick={() => setSpokeFit(r.id)}
                      className={`py-1.5 px-2 rounded text-[11px] border cursor-pointer ${
                        spokeFit === r.id
                          ? 'bg-[#EEF0FD] border-[#3B4BDB] text-[#3B4BDB] font-semibold'
                          : 'bg-[#FAFAF9] border-[#E6E6E3] text-[#6B6B66]'
                      }`}
                    >
                      {r.label}
                    </button>
                  ))}
                </div>

                {spokeFit === 'Builder handover' && lead.phone && (
                  <a
                    href={`https://wa.me/${lead.phone.replace(/\D/g, '')}?text=${encodeURIComponent(
                      getAiPmFallbackToBuilderWhatsApp(lead.fullName)
                    )}`}
                    target="_blank"
                    rel="noreferrer"
                    onClick={() => logJourneyWhatsapp(lead.id, 'builder_handover')}
                    className="inline-flex items-center gap-1 text-[11px] text-[#0A6F3D] font-semibold hover:underline"
                  >
                    Send AI Builder WhatsApp →
                  </a>
                )}

                {spokeFit === 'Fit' && (
                  <div>
                    <button
                      type="button"
                      onClick={() => setShowBantDetails((v) => !v)}
                      className="inline-flex items-center gap-1 text-[11px] text-[#3B4BDB] font-medium hover:underline cursor-pointer"
                    >
                      {showBantDetails ? <ChevronUp className="w-3 h-3" /> : <ChevronDown className="w-3 h-3" />}
                      {showBantDetails ? 'Hide BANT details' : 'Add BANT notes (Goal, Budget, Timeline)'}
                    </button>
                    {showBantDetails && (
                      <div className="grid grid-cols-2 gap-1.5 mt-2">
                        <input
                          type="text"
                          placeholder="Goal / Need"
                          value={bantNeed}
                          onChange={(e) => setBantNeed(e.target.value)}
                          className="h-7 px-2 border border-[#E6E6E3] rounded text-[11px]"
                        />
                        <input
                          type="text"
                          placeholder="Budget (₹68,999)"
                          value={bantBudget}
                          onChange={(e) => setBantBudget(e.target.value)}
                          className="h-7 px-2 border border-[#E6E6E3] rounded text-[11px]"
                        />
                        <input
                          type="text"
                          placeholder="Decision maker"
                          value={bantAuthority}
                          onChange={(e) => setBantAuthority(e.target.value)}
                          className="h-7 px-2 border border-[#E6E6E3] rounded text-[11px]"
                        />
                        <input
                          type="text"
                          placeholder="Joining timeline"
                          value={bantTimeline}
                          onChange={(e) => setBantTimeline(e.target.value)}
                          className="h-7 px-2 border border-[#E6E6E3] rounded text-[11px]"
                        />
                      </div>
                    )}
                  </div>
                )}
              </div>

              {/* Question 2: Did you pitch? */}
              {spokeFit === 'Fit' && (
                <div className="p-2.5 bg-white border border-[#E6E6E3] rounded space-y-2">
                  <div className="font-semibold text-[11px] text-[#1F1F1D]">
                    2. Did you pitch the ₹68,999 program?
                  </div>
                  <div className="grid grid-cols-2 gap-1.5">
                    <button
                      type="button"
                      onClick={() => {
                        setSpokePitched(false);
                        setCallNextStepType('Call');
                        setCallNextStep('Follow-up call');
                      }}
                      className={`py-1.5 px-2 rounded text-[11px] border cursor-pointer ${
                        !spokePitched
                          ? 'bg-[#EEF0FD] border-[#3B4BDB] text-[#3B4BDB] font-semibold'
                          : 'bg-[#FAFAF9] border-[#E6E6E3] text-[#6B6B66]'
                      }`}
                    >
                      Not yet (Qualify only)
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setSpokePitched(true);
                        setPitchDecision('Demo');
                        setCallNextStepType('Demo callback');
                        setCallNextStep('24h callback after recorded demo');
                        applyTimePreset('tomorrow11');
                      }}
                      className={`py-1.5 px-2 rounded text-[11px] border cursor-pointer ${
                        spokePitched
                          ? 'bg-[#EEF0FD] border-[#3B4BDB] text-[#3B4BDB] font-semibold'
                          : 'bg-[#FAFAF9] border-[#E6E6E3] text-[#6B6B66]'
                      }`}
                    >
                      Yes, pitched offer
                    </button>
                  </div>

                  {spokePitched && (
                    <div className="grid grid-cols-2 gap-1.5 pt-1">
                      {[
                        { id: 'Won', label: 'Enrolled (Won!)' },
                        { id: 'Pitched', label: 'Heard offer — 24h callback' },
                        { id: 'Demo', label: 'Recorded demo + 24h call' },
                        { id: 'Live session', label: 'Join next live session' },
                        { id: 'Maaz', label: '15-min call with Maaz' }
                      ].map((opt) => (
                        <button
                          key={opt.id}
                          type="button"
                          onClick={() => {
                            setPitchDecision(opt.id as any);
                            if (opt.id === 'Pitched') {
                              setCallNextStepType('Call');
                              setCallNextStep('Follow up on pitched offer');
                              applyTimePreset('tomorrow11');
                            } else if (opt.id === 'Demo') {
                              setCallNextStepType('Demo callback');
                              setCallNextStep('24h callback after recorded demo');
                              applyTimePreset('tomorrow11');
                            } else if (opt.id === 'Live session') {
                              setCallNextStepType('Live session');
                              setCallNextStep('Check-in after live session');
                              applyTimePreset('2days');
                            } else if (opt.id === 'Maaz') {
                              setCallNextStepType('Call with Maaz');
                              setCallNextStep('15-min call with Maaz');
                              applyTimePreset('tomorrow11');
                            }
                          }}
                          className={`p-1.5 rounded text-[11px] border text-left cursor-pointer ${
                            pitchDecision === opt.id
                              ? 'bg-[#EEF0FD] border-[#3B4BDB] text-[#3B4BDB] font-semibold'
                              : 'bg-[#FAFAF9] border-[#E6E6E3] text-[#6B6B66]'
                          }`}
                        >
                          {opt.label}
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </div>
          )}

          <input
            type="text"
            placeholder="Quick note (optional)..."
            value={callNote}
            onChange={(e) => setCallNote(e.target.value)}
            className="w-full h-8 px-2.5 bg-white border border-[#E6E6E3] rounded text-xs outline-none"
          />

          {/* Next Step & 1-Click Time Presets */}
          {callChoice !== 'invalid' &&
            !(callChoice === 'spoke' && spokeFit !== 'Fit') &&
            !(callChoice === 'spoke' && spokePitched && pitchDecision === 'Won') && (
              <div className="space-y-1.5 p-2.5 bg-white border border-[#E6E6E3] rounded">
                <div className="text-[11px] font-semibold text-[#1F1F1D]">When should we follow up?</div>
                <div className="flex flex-wrap gap-1">
                  {QUICK_TIME_PRESETS.map((p) => (
                    <button
                      key={p.id}
                      type="button"
                      onClick={() => applyTimePreset(p.id)}
                      className={`px-2 py-1 rounded text-[10px] font-medium border cursor-pointer ${
                        activeTimePreset === p.id
                          ? 'bg-[#EEF0FD] border-[#3B4BDB] text-[#3B4BDB]'
                          : 'bg-[#FAFAF9] border-[#E6E6E3] text-[#1F1F1D]'
                      }`}
                    >
                      {p.label}
                    </button>
                  ))}
                </div>
                <div className="grid grid-cols-2 gap-1.5 pt-1">
                  <input
                    type="text"
                    required
                    value={callNextStep}
                    onChange={(e) => setCallNextStep(e.target.value)}
                    className="h-7 px-2 bg-[#FAFAF9] border border-[#E6E6E3] rounded text-[11px]"
                  />
                  <input
                    type="datetime-local"
                    required
                    value={callNextAt}
                    onChange={(e) => {
                      setActiveTimePreset('custom');
                      setCallNextAt(e.target.value);
                    }}
                    className="h-7 px-2 bg-[#FAFAF9] border border-[#E6E6E3] rounded text-[11px]"
                  />
                </div>
              </div>
            )}

          <div className="flex justify-end gap-2">
            <Button type="button" variant="ghost" size="sm" onClick={() => setShowCallDrawer(false)}>
              Cancel
            </Button>
            <Button type="submit" variant="primary" size="sm">
              Save Call
            </Button>
          </div>
        </form>
      )}

      {/* WhatsApp & Close-the-File Drawer */}
      {showWaDrawer && (
        <div className="p-3 bg-[#F7F7F5] border border-[#E6E6E3] rounded-[6px] space-y-2.5">
          <div className="flex items-center justify-between">
            <span className="font-semibold text-[#1F1F1D]">
              Pick a WhatsApp Message ({limits.whatsapps}/{limits.maxWhatsapps} sent)
            </span>
            {limits.whatsappsAtLimit && (
              <span className="text-[10px] font-semibold text-[#8A4B00]">3 WhatsApps limit reached</span>
            )}
          </div>

          <div className="flex flex-wrap gap-1.5">
            {[
              { id: 'missed', label: 'Missed call' },
              { id: 'last_try', label: 'Last try (after 6 calls)' },
              { id: 'close_file', label: 'Close the file (Day 7–10)' }
            ].map((t) => (
              <button
                key={t.id}
                type="button"
                onClick={() => setWaTemplateKey(t.id as any)}
                className={`px-2 py-1 rounded text-[11px] border cursor-pointer ${
                  waTemplateKey === t.id
                    ? 'bg-[#EEF0FD] border-[#3B4BDB] text-[#3B4BDB] font-semibold'
                    : 'bg-white border-[#E6E6E3] text-[#6B6B66]'
                }`}
              >
                {t.label}
              </button>
            ))}
          </div>

          <pre className="p-2 bg-white border border-[#E6E6E3] rounded text-[11px] whitespace-pre-wrap font-sans text-[#1F1F1D]">
            {getActiveWaText()}
          </pre>

          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-1.5">
              <Button
                type="button"
                variant="secondary"
                size="sm"
                disabled={waTemplateKey === 'missed' && limits.whatsappsAtLimit && !isAdmin}
                onClick={() => handleLogWhatsappSend(false)}
                className="h-7 text-[11px]"
              >
                {copiedWa ? <Check className="w-3 h-3 mr-1 text-[#0A6F3D]" /> : <Copy className="w-3 h-3 mr-1" />}
                {copiedWa ? 'Copied' : 'Copy'}
              </Button>
              <Button
                type="button"
                variant="primary"
                size="sm"
                disabled={waTemplateKey === 'missed' && limits.whatsappsAtLimit && !isAdmin}
                onClick={() => handleLogWhatsappSend(true)}
                className="h-7 text-[11px]"
              >
                Open WhatsApp
              </Button>
            </div>
            <Button type="button" variant="ghost" size="sm" onClick={() => setShowWaDrawer(false)} className="h-7 text-[11px]">
              Close
            </Button>
          </div>

          {waTemplateKey === 'close_file' && (
            <div className="pt-2 border-t border-[#E6E6E3] space-y-1.5">
              <div className="text-[11px] font-semibold text-[#1F1F1D]">What did they reply?</div>
              <div className="flex flex-wrap gap-1.5">
                <Button type="button" variant="secondary" size="sm" onClick={() => handleCloseFileReply('1')} className="h-7 text-[11px]">
                  1: Call me (within 1h)
                </Button>
                <Button type="button" variant="secondary" size="sm" onClick={() => handleCloseFileReply('2')} className="h-7 text-[11px]">
                  2: Next batch (Nurture)
                </Button>
                <Button type="button" variant="secondary" size="sm" onClick={() => handleCloseFileReply('3')} className="h-7 text-[11px]">
                  3 / No reply (Nurture)
                </Button>
              </div>
            </div>
          )}
        </div>
      )}

      {/* Single Discount Drawer */}
      {showDiscountDrawer && (
        <div className="p-3 bg-[#F7F7F5] border border-[#E6E6E3] rounded-[6px] space-y-2">
          <div className="font-semibold text-[#1F1F1D]">Offer One-Time Discount (With Deadline)</div>
          {limits.discountOffered && !isAdmin ? (
            <div className="text-[11px] text-[#B42318] font-medium">
              A discount was already offered on {lead.discountOfferedAt?.slice(0, 10)}. Only one discount is allowed per lead (Admin override required).
            </div>
          ) : (
            <div className="flex items-center gap-2">
              <input
                type="date"
                value={discountDeadline}
                onChange={(e) => setDiscountDeadline(e.target.value)}
                className="h-7 px-2 bg-white border border-[#E6E6E3] rounded text-[11px]"
              />
              <Button type="button" variant="primary" size="sm" onClick={handleOfferDiscount} className="h-7 text-[11px]">
                {limits.discountOffered && isAdmin ? 'Admin Override: Save Discount' : 'Save Discount Offer'}
              </Button>
            </div>
          )}
        </div>
      )}

      <ExitReasonModal
        isOpen={exitModalMode !== null}
        mode={exitModalMode || 'Disqualified'}
        leadName={lead.fullName}
        defaultReason={exitDefaultReason}
        onClose={() => setExitModalMode(null)}
        onConfirm={(reason, notes, revisitDate) => {
          const isNurture = exitModalMode === 'Nurture';
          recordJourneyEvent(
            lead.id,
            'journey_exited',
            { exitType: exitModalMode, reason, notes, revisitDate },
            {
              crmStage: isNurture ? 'Nurture' : 'Unqualified',
              exitReason: reason,
              exitNote: notes || '',
              exitedAt: new Date().toISOString(),
              ...(isNurture && revisitDate ? { nurtureRevisitAt: revisitDate } : {}),
              nextStep: undefined,
              nextStepAt: undefined
            }
          );
          setExitModalMode(null);
        }}
      />
    </div>
  );
};
