// src/components/CallingMode.tsx
// One lead at a time: who they are, what to say, what happened. Saving brings up the next one.
import React, { useState, useEffect, useRef } from 'react';
import type { Lead } from '../types';
import { useApp } from '../context/AppContext';
import { Button } from './ui/Button';
import { Phone, MessageSquare, X, ChevronRight, ChevronLeft, Sparkles } from 'lucide-react';
import { formatPhoneNumber, formatRelativeDue } from '../utils/tableFormatters';
import {
  getWorkshopDirectSaleWhatsApp,
  getWebinarInviteWhatsApp,
  getWebinarNoShowReplayWhatsApp
} from '../utils/offeringTemplates';
import { LostReasonModal } from './LostReasonModal';
import { LeadJourneySection } from './LeadJourneySection';
import { CallLogForm } from './CallLogForm';
import { CallingSearch } from './CallingSearch';
import { LeadRemarks } from './LeadRemarks';
import { AfterCallMessages } from './AfterCallMessages';
import { evaluateScoringRules } from '../services/leadIngestionService';
import { getDaysInFunnel, getJourneyStageNumber, JOURNEY_STAGES } from '../utils/leadJourney';
import { STAGE_GUIDANCE } from '../utils/stageGuidance';
import {
  CALL_OUTCOMES,
  isConnectedOutcome,
  isExitOutcome,
  type CallOutcomeValue,
  primaryOutcome,
  toggleOutcome
} from '../utils/callOutcome';

const OPENERS: Record<number, (name: string) => string> = {
  1: (n) => `Hi ${n}, you asked about our programme. Is this a good time for two minutes?`,
  2: (n) => `Hi ${n}, shall we see whether this fits what you need?`,
  3: (n) => `${n}, from what you told me, here is how the programme closes that gap.`,
  4: (n) => `Hi ${n}, you wanted to think it over. What is still on your mind?`,
  5: (n) => `Hi ${n}, shall I hold your seat or close your file?`
};

interface CallingModeProps {
  queue: Lead[];
  onClose: () => void;
  onOpenSidePanel?: (lead: Lead) => void;
}

