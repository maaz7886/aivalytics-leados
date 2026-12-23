// src/components/LostReasonModal.tsx
import React, { useEffect, useState } from 'react';
import { Button } from './ui/Button';
import { X, AlertTriangle, Archive } from 'lucide-react';
import { DISQUALIFIED_REASONS, NURTURE_REASONS } from '../utils/leadJourney';

export type ExitMode = 'Disqualified' | 'Nurture';

interface ExitReasonModalProps {
  isOpen: boolean;
  mode?: ExitMode;
  leadName?: string;
  defaultReason?: string;
  onClose: () => void;
  onConfirm: (reason: string, notes?: string, revisitDate?: string) => void;
}

export const ExitReasonModal: React.FC<ExitReasonModalProps> = ({
  isOpen,
  mode = 'Disqualified',
  leadName,
  defaultReason,
  onClose,
  onConfirm
}) => {
  const reasons = mode === 'Nurture' ? NURTURE_REASONS : DISQUALIFIED_REASONS;
  const [reason, setReason] = useState<string>(defaultReason || reasons[0]);
  const [notes, setNotes] = useState('');
  const [revisitDate, setRevisitDate] = useState(() => {
    const d = new Date(Date.now() + 45 * 86400000);
    return d.toISOString().substring(0, 10);
  });

  useEffect(() => {
    if (!isOpen) return;
    setReason(defaultReason || reasons[0]);
    setNotes('');
    const d = new Date(Date.now() + 45 * 86400000);
    setRevisitDate(d.toISOString().substring(0, 10));
  }, [isOpen, mode, defaultReason, reasons]);

  if (!isOpen) return null;

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!reason) return;
    onConfirm(reason, notes, mode === 'Nurture' ? revisitDate : undefined);
    onClose();
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/30 backdrop-blur-[1px] p-4 animate-in fade-in duration-150">
      <div className="w-full max-w-[440px] bg-white border border-[#E6E6E3] rounded-[8px] shadow-xl p-5 text-[#1F1F1D] space-y-4">
        <div className="flex items-center justify-between border-b border-[#E6E6E3] pb-3">
          <div
            className={`flex items-center gap-2 font-semibold text-sm ${
              mode === 'Nurture' ? 'text-[#3B4BDB]' : 'text-[#8E2424]'
            }`}
          >
            {mode === 'Nurture' ? (
              <Archive className="w-4 h-4 shrink-0" />
            ) : (
              <AlertTriangle className="w-4 h-4 shrink-0" />
            )}
            <span>
              {mode === 'Nurture' ? 'Move Lead to Nurture' : 'Disqualify Lead (Not a Fit)'}
            </span>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="text-[#6B6B66] hover:text-[#1F1F1D] p-1 rounded cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <p className="text-xs text-[#6B6B66]">
          {mode === 'Nurture'
            ? `Moving ${leadName || 'this lead'} to Nurture removes them from active calling queues and schedules a revisit.`
            : `Please select why ${leadName || 'this lead'} is being marked Disqualified. A reason is required.`}
        </p>

        <form onSubmit={handleSubmit} className="space-y-3 text-xs">
          <div>
            <label className="text-[11px] font-medium text-[#1F1F1D] block mb-1">
              {mode === 'Nurture' ? 'Nurture Reason *' : 'Disqualification Reason *'}
            </label>
            <select
              required
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              className="w-full h-8 px-2 bg-white border border-[#E6E6E3] rounded-[6px] text-xs outline-none focus:border-[#3B4BDB]"
            >
              {reasons.map((r) => (
                <option key={r} value={r}>
                  {r}
                </option>
              ))}
            </select>
          </div>

          {mode === 'Nurture' && (
            <div>
              <label className="text-[11px] font-medium text-[#1F1F1D] block mb-1">
                Revisit Date (30–60 days) *
              </label>
              <input
                type="date"
                required
                value={revisitDate}
                onChange={(e) => setRevisitDate(e.target.value)}
                className="w-full h-8 px-2 bg-white border border-[#E6E6E3] rounded-[6px] text-xs outline-none focus:border-[#3B4BDB]"
              />
            </div>
          )}

          <div>
            <label className="text-[11px] font-medium text-[#1F1F1D] block mb-1">
              Exit Note (optional)
            </label>
            <textarea
              rows={2}
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder="Brief context for future reference..."
              className="w-full p-2 bg-white border border-[#E6E6E3] rounded-[6px] text-xs resize-none outline-none focus:border-[#3B4BDB]"
            />
          </div>

          <div className="flex justify-end gap-2 pt-2 border-t border-[#E6E6E3]">
            <Button type="button" variant="ghost" size="sm" onClick={onClose}>
              Cancel
            </Button>
            <Button
              type="submit"
              variant={mode === 'Nurture' ? 'primary' : 'danger'}
              size="sm"
            >
              {mode === 'Nurture' ? 'Confirm Nurture' : 'Confirm Disqualified'}
            </Button>
          </div>
        </form>
      </div>
    </div>
  );
};

// Backward-compatible alias
export const LostReasonModal: React.FC<{
  isOpen: boolean;
  leadName?: string;
  onClose: () => void;
  onConfirm: (reason: string, notes?: string) => void;
}> = (props) => <ExitReasonModal {...props} mode="Disqualified" />;
