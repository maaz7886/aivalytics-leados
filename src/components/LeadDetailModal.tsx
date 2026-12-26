// src/components/LeadDetailModal.tsx
import React, { useState } from 'react';
import type { Lead, Stage } from '../types';
import { useApp } from '../context/AppContext';
import {
  WORKSHOP_DIRECT_SALE_SCRIPT,
  FREE_WEBINAR_FALLBACK_SCRIPT,
  AI_PM_PROGRAM_SCRIPT
} from '../utils/offeringTemplates';
import LeadTimeline from './LeadTimeline';
import { LeadJourneySection } from './LeadJourneySection';
import { LeadRemarks } from './LeadRemarks';
import { getDaysInFunnel, getLimitState } from '../utils/leadJourney';
import {
  Phone,
  MessageSquare,
  X
} from 'lucide-react';

interface LeadDetailModalProps {
  lead: Lead | null;
  isOpen: boolean;
  onClose: () => void;
  onStageChange?: (newStage: Stage) => void;
  onDelete?: (leadId: string) => void;
  initialPathway?: 'none' | 'mentor' | 'demo' | 'sale';
}

function formatDateTime(dateStr?: string): string {
  if (!dateStr) return 'N/A';
  try {
    const d = new Date(dateStr);
    if (!isNaN(d.getTime())) {
      return d.toLocaleDateString('en-IN', {
        day: 'numeric',
        month: 'short',
        year: 'numeric',
        hour: '2-digit',
        minute: '2-digit'
      });
    }
  } catch {}
  return String(dateStr);
}

const CRM_STAGES: Stage[] = [
  'New Lead',
  'Contacting',
  'Qualified',
  'Pitched',
  'Follow-Up 1',
  'Follow-Up 2',
  'Follow-Up 3',
  'Converted',
  'Unqualified',
  'Nurture'
];