export const CallingMode: React.FC<CallingModeProps> = ({ queue, onClose, onOpenSidePanel }) => {
  const {
    updateLead,
    updateLeadStage,
    addLead,
    currentUser,
    questionBank,
    scoringRules,
    allLeads,
    callActivities,
    dailyCallGoal
  } = useApp();

  // The queue is fixed when calling starts: saving a follow-up must not reshuffle it under the caller.
  const [fixedQueue, setFixedQueue] = useState(queue);
  const [currentIndex, setCurrentIndex] = useState(0);
  const queued = fixedQueue[currentIndex] || null;
  const currentLead = queued ? allLeads.find((l) => l.id === queued.id) || queued : null;

  const [outcomes, setOutcomes] = useState<CallOutcomeValue[]>([]);
  const outcome = primaryOutcome(outcomes);
  const [savedOutcome, setSavedOutcome] = useState<CallOutcomeValue | null>(null);
  const [toast, setToast] = useState('');
  const [messagesFor, setMessagesFor] = useState<CallOutcomeValue | null>(null);
  const [callStartedAt, setCallStartedAt] = useState<number | null>(null);
  const [seconds, setSeconds] = useState(0);
  const logRef = useRef<HTMLDivElement>(null);
  const overlayRef = useRef<HTMLDivElement>(null);

  const [qualAnswers, setQualAnswers] = useState<Record<string, any>>({});
  const [qualSaved, setQualSaved] = useState(false);
  const [isLostModalOpen, setIsLostModalOpen] = useState(false);

  const goTo = (index: number, message = '', list = fixedQueue) => {
    setCurrentIndex(Math.max(0, Math.min(index, list.length)));
    setOutcomes([]);
    setSavedOutcome(null);
    setCallStartedAt(null);
    setSeconds(0);
    setToast(message);
    setMessagesFor(null);
    setQualSaved(false);
    const next = allLeads.find((l) => l.id === list[index]?.id) || list[index];
    setQualAnswers(next?.customFields || {});
  };
  const handleNextLead = () => goTo(currentIndex + 1);
  // A searched lead that is not in today's queue is added at the end of it
  const jumpTo = (lead: Lead) => {
    const found = fixedQueue.findIndex((l) => l.id === lead.id);
    const list = found >= 0 ? fixedQueue : [...fixedQueue, lead];
    if (found < 0) setFixedQueue(list);
    goTo(found >= 0 ? found : list.length - 1, '', list);
  };
  const openMessages = () => {
    const saved = messagesFor;
    goTo(currentIndex - 1);
    setSavedOutcome(saved);
  };

  useEffect(() => {
    setQualAnswers(fixedQueue[0]?.customFields || {});
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (callStartedAt === null) return;
    const timer = setInterval(() => setSeconds(Math.floor((Date.now() - callStartedAt) / 1000)), 1000);
    return () => clearInterval(timer);
  }, [callStartedAt]);

  // Each lead starts at the top, with the keys working and not the button behind the overlay
  useEffect(() => {
    overlayRef.current?.scrollTo(0, 0);
    overlayRef.current?.focus({ preventScroll: true });
  }, [currentIndex]);

  // Keys: 1-9 pick the outcome, Enter saves, N skips, Esc closes
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement;
      if (isLostModalOpen || e.ctrlKey || e.metaKey || e.altKey) return;
      if (['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName)) return;
      const picked = CALL_OUTCOMES[Number(e.key) - 1];
      if (e.key === 'Escape') onClose();
      else if (e.key === 'n' || e.key === 'N') goTo(currentIndex + 1);
      else if (picked && !savedOutcome) setOutcomes((prev) => toggleOutcome(prev, picked.value));
      else if (e.key === 'Enter' && !['BUTTON', 'A', 'SUMMARY'].includes(target.tagName)) {
        logRef.current?.querySelector('form')?.requestSubmit();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  });

  const myName = currentUser?.name;
  const today = new Date().toDateString();
  const todaysCalls = callActivities.filter(
    (c) => c.salesperson === myName && new Date(c.timestamp).toDateString() === today
  );
  const connectedToday = todaysCalls.filter((c) => isConnectedOutcome(c.outcome)).length;
  const goalShare = dailyCallGoal ? Math.min(todaysCalls.length / dailyCallGoal, 1) : 0;

  const stats = (
    <div className="flex items-center gap-5">
      <div className="text-right">
        <div className="text-xl font-extrabold text-[#5BD6A0] tabular-nums">{connectedToday}</div>
        <div className="text-xs text-[#A9B3C7]">connected today</div>
      </div>
      <div className="flex items-center gap-2">
        <svg width="52" height="52" viewBox="0 0 56 56" role="img" aria-label="Daily call goal progress">
          <circle cx="28" cy="28" r="23" fill="none" stroke="#2A3450" strokeWidth="6" />
          <circle cx="28" cy="28" r="23" fill="none" stroke="#FFB547" strokeWidth="6" strokeLinecap="round" strokeDasharray={`${(goalShare * 144.5).toFixed(1)} 144.5`} transform="rotate(-90 28 28)" />
        </svg>
        <div>
          <div className="text-xl font-extrabold tabular-nums">{todaysCalls.length}/{dailyCallGoal}</div>
          <div className="text-xs text-[#A9B3C7]">calls today</div>
        </div>
      </div>
    </div>
  );

  if (!currentLead) {
    return (
      <div className="fixed inset-0 z-50 bg-[#0E1320] text-[#F2F4F8] flex flex-col items-center justify-center gap-4 p-6 text-center">
        <h2 className="text-4xl font-extrabold">Queue cleared</h2>
        {toast && <div role="status" className="text-sm text-[#5BD6A0] font-bold">{toast}</div>}
        {stats}
        <CallingSearch leads={allLeads} onPick={jumpTo} />
        {messagesFor && (
          <button type="button" onClick={openMessages} className="text-sm underline">
            Send the messages to the last lead
          </button>
        )}
        {currentIndex > 0 && (
          <button type="button" onClick={() => goTo(currentIndex - 1)} className="text-sm underline">
            Go back to the last lead
          </button>
        )}
        <Button variant="primary" onClick={onClose}>Return to My Day</Button>
      </div>
    );
  }

  const isAiBuilder =
    (currentLead.programName || '').toLowerCase().includes('builder') ||
    (currentLead.programName || '').toLowerCase().includes('workshop') ||
    currentLead.programId === 'workshop-3day';

  const isConverted =
    currentLead.crmStage === 'Converted' || currentLead.enrollmentStatus === 'Enrolled';

  const dueInfo = formatRelativeDue(currentLead.nextStepAt || currentLead.nextTask?.dueDateTime || currentLead.nextFollowUp);
  const firstName = currentLead.fullName.split(' ')[0];
  const stageNum = getJourneyStageNumber(currentLead);
  const clock = `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
  const phoneDigits = (currentLead.phone || '').replace(/\D/g, '');

  const handleSaved = (saved: CallOutcomeValue) => {
    setCallStartedAt(null);
    setOutcomes([]);
    goTo(currentIndex + 1, `${firstName} saved.`);
    // A connected call has messages to send, so offer the way back to them
    if (isConnectedOutcome(saved) && !isExitOutcome(saved)) setMessagesFor(saved);
  };


  // Save Qualification custom fields & scoring cleanly without duplicating call logging
  const handleSaveQualificationAnswers = () => {
    if (!currentLead) return;
    const updatedCustom = { ...(currentLead.customFields || {}), ...qualAnswers };
    let newTemp = (currentLead as any).temperature || (currentLead as any).leadTemperature || 'Warm';
    if (!currentLead.temperatureLocked && scoringRules && scoringRules.length > 0) {
      const scored = evaluateScoringRules({ ...currentLead, customFields: updatedCustom }, scoringRules);
      if (scored) newTemp = scored;
    }

    updateLead(currentLead.id, {
      customFields: updatedCustom,
      temperature: newTemp,
      leadTemperature: newTemp
    });
    setQualSaved(true);
    setTimeout(() => setQualSaved(false), 2000);
  };

  const handleOpenAiPmUpsell = () => {
    const upsellLead = {
      ...currentLead,
      id: `upsell-${Date.now()}-${currentLead.id}`,
      fullName: `${currentLead.fullName} (AI-PM Upsell)`,
      programId: 'ai-pm',
      programName: 'AI Native PM Program',
      crmStage: 'Interested',
      source: 'AI Builder Alumni Upsell',
      metaCampaign: 'Workshop_Graduate_Upsell',
      leadTemperature: 'Hot',
      comments: `[Automated Upsell Trigger] Completed AI Native Builder Program (₹6,999). ₹6,999 fee credited toward AI-PM (₹68,999).`,
      nextTask: {
        id: `task-upsell-${Date.now()}`,
        leadId: `upsell-${Date.now()}-${currentLead.id}`,
        owner: currentLead.assignedSalesperson || currentUser?.name || 'Sales Rep',
        taskType: 'Call',
        dueDateTime: new Date(Date.now() + 86400000).toISOString().substring(0, 16).replace('T', ' '),
        priority: 'Critical',
        completionStatus: 'Pending',
        notes: 'Post-workshop AI-PM upgrade call. Offer ₹6,999 tuition credit toward AI-PM (₹68,999).'
      },
      activities: [
        {
          id: `act-upsell-${Date.now()}`,
          leadId: `upsell-${Date.now()}-${currentLead.id}`,
          activityType: 'Stage Change',
          outcome: 'AI-PM Upsell Deal Created',
          notes: 'AI Builder Program completed. System opened new AI-PM flagship opportunity.',
          performedBy: currentUser?.name || 'System',
          timestamp: new Date().toISOString()
        }
      ],
      dateCaptured: new Date().toISOString(),
      amountPaid: 0,
      paymentStatus: 'Unpaid',
      enrollmentStatus: 'Not Enrolled'
    };

    addLead(upsellLead as any);
    alert(`AI-PM Upsell Opportunity created for ${currentLead.fullName}!`);
  };

  const handleConfirmLost = (reason: string, notes?: string) => {
    updateLead(currentLead.id, {
      crmStage: 'Lost',
      objection: reason,
      exitReason: reason,
      exitNote: notes || '',
      exitedAt: new Date().toISOString(),
      nextStep: undefined,
      nextStepAt: undefined,
      nextStepType: undefined,
      nextTask: undefined,
      nextFollowUp: '',
      comments:
        (currentLead.comments ? `${currentLead.comments}\n` : '') +
        `[Lost Reason: ${reason}] ${notes || ''}`
    });
    setIsLostModalOpen(false);
    handleNextLead();
  };

  return (
    <div ref={overlayRef} tabIndex={-1} className="fixed inset-0 z-50 overflow-y-auto outline-none bg-[#0E1320] text-[#F2F4F8]">
      <div className="min-h-full p-4 md:p-6 flex flex-col gap-4 max-w-[1500px] mx-auto">
        <header className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <div className="text-lg font-extrabold">Calling Mode</div>
            <div className="text-xs text-[#A9B3C7]">Keys 1–9 pick the outcome · Enter saves · N skips · Esc leaves</div>
          </div>
          <CallingSearch leads={allLeads} onPick={jumpTo} />
          <div className="flex items-center gap-2">
            <button type="button" aria-label="Previous lead" onClick={() => goTo(currentIndex - 1)} disabled={currentIndex === 0} className="p-2 rounded-lg hover:bg-[#171E2F] disabled:opacity-30">
              <ChevronLeft className="w-4 h-4" />
            </button>
            <progress aria-label="Queue progress" max={fixedQueue.length} value={currentIndex} className="w-40 h-2 accent-[#5BD6A0]" />
            <span className="text-xs text-[#A9B3C7] tabular-nums">Lead {currentIndex + 1} of {fixedQueue.length}</span>
            <button type="button" aria-label="Skip to next lead" onClick={handleNextLead} className="p-2 rounded-lg hover:bg-[#171E2F]">
              <ChevronRight className="w-4 h-4" />
            </button>
          </div>
          <div className="flex items-center gap-4">
            {stats}
            <button type="button" aria-label="Exit Calling Mode" onClick={onClose} className="p-2 rounded-lg hover:bg-[#171E2F]">
              <X className="w-5 h-5" />
            </button>
          </div>
        </header>

        {toast && (
          <div role="status" className="self-center flex items-center gap-3 px-5 py-2 rounded-full bg-[#5BD6A0] text-[#0E1320] text-sm font-extrabold">
            {toast}
            {messagesFor && (
              <button type="button" onClick={openMessages} className="underline">Send the messages</button>
            )}
            <button type="button" onClick={() => goTo(currentIndex - 1)} className="underline">Go back</button>
          </div>
        )}

        <main key={currentLead.id} className="grid gap-4 items-start lg:grid-cols-[minmax(0,3fr)_minmax(0,5fr)_minmax(0,4fr)] animate-in slide-in-from-right-8 fade-in duration-300 motion-reduce:animate-none">
          <section className="rounded-2xl bg-[#171E2F] p-5 space-y-4">
            <div className="inline-block px-3 py-1 rounded-full text-xs font-bold text-[#0E1320]" style={{ background: dueInfo.isOverdue ? '#FF9C9C' : '#FFB547' }}>
              {dueInfo.isOverdue ? `Overdue · ${dueInfo.text}` : dueInfo.text || 'In your queue'}
            </div>
            <div>
              <h2 className="text-3xl font-extrabold leading-tight break-words">{currentLead.fullName}</h2>
              <div className="text-sm text-[#A9B3C7]">
                {[currentLead.currentRole, currentLead.currentCompany].filter(Boolean).join(' · ') || currentLead.programName}
              </div>
            </div>
            <div className="text-sm">
              <div className="text-lg font-bold tabular-nums">{formatPhoneNumber(currentLead.phone)}</div>
              <div className="text-[#A9B3C7] break-all">{currentLead.email || '—'}</div>
            </div>
            <a
              href={`tel:${currentLead.phone}`}
              onClick={() => { setSeconds(0); setCallStartedAt(Date.now()); }}
              className="h-14 flex items-center justify-center gap-2 rounded-xl text-base font-extrabold text-[#0E1320]"
              style={{ background: callStartedAt === null ? '#5BD6A0' : '#FF9C9C' }}
            >
              <Phone className="w-5 h-5" />
              {callStartedAt === null ? `Call ${firstName}` : `On call ${clock}`}
            </a>
            <a
              href={`https://wa.me/${phoneDigits}?text=Hi%20${encodeURIComponent(firstName)},%20reaching%20out%20from%20AIValytics.`}
              target="_blank"
              rel="noreferrer"
              className="h-10 flex items-center justify-center gap-2 rounded-xl border border-[#3A4668] text-sm font-semibold"
            >
              <MessageSquare className="w-4 h-4 text-[#5BD6A0]" /> WhatsApp
            </a>
            <div className="space-y-2">
              <div className="text-sm font-bold">10-day journey · Day {Math.max(1, getDaysInFunnel(currentLead))}</div>
              <ol className="space-y-2">
                {JOURNEY_STAGES.map((st) => (
                  <li key={st.step} className="flex items-center gap-3 text-sm">
                    <span
                      className="w-3.5 h-3.5 rounded-full border-[3px] shrink-0"
                      style={{
                        borderColor: st.step < stageNum ? '#5BD6A0' : st.step === stageNum ? '#FFB547' : '#3A4668',
                        background: st.step < stageNum ? '#5BD6A0' : 'transparent'
                      }}
                    />
                    <span className={st.step === stageNum ? 'font-extrabold' : 'text-[#A9B3C7]'}>{st.label}</span>
                  </li>
                ))}
              </ol>
            </div>
            <div className="flex flex-col items-start gap-2 text-xs">
              {onOpenSidePanel && (
                <button type="button" onClick={() => onOpenSidePanel(currentLead)} className="text-[#FFB547] font-semibold hover:underline">
                  Full history and notes →
                </button>
              )}
              <button type="button" onClick={() => setIsLostModalOpen(true)} className="text-[#FF9C9C] hover:underline">
                Mark Lost / Disqualified…
              </button>
            </div>
          </section>

          <section className="space-y-3 min-w-0">
            <div className="rounded-2xl bg-[#F6F3EC] text-[#141A29] p-6 space-y-4">
              <div className="text-sm font-extrabold text-[#7A4A00]">Say this now · {JOURNEY_STAGES[stageNum - 1].label}</div>
              {!isAiBuilder && (
                <>
                  <p className="text-2xl font-semibold leading-snug">{OPENERS[stageNum](firstName)}</p>
                  <ul className="space-y-2">
                    {STAGE_GUIDANCE[stageNum].map((line) => (
                      <li key={line} className="rounded-xl bg-white px-4 py-3 text-base">{line}</li>
                    ))}
                  </ul>
                </>
              )}
              {isAiBuilder && <p className="text-xl font-semibold">Hi {firstName}, shall I send you the workshop details?</p>}
            </div>
            <div className="text-[#1F1F1D] space-y-3">
              <LeadRemarks key={currentLead.id} lead={currentLead} />
              {/* AI BUILDER OPTIONS (Shown only for Builder leads; AI-PM uses 10-Day Lead Journey above) */}
              {isAiBuilder && (
                <div className="border border-[#E6E6E3] rounded-[8px] p-3.5 bg-white text-xs space-y-2.5">
                  <div className="flex items-center justify-between border-b border-[#E6E6E3] pb-1.5">
                    <div className="flex items-center gap-1.5 font-semibold text-[#1F1F1D]">
                      <Sparkles className="w-3.5 h-3.5 text-[#3B4BDB]" />
                      <span>AI Builder Sales Track (₹6,999)</span>
                    </div>
                    <span className="text-[11px] font-medium text-[#17673A]">
                      {isConverted ? 'Enrolled ✅' : 'Active Track'}
                    </span>
                  </div>

                  {!isConverted ? (
                    <div className="grid grid-cols-2 gap-2">
                      <a
                        href={`https://wa.me/${(currentLead.phone || '').replace(/\D/g, '')}?text=${encodeURIComponent(
                          getWebinarInviteWhatsApp(currentLead.fullName)
                        )}`}
                        target="_blank"
                        rel="noreferrer"
                        onClick={() => updateLeadStage(currentLead.id, 'Demo Session Scheduled')}
                        className="p-2 border border-[#E6E6E3] hover:bg-[#F3F4F6] rounded-[6px] text-left block"
                      >
                        <div className="font-semibold text-[#3B4BDB]">1. Webinar Pass</div>
                        <div className="text-[10px] text-[#6B6B66]">Send free masterclass link</div>
                      </a>

                      <a
                        href={`https://wa.me/${(currentLead.phone || '').replace(/\D/g, '')}?text=${encodeURIComponent(
                          getWorkshopDirectSaleWhatsApp(currentLead.fullName)
                        )}`}
                        target="_blank"
                        rel="noreferrer"
                        className="p-2 bg-[#DDF4E4] hover:bg-[#DDF4E4]/80 text-[#17673A] rounded-[6px] text-left block font-medium"
                      >
                        <div className="font-semibold">2. Sell on Call</div>
                        <div className="text-[10px]">Send ₹6,999 checkout link</div>
                      </a>

                      <a
                        href={`https://wa.me/${(currentLead.phone || '').replace(/\D/g, '')}?text=${encodeURIComponent(
                          getWebinarNoShowReplayWhatsApp(currentLead.fullName)
                        )}`}
                        target="_blank"
                        rel="noreferrer"
                        className="p-2 border border-[#E6E6E3] hover:bg-[#F3F4F6] rounded-[6px] text-left block col-span-2"
                      >
                        <div className="font-semibold text-[#8A4B00]">3. No-Show Replay (2nd Chance)</div>
                        <div className="text-[10px] text-[#6B6B66]">Send replay access + upcoming pass</div>
                      </a>
                    </div>
                  ) : (
                    <div className="p-2.5 bg-[#DDF4E4] border border-[#17673A]/20 rounded-[6px] space-y-1.5">
                      <div className="font-semibold text-[#17673A] flex items-center justify-between">
                        <span>AI Builder Enrolled ✅</span>
                        <span>₹6,999</span>
                      </div>
                      <Button
                        variant="primary"
                        size="sm"
                        onClick={handleOpenAiPmUpsell}
                        className="w-full bg-[#17673A] hover:bg-[#13532e] text-xs h-8"
                      >
                        Trigger AI-PM Upsell Opportunity
                      </Button>
                    </div>
                  )}
                </div>
              )}

            </div>
            <details className="rounded-xl bg-white text-[#1F1F1D] p-3 text-xs">
              <summary className="cursor-pointer font-semibold">Journey tools and qualification questions</summary>
              <div className="pt-3 space-y-3">
                <LeadJourneySection lead={currentLead} />
              {/* Step 2C: Custom Call Qualification Q&A (when questions exist) */}
              {((questionBank || []).filter(q => q.programScope === 'All' || q.programScope === (isAiBuilder ? 'AI Builder' : 'AI-PM'))).length > 0 && (
                <div className="border border-[#E6E6E3] rounded-[8px] p-3.5 bg-white text-xs space-y-2.5">
                  <div className="flex items-center justify-between border-b border-[#E6E6E3] pb-1.5">
                    <span className="font-semibold text-[#1F1F1D]">Call Qualification Fields</span>
                    {qualSaved ? (
                      <span className="text-[11px] font-medium text-[#17673A]">Saved ✓</span>
                    ) : (
                      <button
                        type="button"
                        onClick={handleSaveQualificationAnswers}
                        className="text-[11px] font-semibold text-[#3B4BDB] hover:underline cursor-pointer"
                      >
                        Save Answers
                      </button>
                    )}
                  </div>
                  <div className="space-y-2 max-h-40 overflow-y-auto pr-1">
                    {questionBank
                      .filter(q => q.programScope === 'All' || q.programScope === (isAiBuilder ? 'AI Builder' : 'AI-PM'))
                      .map((q) => {
                        const k = q.customFieldKey || q.questionKey;
                        const val = qualAnswers[k];
                        const isReq = q.requiredBeforePaymentLink || q.requiredBeforePayment;
                        return (
                          <div key={q.id} className="space-y-1">
                            <label className="text-[10px] font-medium text-[#6B6B66] block">
                              {q.questionText} {isReq && <span className="text-[#B42318]">*</span>}
                            </label>
                            {q.options && q.options.length > 0 ? (
                              <div className="flex flex-wrap gap-1">
                                {q.options.map((opt) => {
                                  const isSelected = val === opt;
                                  return (
                                    <button
                                      key={opt}
                                      type="button"
                                      onClick={() =>
                                        setQualAnswers((prev) => ({ ...prev, [k]: opt }))
                                      }
                                      className={`px-2 py-0.5 rounded text-[10px] font-medium transition-colors border ${
                                        isSelected
                                          ? 'bg-[#EEF0FD] border-[#3B4BDB] text-[#3B4BDB]'
                                          : 'bg-white border-[#E6E6E3] text-[#1F1F1D] hover:bg-[#F3F4F6]'
                                      }`}
                                    >
                                      {opt}
                                    </button>
                                  );
                                })}
                              </div>
                            ) : (
                              <input
                                type="text"
                                value={val || ''}
                                onChange={(e) =>
                                  setQualAnswers((prev) => ({ ...prev, [k]: e.target.value }))
                                }
                                placeholder="Type answer..."
                                className="w-full h-7 px-2 bg-white border border-[#E6E6E3] rounded-[4px] text-[11px] outline-none"
                              />
                            )}
                          </div>
                        );
                      })}
                  </div>
                </div>
              )}

              </div>
            </details>
          </section>

          <section ref={logRef} className="rounded-2xl bg-white text-[#1F1F1D] p-4 space-y-3 min-w-0">
            {savedOutcome ? (
              <>
                <div role="status" className="text-base font-extrabold text-[#17673A]">{isAiBuilder ? 'Call saved.' : 'Call saved. Send the messages, then move on.'}</div>
                <AfterCallMessages lead={currentLead} />
                <Button type="button" variant="primary" onClick={handleNextLead} className="w-full">Next lead (N)</Button>
              </>
            ) : (
              <>
                <div className="text-base font-extrabold">What happened? <span className="text-xs font-medium text-[#6B6B66]">Pick all that apply</span></div>
                <div className="grid grid-cols-2 gap-1.5">
                  {CALL_OUTCOMES.map((o, i) => (
                    <button
                      key={o.value}
                      type="button"
                      aria-pressed={outcomes.includes(o.value)}
                      // A mouse click must not take focus, or Enter would press this again instead of saving
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={() => setOutcomes((prev) => toggleOutcome(prev, o.value))}
                      className={`min-h-11 flex items-center gap-2 px-2 py-1 rounded-lg border-2 text-left text-xs font-semibold ${
                        outcomes.includes(o.value) ? 'border-[#B77400] bg-[#FFF3DC]' : 'border-[#E6E6E3] hover:border-[#B77400]'
                      }`}
                    >
                      <span className="w-5 h-5 shrink-0 rounded bg-[#171E2F] text-white flex items-center justify-center">{i + 1}</span>
                      {o.label}
                    </button>
                  ))}
                </div>
                <CallLogForm key={currentLead.id} lead={currentLead} outcome={outcome} also={outcomes.filter((o) => o !== outcome)} onClose={() => setOutcomes([])} onSaved={handleSaved} />
              </>
            )}
            <div className="flex items-center gap-1.5 text-[11px] text-[#6B6B66]">
              <Sparkles className="w-3 h-3" /> Saving opens the next lead straight away.
            </div>
          </section>
        </main>
      </div>

      <LostReasonModal
        isOpen={isLostModalOpen}
        leadName={currentLead.fullName}
        onClose={() => setIsLostModalOpen(false)}
        onConfirm={handleConfirmLost}
      />
    </div>
  );
};
