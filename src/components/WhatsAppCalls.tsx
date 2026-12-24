// src/components/WhatsAppCalls.tsx
// Admin-only list of calls and blocked times. Changes go through the existing /api/whatsapp-send actions.

import React, { useEffect, useState } from 'react';
import { fetchWhatsAppCalls, formatIstSlot, postWhatsAppAction } from '../services/whatsappService';
import { buildCallLists, istInputToIso, type CallRow } from '../services/whatsappAdmin';
import { AlertTriangle, Check } from 'lucide-react';

const BUTTON =
  'px-2.5 py-1.5 rounded-[6px] border border-[#E6E6E3] bg-white text-xs font-medium text-[#1F1F1D] hover:bg-[#F3F4F6] cursor-pointer disabled:opacity-50';
const INPUT = 'w-full h-9 px-2.5 border border-[#E6E6E3] rounded-[6px] bg-white text-xs';

export const WhatsAppCalls: React.FC<{ onOpenChat: (conversationId: string) => void }> = ({ onOpenChat }) => {
  const [lists, setLists] = useState<{ upcoming: CallRow[]; needsOutcome: CallRow[] }>({ upcoming: [], needsOutcome: [] });
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [blockStart, setBlockStart] = useState('');
  const [blockEnd, setBlockEnd] = useState('');
  const [blockNote, setBlockNote] = useState('');
  const [moveId, setMoveId] = useState<string | null>(null);
  const [moveStart, setMoveStart] = useState('');
  const [confirmRow, setConfirmRow] = useState<CallRow | null>(null);

  const load = async () => {
    try {
      const { bookings, leads } = await fetchWhatsAppCalls();
      setLists(buildCallLists(bookings, leads));
    } catch (err: any) {
      setErrorMsg(err?.message || 'Failed to load calls.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    load();
  }, []);

  const run = async (payload: Record<string, any>, done: string) => {
    setBusy(true);
    setErrorMsg(null);
    setNotice(null);
    try {
      await postWhatsAppAction(payload);
      setNotice(done);
      await load();
      return true;
    } catch (err: any) {
      setErrorMsg(err?.message || 'That change did not work.');
      return false;
    } finally {
      setBusy(false);
    }
  };

  const tellThem = (row: CallRow) =>
    `No message was sent to ${row.leadName}. Please tell them about this change in the chat.`;

  const handleBlock = async (e: React.FormEvent) => {
    e.preventDefault();
    const slotStart = istInputToIso(blockStart);
    const slotEnd = istInputToIso(blockEnd);
    if (!slotStart || !slotEnd) {
      setErrorMsg('Choose both a start and an end time.');
      return;
    }
    if (await run({ action: 'booking_block', slotStart, slotEnd, notes: blockNote }, 'Time blocked.')) {
      setBlockStart('');
      setBlockEnd('');
      setBlockNote('');
    }
  };

  const handleReschedule = async (row: CallRow) => {
    const newSlotStart = istInputToIso(moveStart);
    if (!newSlotStart) {
      setErrorMsg('Choose the new date and time.');
      return;
    }
    const length = Date.parse(row.slot_end) - Date.parse(row.slot_start);
    const newSlotEnd = new Date(Date.parse(newSlotStart) + length).toISOString();
    const ok = await run(
      { action: 'booking_reschedule', bookingId: row.id, newSlotStart, newSlotEnd },
      `Call moved to ${formatIstSlot(newSlotStart)}. ${tellThem(row)}`
    );
    if (ok) setMoveId(null);
  };

  const confirmCancel = async () => {
    const row = confirmRow;
    if (!row) return;
    setConfirmRow(null);
    const blocked = row.status === 'blocked';
    await run(
      { action: 'booking_cancel', bookingId: row.id },
      blocked ? 'Block removed.' : `Call cancelled. ${tellThem(row)}`
    );
  };

  const renderRow = (row: CallRow, past: boolean) => (
    <div key={row.id} className="p-3 space-y-2">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
        <div className="min-w-0 text-xs">
          <div className="font-semibold text-[#1F1F1D]">
            {row.status === 'blocked' ? 'Blocked time' : row.leadName}
          </div>
          <div className="text-[#6B6B66]">
            {formatIstSlot(row.slot_start)} to {formatIstSlot(row.slot_end)}
          </div>
          {row.notes && <div className="text-[11px] text-[#6B6B66] truncate">{row.notes}</div>}
        </div>
        <div className="flex flex-wrap gap-1.5">
          {row.status === 'blocked' ? (
            <button type="button" className={BUTTON} disabled={busy} onClick={() => setConfirmRow(row)}>
              Remove block
            </button>
          ) : (
            <>
              <button type="button" className={BUTTON} disabled={busy} onClick={() => run({ action: 'booking_outcome', bookingId: row.id, outcome: 'completed' }, 'Marked completed.')}>
                Completed
              </button>
              <button type="button" className={BUTTON} disabled={busy} onClick={() => run({ action: 'booking_outcome', bookingId: row.id, outcome: 'missed' }, 'Marked missed.')}>
                Missed
              </button>
              <button type="button" className={BUTTON} disabled={busy} onClick={() => { setMoveId(moveId === row.id ? null : row.id); setMoveStart(''); }}>
                Reschedule
              </button>
              {!past && (
                <button type="button" className={`${BUTTON} !text-[#B42318]`} disabled={busy} onClick={() => setConfirmRow(row)}>
                  Cancel call
                </button>
              )}
              {row.conversation_id && (
                <button type="button" className={`${BUTTON} !text-[#3B4BDB]`} onClick={() => onOpenChat(row.conversation_id as string)}>
                  Open chat
                </button>
              )}
            </>
          )}
        </div>
      </div>
      {moveId === row.id && (
        <div className="flex flex-col sm:flex-row gap-2 sm:items-end">
          <label className="text-[11px] font-semibold flex-1">
            New date and time (IST)
            <input type="datetime-local" value={moveStart} onChange={(e) => setMoveStart(e.target.value)} className={INPUT} />
          </label>
          <button type="button" className={BUTTON} disabled={busy} onClick={() => handleReschedule(row)}>
            Save new time
          </button>
        </div>
      )}
    </div>
  );

  const section = (title: string, rows: CallRow[], past: boolean, empty: string) => (
    <div className="space-y-1.5">
      <h2 className="text-xs font-bold text-[#1F1F1D]">{title} ({rows.length})</h2>
      <div className="bg-white border border-[#E6E6E3] rounded-[8px] divide-y divide-[#E6E6E3]">
        {rows.length === 0 ? (
          <div className="p-3 text-xs text-[#6B6B66]">{empty}</div>
        ) : (
          rows.map((r) => renderRow(r, past))
        )}
      </div>
    </div>
  );

  return (
    <div className="flex-1 min-h-0 overflow-y-auto bg-[#F7F7F5]/60 p-3 sm:p-4">
      <div className="max-w-3xl mx-auto space-y-4">
        {notice && (
          <div role="status" className="px-3 py-2 rounded-[6px] bg-[#ECFDF3] border border-[#ABEFC6] text-xs text-[#0A6F3D] flex items-start gap-1.5">
            <Check className="w-4 h-4 shrink-0" />
            {notice}
          </div>
        )}
        {errorMsg && (
          <div role="alert" className="px-3 py-2 rounded-[6px] bg-[#FEF3F2] border border-[#FECDCA] text-xs text-[#B42318] flex items-start gap-1.5">
            <AlertTriangle className="w-4 h-4 shrink-0" />
            {errorMsg}
          </div>
        )}

        <form onSubmit={handleBlock} className="bg-white border border-[#E6E6E3] rounded-[8px] p-3 space-y-2">
          <div className="text-xs font-bold">Block a time (IST)</div>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
            <label className="text-[11px] font-semibold">
              From
              <input type="datetime-local" value={blockStart} onChange={(e) => setBlockStart(e.target.value)} className={INPUT} />
            </label>
            <label className="text-[11px] font-semibold">
              To
              <input type="datetime-local" value={blockEnd} onChange={(e) => setBlockEnd(e.target.value)} className={INPUT} />
            </label>
            <label className="text-[11px] font-semibold">
              Note (optional)
              <input type="text" value={blockNote} onChange={(e) => setBlockNote(e.target.value)} className={INPUT} />
            </label>
          </div>
          <button type="submit" className={BUTTON} disabled={busy}>
            Block this time
          </button>
        </form>

        {loading ? (
          <div className="text-center text-xs text-[#6B6B66] py-6">Loading calls...</div>
        ) : (
          <>
            {lists.needsOutcome.length > 0 &&
              section('Past calls to mark', lists.needsOutcome, true, '')}
            {section('Upcoming calls and blocked times', lists.upcoming, false, 'Nothing coming up.')}
          </>
        )}
      </div>

      {confirmRow && (
        <div className="fixed inset-0 z-50 bg-black/40 flex items-center justify-center p-4">
          <div role="dialog" aria-modal="true" className="bg-white border border-[#E6E6E3] rounded-xl max-w-sm w-full p-5 space-y-4 shadow-xl">
            <div className="text-xs space-y-1">
              <h3 className="text-sm font-bold">
                {confirmRow.status === 'blocked' ? 'Remove this block?' : `Cancel the call with ${confirmRow.leadName}?`}
              </h3>
              <p className="text-[#6B6B66]">
                {formatIstSlot(confirmRow.slot_start)}
                {confirmRow.status === 'blocked' ? '' : '. No message is sent to them automatically.'}
              </p>
            </div>
            <div className="flex justify-end gap-2">
              <button type="button" className={BUTTON} onClick={() => setConfirmRow(null)}>
                Keep it
              </button>
              <button type="button" className="px-3 py-1.5 rounded-[6px] bg-[#B42318] text-white text-xs font-semibold cursor-pointer" onClick={confirmCancel}>
                {confirmRow.status === 'blocked' ? 'Remove block' : 'Cancel call'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