export default function LeadDetailModal({
  lead,
  isOpen,
  onClose,
  onStageChange,
  onDelete
}: LeadDetailModalProps) {
  const {
    updateLeadStage,
    addCallNote,
    deleteLead,
    logTimelineEvent,
    salespeople = [],
    assignLead
  } = useApp();

  const [callNoteText, setCallNoteText] = useState('');
  const [toastAlert, setToastAlert] = useState<string | null>(null);
  const [showDeleteConfirm, setShowDeleteConfirm] = useState(false);

  // Script reference drawer
  const [showScriptDrawer, setShowScriptDrawer] = useState(false);
  const [scriptTab, setScriptTab] = useState<'aipm' | 'workshop' | 'webinar'>(() => {
    if (lead?.programId === 'workshop-3day' || lead?.programName?.includes('Workshop') || lead?.programName?.includes('Builder')) {
      return 'workshop';
    }
    return 'aipm';
  });

  if (!isOpen || !lead) return null;

  const showNotification = (msg: string) => {
    setToastAlert(msg);
    setTimeout(() => setToastAlert(null), 3000);
  };

  const cleanPhone = (lead.phone || '').replace(/\D/g, '');
  const whatsAppPhone = cleanPhone.startsWith('91') ? cleanPhone : '91' + cleanPhone;
  const defaultWhatsAppUrl = `https://wa.me/${whatsAppPhone}?text=${encodeURIComponent(
    `Hi ${lead.fullName.split(' ')[0]}, this is regarding your application for ${lead.programName || 'Aivalytics AI'}.`
  )}`;

  const limits = getLimitState(lead);

  const handleStageChange = (newStage: Stage) => {
    updateLeadStage(lead.id, newStage);
    if (onStageChange) onStageChange(newStage);
    showNotification(`Stage changed to "${newStage}"`);
  };

  const handleAddNote = (e: React.FormEvent) => {
    e.preventDefault();
    if (!callNoteText.trim()) return;
    addCallNote(lead.id, callNoteText.trim());
    logTimelineEvent(lead.id, 'note_added', 'Call/Lead Note Added', callNoteText.trim());
    setCallNoteText('');
    showNotification('Note added to history');
  };

  return (
    <div 
      className="fixed inset-0 z-50 bg-black/50 backdrop-blur-xs flex items-center justify-center p-3 sm:p-5"
      onClick={onClose}
    >
      <div 
        className="bg-white dark:bg-gray-900 border border-gray-200 dark:border-gray-800 rounded-2xl w-full max-w-4xl shadow-xl flex flex-col max-h-[90vh] overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Top Notification Toast */}
        {toastAlert && (
          <div className="bg-emerald-800 text-white text-xs font-semibold px-4 py-2 flex items-center justify-between">
            <span>{toastAlert}</span>
            <button onClick={() => setToastAlert(null)} className="text-white/80 hover:text-white">✕</button>
          </div>
        )}

        {/* 1. MINIMAL HEADER */}
        <div className="px-6 py-4 border-b border-gray-100 dark:border-gray-800 flex flex-col sm:flex-row sm:items-center justify-between gap-3 bg-gray-50/50 dark:bg-gray-850">
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-10 h-10 rounded-xl bg-[#133926] text-white font-bold text-lg flex items-center justify-center shrink-0">
              {lead.fullName.charAt(0).toUpperCase()}
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-2 flex-wrap">
                <h2 className="text-lg font-bold text-gray-900 dark:text-gray-100 truncate">
                  {lead.fullName}
                </h2>
                <span className="text-[11px] font-semibold text-gray-500 bg-gray-200/70 dark:bg-gray-700 px-2 py-0.5 rounded-md truncate max-w-[200px]">
                  {lead.programName || 'AI Cohort'}
                </span>
              </div>
              <p className="text-xs text-gray-500 mt-0.5">
                {lead.currentRole || 'Candidate'} • {lead.yearsOfExperience || lead.experience || '3+'}y exp
              </p>
            </div>
          </div>

          {/* Quick Actions & Close */}
          <div className="flex items-center gap-2 shrink-0 self-end sm:self-auto">
            {lead.phone && (
              <>
                <a
                  href={`tel:${lead.phone}`}
                  onClick={() => showNotification(`Dialing ${lead.fullName} — log outcome in Lead Journey below.`)}
                  className="px-3 py-1.5 bg-emerald-600 hover:bg-emerald-700 text-white rounded-lg text-xs font-bold flex items-center gap-1.5 transition-colors cursor-pointer"
                  title="Open phone call dialer"
                >
                  <Phone className="w-3 h-3" /> Call
                </a>
                <a
                  href={defaultWhatsAppUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="px-3 py-1.5 bg-gray-100 hover:bg-gray-200 dark:bg-gray-800 dark:hover:bg-gray-700 text-gray-700 dark:text-gray-200 rounded-lg text-xs font-bold flex items-center gap-1.5 transition-colors cursor-pointer"
                >
                  <MessageSquare className="w-3 h-3" /> WhatsApp
                </a>
              </>
            )}
            <button
              onClick={onClose}
              className="w-8 h-8 rounded-lg text-gray-400 hover:text-gray-600 dark:hover:text-gray-200 hover:bg-gray-100 dark:hover:bg-gray-800 flex items-center justify-center font-bold text-sm cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* 10-Day Journey Summary Strip */}
        <div className="px-6 py-2 bg-emerald-50/60 dark:bg-emerald-950/30 border-b border-emerald-100 dark:border-emerald-900/40 flex items-center justify-between text-xs text-emerald-900 dark:text-emerald-200 flex-wrap gap-2">
          <div className="flex items-center gap-3 flex-wrap">
            <span className="font-semibold">
              📅 Day {getDaysInFunnel(lead)} of 10 in Funnel
            </span>
            <span className="text-gray-300 dark:text-gray-600">•</span>
            <span>
              Stage 1 Contact: <strong>{limits.calls}/{limits.maxCalls} calls</strong> • <strong>{limits.whatsapps}/{limits.maxWhatsapps} WA</strong>
            </span>
            <span className="text-gray-300 dark:text-gray-600">•</span>
            <span>
              Follow-ups: <strong>{limits.followups}/{limits.maxFollowups}</strong>
            </span>
          </div>
        </div>

        {/* 2. MAIN 2-COLUMN MINIMAL BODY */}
        <div className="flex-1 overflow-y-auto p-6 grid grid-cols-1 md:grid-cols-12 gap-6">
          {/* LEFT COLUMN: Clean Lead Overview (5 cols) */}
          <div className="md:col-span-5 space-y-4">
            {/* Status & Assigned Rep */}
            <div className="p-4 rounded-xl border border-gray-200/80 dark:border-gray-800 bg-gray-50/40 dark:bg-gray-850 space-y-3">
              <div>
                <label className="text-[11px] font-bold text-gray-500 uppercase tracking-wider block mb-1">
                  Current Status
                </label>
                <select
                  value={lead.crmStage}
                  onChange={(e) => handleStageChange(e.target.value as Stage)}
                  className="w-full px-3 py-1.5 text-xs font-bold rounded-lg bg-white dark:bg-gray-800 border border-gray-300 dark:border-gray-700 text-gray-900 dark:text-gray-100"
                >
                  {CRM_STAGES.map((st) => (
                    <option key={st} value={st}>
                      {st}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="text-[11px] font-bold text-gray-500 uppercase tracking-wider block mb-1">
                  Assigned Salesperson
                </label>
                <select
                  value={lead.assignedSalesperson || 'Yameen'}
                  onChange={(e) => {
                    assignLead(lead.id, e.target.value);
                    showNotification(`Assigned to ${e.target.value}`);
                  }}
                  className="w-full px-3 py-1.5 text-xs font-semibold rounded-lg bg-white dark:bg-gray-800 border border-gray-300 dark:border-gray-700 text-gray-900 dark:text-gray-100"
                >
                  {salespeople.map((s) => (
                    <option key={s.id} value={s.name}>
                      {s.name} ({s.title})
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <LeadJourneySection lead={lead} />

            {/* Ingestion & Qualification Details */}
            <div className="p-4 rounded-xl border border-gray-200/80 dark:border-gray-800 bg-white dark:bg-gray-900 space-y-2.5 text-xs">
              <h3 className="font-bold text-xs text-gray-900 dark:text-gray-100 border-b border-gray-100 dark:border-gray-800 pb-1.5">
                Qualification Context
              </h3>

              <div className="grid grid-cols-2 gap-2 text-gray-600 dark:text-gray-400">
                <div>
                  <span className="text-[10px] uppercase text-gray-400 font-bold block">Mobile</span>
                  <span className="font-semibold text-gray-900 dark:text-gray-100">{lead.phone || 'N/A'}</span>
                </div>
                <div>
                  <span className="text-[10px] uppercase text-gray-400 font-bold block">Email</span>
                  <span className="font-semibold text-gray-900 dark:text-gray-100 truncate block">{lead.email || 'N/A'}</span>
                </div>
                <div>
                  <span className="text-[10px] uppercase text-gray-400 font-bold block">Experience</span>
                  <span className="font-semibold text-gray-900 dark:text-gray-100">{lead.yearsOfExperience || lead.experience || 'N/A'}</span>
                </div>
                <div>
                  <span className="text-[10px] uppercase text-gray-400 font-bold block">Location</span>
                  <span className="font-semibold text-gray-900 dark:text-gray-100">{lead.city || 'India'}</span>
                </div>
              </div>

              {(lead.primaryGoal || lead.goal) && (
                <div className="pt-1">
                  <span className="text-[10px] uppercase text-gray-400 font-bold block">Primary Goal</span>
                  <p className="font-semibold text-emerald-800 dark:text-emerald-300">
                    🎯 {String(lead.primaryGoal || lead.goal).replace(/_/g, ' ')}
                  </p>
                </div>
              )}

              {(lead.objection || lead.blocker || lead.mainChallenge) && (
                <div className="pt-1">
                  <span className="text-[10px] uppercase text-gray-400 font-bold block">Challenge / Budget Objection</span>
                  <p className="font-medium text-amber-800 dark:text-amber-300 bg-amber-50 dark:bg-amber-950/40 px-2 py-1 rounded text-[11px] border border-amber-200 dark:border-amber-900">
                    ⚠️ {String(lead.objection || lead.blocker || lead.mainChallenge).replace(/_/g, ' ')}
                  </p>
                </div>
              )}

              {lead.preferredContactTime && (
                <div className="pt-1">
                  <span className="text-[10px] uppercase text-gray-400 font-bold block">Preferred Call Time</span>
                  <span className="font-semibold text-gray-800 dark:text-gray-200">
                    ⏰ {lead.preferredContactTime.replace(/_/g, ' ')}
                  </span>
                </div>
              )}

              <div className="pt-1 text-[11px] text-gray-400">
                Captured: {formatDateTime(lead.dateCaptured)} • Source: {lead.source || 'Meta Ads'}
              </div>
            </div>

            {/* Delete button (quiet) */}
            <div className="pt-1">
              {!showDeleteConfirm ? (
                <button
                  type="button"
                  onClick={() => setShowDeleteConfirm(true)}
                  className="text-xs text-gray-400 hover:text-red-600 transition-colors cursor-pointer"
                >
                  Delete this lead
                </button>
              ) : (
                <div className="flex items-center gap-2 text-xs">
                  <span className="text-red-600 font-bold">Permanently delete?</span>
                  <button
                    onClick={() => {
                      deleteLead(lead.id);
                      if (onDelete) onDelete(lead.id);
                      onClose();
                    }}
                    className="px-2 py-1 bg-red-600 text-white rounded font-bold"
                  >
                    Yes, Delete
                  </button>
                  <button
                    onClick={() => setShowDeleteConfirm(false)}
                    className="text-gray-500 hover:underline"
                  >
                    Cancel
                  </button>
                </div>
              )}
            </div>
          </div>

          {/* RIGHT COLUMN: Live Call Script Reference, Quick Note & Timeline (LeadJourneySection on left owns calls/stages) */}
          <div className="md:col-span-7 space-y-3.5">
            {/* Quick In-Call Script & Objection Guide Toggle */}
            <div className="border border-amber-200 dark:border-amber-800/80 bg-amber-50/60 dark:bg-amber-950/30 rounded-xl p-2.5 space-y-2 text-xs">
              <div className="flex justify-between items-center">
                <span className="text-[11px] font-semibold text-amber-900 dark:text-amber-200">
                  {scriptTab === 'aipm'
                    ? '🎓 AI-Native PM (₹68,999) · Stage 2 BANT → Stage 3 Pitch & Ask'
                    : scriptTab === 'workshop'
                    ? '⚡ AI Builder Workshop · Fri Eve (7-10 PM), Sat-Sun (10-6 PM)'
                    : '🎟️ Live AI Session Invite · Stage 4 Next Step'}
                </span>
                <button
                  type="button"
                  onClick={() => setShowScriptDrawer(!showScriptDrawer)}
                  className="text-amber-900 dark:text-amber-300 font-bold hover:underline flex items-center gap-1 cursor-pointer text-[11px]"
                >
                  <span>{showScriptDrawer ? '▲ Hide Pitch Scripts' : '▼ Live Call Script & Objections'}</span>
                </button>
              </div>

              {showScriptDrawer && (
                <div className="pt-2 border-t border-amber-200 dark:border-amber-800/80 space-y-2">
                  <div className="flex gap-1.5 text-[10px] font-bold">
                    <button
                      type="button"
                      onClick={() => setScriptTab('aipm')}
                      className={`px-2 py-0.5 rounded cursor-pointer ${
                        scriptTab === 'aipm' ? 'bg-amber-700 text-white' : 'bg-white dark:bg-gray-800 text-gray-700 dark:text-gray-300 border'
                      }`}
                    >
                      🎓 AI-PM Pitch (₹68,999)
                    </button>
                    <button
                      type="button"
                      onClick={() => setScriptTab('workshop')}
                      className={`px-2 py-0.5 rounded cursor-pointer ${
                        scriptTab === 'workshop' ? 'bg-amber-700 text-white' : 'bg-white dark:bg-gray-800 text-gray-700 dark:text-gray-300 border'
                      }`}
                    >
                      ⚡ AI Builder Handover
                    </button>
                    <button
                      type="button"
                      onClick={() => setScriptTab('webinar')}
                      className={`px-2 py-0.5 rounded cursor-pointer ${
                        scriptTab === 'webinar' ? 'bg-amber-700 text-white' : 'bg-white dark:bg-gray-800 text-gray-700 dark:text-gray-300 border'
                      }`}
                    >
                      🎟️ Live Session Script
                    </button>
                  </div>

                  {scriptTab === 'aipm' && (
                    <div className="space-y-1.5 text-[11px] text-gray-800 dark:text-gray-200 leading-relaxed bg-white/70 dark:bg-gray-900/60 p-2 rounded-lg border border-amber-200/60">
                      <p><strong>Curriculum Value:</strong> &quot;{AI_PM_PROGRAM_SCRIPT.valuePitch}&quot;</p>
                      <p className="p-1.5 bg-purple-50 dark:bg-purple-950/50 rounded font-semibold text-purple-900 dark:text-purple-200 border border-purple-200">
                        <strong>Stage 3 Ask / Stage 4 Maaz Call:</strong> &quot;{AI_PM_PROGRAM_SCRIPT.mentorPitch}&quot;
                      </p>
                    </div>
                  )}

                  {scriptTab === 'workshop' && (
                    <div className="space-y-1.5 text-[11px] text-gray-800 dark:text-gray-200 leading-relaxed bg-white/70 dark:bg-gray-900/60 p-2 rounded-lg border border-amber-200/60">
                      <p><strong>Opening Hook:</strong> &quot;{WORKSHOP_DIRECT_SALE_SCRIPT.hook.replace('[Name]', lead.fullName.split(' ')[0])}&quot;</p>
                      <p><strong>Value Pitch:</strong> &quot;{WORKSHOP_DIRECT_SALE_SCRIPT.valuePitch}&quot;</p>
                      <p className="p-1.5 bg-emerald-50 dark:bg-emerald-950/50 rounded font-semibold text-emerald-900 dark:text-emerald-200 border border-emerald-200">
                        <strong>In-Call Close:</strong> &quot;{WORKSHOP_DIRECT_SALE_SCRIPT.inCallClose}&quot;
                      </p>
                    </div>
                  )}

                  {scriptTab === 'webinar' && (
                    <div className="space-y-1.5 text-[11px] text-gray-800 dark:text-gray-200 leading-relaxed bg-white/70 dark:bg-gray-900/60 p-2 rounded-lg border border-amber-200/60">
                      <p><strong>Transition when not buying on call:</strong> &quot;{FREE_WEBINAR_FALLBACK_SCRIPT.transition}&quot;</p>
                      <p><strong>Session Agenda:</strong> &quot;{FREE_WEBINAR_FALLBACK_SCRIPT.pitch}&quot;</p>
                      <p className="p-1.5 bg-indigo-50 dark:bg-indigo-950/50 rounded font-semibold text-indigo-900 dark:text-indigo-200 border border-indigo-200">
                        <strong>Live Session Close:</strong> &quot;{FREE_WEBINAR_FALLBACK_SCRIPT.close}&quot;
                      </p>
                    </div>
                  )}
                </div>
              )}
            </div>

            <LeadRemarks key={lead.id} lead={lead} />

            {/* Quick Note Input */}
            <form onSubmit={handleAddNote} className="space-y-2">
              <div className="flex items-center gap-2">
                <input
                  type="text"
                  placeholder="Quick log a call note or discussion summary..."
                  value={callNoteText}
                  onChange={(e) => setCallNoteText(e.target.value)}
                  className="flex-1 px-3 py-2 bg-gray-50 dark:bg-gray-800 border border-gray-200 dark:border-gray-700 rounded-xl text-xs"
                />
                <button
                  type="submit"
                  className="px-4 py-2 bg-[#133926] text-white text-xs font-bold rounded-xl cursor-pointer hover:bg-[#1a4a33] shrink-0"
                >
                  Save Note
                </button>
              </div>
            </form>

            {/* Lead Timeline History Stream */}
            <div className="space-y-2 pt-2 border-t border-gray-100 dark:border-gray-800">
              <h4 className="text-[11px] font-bold text-gray-400 uppercase tracking-wider flex items-center justify-between">
                <span>Timeline Audit & Event History</span>
                <span className="text-emerald-600 font-semibold text-[10px]">Auto-Synced</span>
              </h4>

              <div className="max-h-96 overflow-y-auto pr-1">
                <LeadTimeline lead={lead} />
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
