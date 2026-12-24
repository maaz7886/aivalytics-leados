// src/components/LeadWhatsAppSection.tsx
import React, { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  fetchWhatsAppForLead,
  formatIstSlot,
  type WhatsAppBookingRow,
  type WhatsAppConversationRow,
  type WhatsAppMessageRow
} from '../services/whatsappService';
import { CalendarCheck, ExternalLink, MessageSquare } from 'lucide-react';

export const LeadWhatsAppSection: React.FC<{ leadId: string }> = ({ leadId }) => {
  const [conv, setConv] = useState<WhatsAppConversationRow | null>(null);
  const [messages, setMessages] = useState<WhatsAppMessageRow[]>([]);
  const [booking, setBooking] = useState<WhatsAppBookingRow | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    fetchWhatsAppForLead(leadId)
      .then((res) => {
        if (cancelled) return;
        setConv(res.conversation);
        setMessages(res.messages);
        setBooking(res.booking);
      })
      .catch(() => {})
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [leadId]);

  if (loading) {
    return (
      <div className="border border-[#E6E6E3] rounded-[8px] p-3 text-xs text-[#6B6B66]">
        Loading WhatsApp activity...
      </div>
    );
  }

  if (!conv && !booking) {
    return null;
  }

  return (
    <div className="border border-[#E6E6E3] rounded-[8px] p-3 text-xs space-y-2.5 bg-white">
      <div className="flex items-center justify-between border-b border-[#E6E6E3] pb-1.5">
        <div className="flex items-center gap-1.5 font-semibold text-[#1F1F1D] text-[13px]">
          <MessageSquare className="w-3.5 h-3.5 text-[#0A6F3D]" />
          WhatsApp
        </div>
        {conv && (
          <Link
            to={`/whatsapp?conv=${encodeURIComponent(conv.id)}`}
            className="inline-flex items-center gap-1 text-[11px] font-semibold text-[#3B4BDB] hover:underline"
          >
            Open chat
            <ExternalLink className="w-3 h-3" />
          </Link>
        )}
      </div>

      {/* Qualification Answers */}
      {conv && (conv.answers?.start_timeline || conv.answers?.payment_preference) && (
        <div className="grid grid-cols-2 gap-2 bg-[#F7F7F5] rounded-[6px] p-2">
          <div>
            <div className="text-[10px] text-[#6B6B66]">Start timeline</div>
            <div className="font-medium text-[#1F1F1D]">
              {conv.answers?.start_timeline || '—'}
            </div>
          </div>
          <div>
            <div className="text-[10px] text-[#6B6B66]">Payment option</div>
            <div className="font-medium text-[#1F1F1D]">
              {conv.answers?.payment_preference || '—'}
            </div>
          </div>
        </div>
      )}

      {/* Booked Call */}
      {booking && (
        <div className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-[6px] bg-[#ECFDF3] border border-[#ABEFC6] text-[#0A6F3D]">
          <div className="flex items-center gap-1.5 font-medium">
            <CalendarCheck className="w-3.5 h-3.5 shrink-0" />
            <span>{formatIstSlot(booking.slot_start)}</span>
          </div>
          <span className="text-[10px] font-semibold uppercase">{booking.status}</span>
        </div>
      )}

      {/* Recent Messages */}
      {messages.length > 0 && (
        <div className="space-y-1.5 max-h-40 overflow-y-auto">
          {messages.map((m) => (
            <div
              key={m.id}
              className="flex items-start justify-between gap-2 py-1 border-b border-[#E6E6E3]/60 last:border-b-0"
            >
              <div className="min-w-0">
                <span className="font-semibold text-[#1F1F1D]">
                  {m.direction === 'inbound' ? 'Lead' : m.sender_name || m.sender_kind}:{' '}
                </span>
                <span className="text-[#6B6B66] break-words">{m.text_body || `[${m.message_type}]`}</span>
              </div>
              <span className="text-[10px] text-[#6B6B66] shrink-0 tabular-nums">
                {new Date(m.meta_timestamp || m.created_at).toLocaleTimeString([], {
                  hour: '2-digit',
                  minute: '2-digit'
                })}
              </span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
};
