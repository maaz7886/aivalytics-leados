// src/pages/WhatsAppInbox.tsx
import { useEffect, useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { useApp } from '../context/AppContext';
import { WhatsAppCalls } from '../components/WhatsAppCalls';
import {
  fetchWhatsAppAlerts,
  fetchWhatsAppConversations,
  fetchWhatsAppMessages,
  formatIstSlot,
  isWithin24hClientWindow,
  markAlertRead,
  markConversationRead,
  postWhatsAppAction,
  type WhatsAppAlertRow,
  type WhatsAppConversationRow,
  type WhatsAppMessageRow
} from '../services/whatsappService';
import {
  AlertTriangle,
  ArrowLeft,
  Bell,
  CalendarCheck,
  Check,
  CheckCheck,
  Clock,
  ExternalLink,
  MessageSquare,
  PauseCircle,
  PlayCircle,
  RefreshCw,
  Search,
  Send,
  UserCheck,
  X
} from 'lucide-react';

type FilterTab = 'unread' | 'needs_reply' | 'booked' | 'mine' | 'all';
type MobilePane = 'list' | 'chat' | 'summary';

function StatusBadge({ conv }: { conv: WhatsAppConversationRow }) {
  if (conv.needs_review) {
    return (
      <span className="inline-flex items-center px-1.5 py-0.5 rounded text-[10px] font-semibold bg-[#FEF3F2] text-[#B42318] border border-[#FECDCA]">
        Needs review
      </span>
    );
  }
  if (conv.opted_out || conv.automation_status === 'stopped') {
    return (
      <span className="inline-flex items-center px-1.5 py-0.5 rounded text-[10px] font-semibold bg-[#F3F4F6] text-[#6B6B66] border border-[#E6E6E3]">
        Stopped
      </span>
    );
  }
  if (conv.booking_id || conv.step === 'booked' || conv.automation_status === 'completed') {
    return (
      <span className="inline-flex items-center px-1.5 py-0.5 rounded text-[10px] font-semibold bg-[#ECFDF3] text-[#0A6F3D] border border-[#ABEFC6]">
        Booked
      </span>
    );
  }
  if (conv.automation_status === 'paused') {
    return (
      <span className="inline-flex items-center px-1.5 py-0.5 rounded text-[10px] font-semibold bg-[#FFFAEB] text-[#B54708] border border-[#FEDF89]">
        Paused
      </span>
    );
  }
  return (
    <span className="inline-flex items-center px-1.5 py-0.5 rounded text-[10px] font-semibold bg-[#EEF0FD] text-[#3B4BDB] border border-[#C7D2FE]">
      Active
    </span>
  );
}

function DeliveryStatusIcon({ status }: { status: string }) {
  if (status === 'read') return <span title="Read"><CheckCheck className="w-3.5 h-3.5 text-[#3B4BDB]" /></span>;
  if (status === 'delivered') return <span title="Delivered"><CheckCheck className="w-3.5 h-3.5 text-[#6B6B66]" /></span>;
  if (status === 'sent') return <span title="Sent"><Check className="w-3.5 h-3.5 text-[#6B6B66]" /></span>;
  if (status === 'failed' || status === 'uncertain') {
    return <span title={status}><AlertTriangle className="w-3.5 h-3.5 text-[#B42318]" /></span>;
  }
  return <span title={status || 'pending'}><Clock className="w-3 h-3 text-[#9B9B95]" /></span>;
}

function senderBadgeLabel(msg: WhatsAppMessageRow): string {
  if (msg.sender_kind === 'lead') return msg.sender_name || 'Lead';
  if (msg.sender_kind === 'automation') return 'Automation';
  if (msg.sender_kind === 'phone_app') return 'Phone App';
  return msg.sender_name || 'Staff';
}

export default function WhatsAppInbox() {
  const { currentUser, salespeople = [] } = useApp();
  const [searchParams, setSearchParams] = useSearchParams();
  const isAdmin = currentUser?.role === 'Admin';
  const myName = (currentUser?.name || '').trim().toLowerCase();

  const [conversations, setConversations] = useState<WhatsAppConversationRow[]>([]);
  const [messages, setMessages] = useState<WhatsAppMessageRow[]>([]);
  const [alerts, setAlerts] = useState<WhatsAppAlertRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadingMsgs, setLoadingMsgs] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const [view, setView] = useState<'inbox' | 'calls'>('inbox');
  const [filter, setFilter] = useState<FilterTab>(isAdmin ? 'all' : 'mine');
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedId, setSelectedId] = useState<string | null>(searchParams.get('conv'));
  const [mobilePane, setMobilePane] = useState<MobilePane>(searchParams.get('conv') ? 'chat' : 'list');

  const [replyText, setReplyText] = useState('');
  const [sending, setSending] = useState(false);
  const [actionBusy, setActionBusy] = useState(false);
  const [assignTarget, setAssignTarget] = useState('');

  const loadAll = async () => {
    try {
      setErrorMsg(null);
      const [convs, waAlerts] = await Promise.all([
        fetchWhatsAppConversations(),
        fetchWhatsAppAlerts()
      ]);
      setConversations(convs);
      setAlerts(waAlerts);
      if (!selectedId && convs.length > 0) {
        setSelectedId(convs[0].id);
      }
    } catch (err: any) {
      setErrorMsg(err?.message || 'Failed to load WhatsApp conversations.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadAll();
  }, []);

  useEffect(() => {
    const paramConv = searchParams.get('conv');
    if (paramConv && paramConv !== selectedId) {
      setSelectedId(paramConv);
      setMobilePane('chat');
    }
  }, [searchParams]);

  const selectedConv = useMemo(
    () => conversations.find((c) => c.id === selectedId) || null,
    [conversations, selectedId]
  );

  useEffect(() => {
    if (!selectedId) {
      setMessages([]);
      return;
    }
    let cancelled = false;
    setLoadingMsgs(true);
    fetchWhatsAppMessages(selectedId)
      .then((rows) => {
        if (!cancelled) setMessages(rows);
      })
      .catch((err) => {
        if (!cancelled) setErrorMsg(err?.message || 'Failed to load messages.');
      })
      .finally(() => {
        if (!cancelled) setLoadingMsgs(false);
      });

    const conv = conversations.find((c) => c.id === selectedId);
    if (conv && conv.unread_count > 0) {
      markConversationRead(selectedId).then(() => {
        setConversations((prev) =>
          prev.map((c) => (c.id === selectedId ? { ...c, unread_count: 0 } : c))
        );
      });
    }
    setAssignTarget(conv?.assignee || '');
    return () => {
      cancelled = true;
    };
  }, [selectedId]);

  const filteredConversations = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return conversations.filter((c) => {
      if (q) {
        const hay = `${c.lead_name || ''} ${c.contact_name || ''} ${c.phone || ''} ${c.last_message_text || ''}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      if (filter === 'unread') return (c.unread_count || 0) > 0;
      if (filter === 'needs_reply') {
        const inMs = c.last_incoming_at ? Date.parse(c.last_incoming_at) : 0;
        const outMs = c.last_outgoing_at ? Date.parse(c.last_outgoing_at) : 0;
        return c.needs_review || c.automation_status === 'paused' || inMs > outMs;
      }
      if (filter === 'booked') return Boolean(c.booking_id || c.step === 'booked' || c.booking?.status === 'booked');
      if (filter === 'mine') {
        return !c.assignee || c.assignee.trim().toLowerCase() === myName;
      }
      return isAdmin ? true : !c.assignee || c.assignee.trim().toLowerCase() === myName;
    });
  }, [conversations, searchQuery, filter, isAdmin, myName]);

  const canReplyIn24h = isWithin24hClientWindow(selectedConv?.last_incoming_at);

  const handleSelectConversation = (conv: WhatsAppConversationRow) => {
    setSelectedId(conv.id);
    setSearchParams({ conv: conv.id });
    setMobilePane('chat');
  };

  const handleSendReply = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedConv || !replyText.trim() || !canReplyIn24h || sending) return;
    setSending(true);
    setErrorMsg(null);
    try {
      const clientSendId = `ui-${selectedConv.id}-${Date.now()}`;
      const res = await postWhatsAppAction({
        action: 'send_reply',
        conversationId: selectedConv.id,
        textBody: replyText.trim(),
        clientSendId
      });
      if (res?.blocked) {
        setErrorMsg(`Send blocked (${res.reason}).`);
      } else if (res?.uncertain) {
        setErrorMsg(`Message status uncertain: ${res.error || 'please verify before resending.'}`);
      } else {
        setReplyText('');
      }
      const [updatedMsgs] = await Promise.all([
        fetchWhatsAppMessages(selectedConv.id),
        loadAll()
      ]);
      setMessages(updatedMsgs);
    } catch (err: any) {
      setErrorMsg(err?.message || 'Failed to send reply.');
    } finally {
      setSending(false);
    }
  };

  const handleTakeOver = async () => {
    if (!selectedConv || actionBusy) return;
    setActionBusy(true);
    setErrorMsg(null);
    try {
      await postWhatsAppAction({ action: 'take_over', conversationId: selectedConv.id });
      await loadAll();
    } catch (err: any) {
      setErrorMsg(err?.message || 'Failed to pause automation.');
    } finally {
      setActionBusy(false);
    }
  };

  const handleResume = async () => {
    if (!selectedConv || actionBusy) return;
    setActionBusy(true);
    setErrorMsg(null);
    try {
      await postWhatsAppAction({ action: 'resume', conversationId: selectedConv.id });
      await loadAll();
    } catch (err: any) {
      setErrorMsg(err?.message || 'Failed to resume automation.');
    } finally {
      setActionBusy(false);
    }
  };

  const handleAssign = async (newAssignee: string) => {
    if (!selectedConv || !isAdmin || actionBusy) return;
    setAssignTarget(newAssignee);
    setActionBusy(true);
    setErrorMsg(null);
    try {
      await postWhatsAppAction({
        action: 'assign',
        conversationId: selectedConv.id,
        assignee: newAssignee
      });
      await loadAll();
    } catch (err: any) {
      setErrorMsg(err?.message || 'Failed to assign conversation.');
    } finally {
      setActionBusy(false);
    }
  };

  const handleDismissAlert = async (alertId: string) => {
    await markAlertRead(alertId);
    setAlerts((prev) => prev.filter((a) => a.id !== alertId));
  };

  const availableTabs: { id: FilterTab; label: string }[] = [
    { id: 'unread', label: 'Unread' },
    { id: 'needs_reply', label: 'Needs reply' },
    { id: 'booked', label: 'Booked' },
    { id: 'mine', label: 'Mine' },
    ...(isAdmin ? [{ id: 'all' as FilterTab, label: 'All' }] : [])
  ];

  const leadCardLink = selectedConv?.lead_id
    ? isAdmin
      ? `/leads?lead=${encodeURIComponent(selectedConv.lead_id)}`
      : `/today?lead=${encodeURIComponent(selectedConv.lead_id)}`
    : null;

  return (
    <div className="flex flex-col h-[calc(100vh-3.5rem)] bg-white text-[#1F1F1D]">
      {/* Top Bar + Alerts */}
      <div className="px-4 py-2.5 border-b border-[#E6E6E3] flex flex-wrap items-center justify-between gap-2 bg-[#F7F7F5]">
        <div className="flex items-center gap-2">
          <MessageSquare className="w-4 h-4 text-[#0A6F3D]" />
          <h1 className="text-sm font-semibold text-[#1F1F1D]">WhatsApp Shared Inbox</h1>
          <span className="text-[11px] text-[#6B6B66] hidden sm:inline">
            · AI-Native PM Qualification
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {isAdmin && (
            <div className="inline-flex gap-1">
              {(['inbox', 'calls'] as const).map((v) => (
                <button
                  key={v}
                  onClick={() => setView(v)}
                  aria-pressed={view === v}
                  className={`px-2.5 py-1 rounded-[6px] text-xs font-medium cursor-pointer ${
                    view === v ? 'bg-[#EEF0FD] text-[#3B4BDB] font-semibold' : 'text-[#6B6B66] hover:bg-[#F3F4F6]'
                  }`}
                >
                  {v === 'inbox' ? 'Inbox' : 'Calls'}
                </button>
              ))}
            </div>
          )}
          {alerts.length > 0 && (
            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-semibold bg-[#FEF3F2] text-[#B42318] border border-[#FECDCA]">
              <Bell className="w-3 h-3" />
              {alerts.length} alert{alerts.length === 1 ? '' : 's'}
            </span>
          )}
          <button
            onClick={loadAll}
            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-[6px] border border-[#E6E6E3] bg-white text-xs font-medium text-[#1F1F1D] hover:bg-[#F3F4F6] cursor-pointer"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            Refresh
          </button>
        </div>
      </div>

      {/* Unread In-App WhatsApp Alerts */}
      {alerts.length > 0 && (
        <div className="px-4 py-2 bg-[#FFFAEB] border-b border-[#FEDF89] space-y-1 max-h-28 overflow-y-auto">
          {alerts.slice(0, 3).map((a) => (
            <div key={a.id} className="flex items-center justify-between gap-2 text-xs">
              <div className="flex items-center gap-2 min-w-0">
                <AlertTriangle className="w-3.5 h-3.5 text-[#B54708] shrink-0" />
                <span className="font-semibold text-[#1F1F1D] shrink-0">{a.title}:</span>
                <span className="text-[#6B6B66] truncate">{a.content}</span>
              </div>
              <button
                onClick={() => handleDismissAlert(a.id)}
                className="text-[#6B6B66] hover:text-[#1F1F1D] p-0.5 shrink-0 cursor-pointer"
                title="Dismiss alert"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          ))}
        </div>
      )}

      {errorMsg && (
        <div className="px-4 py-2 bg-[#FEF3F2] border-b border-[#FECDCA] text-xs text-[#B42318] flex items-center justify-between">
          <span>{errorMsg}</span>
          <button onClick={() => setErrorMsg(null)} className="cursor-pointer">
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {isAdmin && view === 'calls' && (
        <WhatsAppCalls
          onOpenChat={(id) => {
            setView('inbox');
            setSelectedId(id);
            setSearchParams({ conv: id });
            setMobilePane('chat');
          }}
        />
      )}

      {/* Main 3-Pane Workspace */}
      <div className={`flex-1 min-h-0 overflow-hidden ${isAdmin && view === 'calls' ? 'hidden' : 'flex'}`}>
        {/* PANE 1: Conversation List */}
        <div
          className={`${
            mobilePane === 'list' ? 'flex' : 'hidden'
          } md:flex flex-col w-full md:w-80 border-r border-[#E6E6E3] bg-white shrink-0`}
        >
          <div className="p-2.5 border-b border-[#E6E6E3] space-y-2">
            <div className="relative">
              <Search className="w-3.5 h-3.5 text-[#6B6B66] absolute left-2.5 top-2.5" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search name or phone..."
                className="w-full h-8 pl-8 pr-2.5 text-xs bg-[#F7F7F5] border border-[#E6E6E3] rounded-[6px] focus:outline-none focus:border-[#3B4BDB]"
              />
            </div>
            <div className="flex flex-wrap gap-1">
              {availableTabs.map((t) => (
                <button
                  key={t.id}
                  onClick={() => setFilter(t.id)}
                  className={`px-2 py-1 rounded-[5px] text-[11px] font-medium cursor-pointer transition-colors ${
                    filter === t.id
                      ? 'bg-[#EEF0FD] text-[#3B4BDB] font-semibold'
                      : 'text-[#6B6B66] hover:bg-[#F3F4F6]'
                  }`}
                >
                  {t.label}
                </button>
              ))}
            </div>
          </div>

          <div className="flex-1 overflow-y-auto divide-y divide-[#E6E6E3]">
            {loading ? (
              <div className="p-6 text-center text-xs text-[#6B6B66]">Loading chats...</div>
            ) : filteredConversations.length === 0 ? (
              <div className="p-6 text-center text-xs text-[#6B6B66]">No conversations match this filter.</div>
            ) : (
              filteredConversations.map((c) => {
                const active = c.id === selectedId;
                return (
                  <button
                    key={c.id}
                    onClick={() => handleSelectConversation(c)}
                    className={`w-full text-left p-3 transition-colors cursor-pointer ${
                      active ? 'bg-[#EEF0FD]/60' : 'hover:bg-[#F7F7F5]'
                    }`}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <span className="text-[13px] font-semibold text-[#1F1F1D] truncate">
                        {c.lead_name || c.phone || 'Unknown'}
                      </span>
                      {(c.unread_count || 0) > 0 && (
                        <span className="px-1.5 py-0.5 rounded-full text-[10px] font-bold bg-[#0A6F3D] text-white tabular-nums shrink-0">
                          {c.unread_count}
                        </span>
                      )}
                    </div>
                    <div className="text-[11px] text-[#6B6B66] truncate mt-0.5">
                      {c.last_message_text || c.phone || 'No messages yet'}
                    </div>
                    <div className="flex items-center justify-between gap-2 mt-1.5">
                      <StatusBadge conv={c} />
                      <span className="text-[10px] text-[#6B6B66] truncate">
                        {c.assignee || 'Unassigned'}
                      </span>
                    </div>
                  </button>
                );
              })
            )}
          </div>
        </div>

        {/* PANE 2: Chat View */}
        <div
          className={`${
            mobilePane === 'chat' ? 'flex' : 'hidden'
          } md:flex flex-col flex-1 min-w-0 bg-[#F7F7F5]/60`}
        >
          {!selectedConv ? (
            <div className="flex-1 flex items-center justify-center text-xs text-[#6B6B66]">
              Select a conversation to view messages.
            </div>
          ) : (
            <>
              {/* Chat Header */}
              <div className="px-3.5 py-2.5 bg-white border-b border-[#E6E6E3] flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2 min-w-0">
                  <button
                    onClick={() => setMobilePane('list')}
                    className="md:hidden p-1 rounded hover:bg-[#F3F4F6] text-[#6B6B66]"
                    aria-label="Back to chats"
                  >
                    <ArrowLeft className="w-4 h-4" />
                  </button>
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <span className="text-sm font-semibold text-[#1F1F1D] truncate">
                        {selectedConv.lead_name || selectedConv.phone}
                      </span>
                      <StatusBadge conv={selectedConv} />
                    </div>
                    <div className="text-[11px] text-[#6B6B66] tabular-nums">
                      {selectedConv.phone || selectedConv.meta_user_id || 'No phone'}
                    </div>
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-1.5">
                  {selectedConv.automation_status === 'active' ? (
                    <button
                      onClick={handleTakeOver}
                      disabled={actionBusy}
                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded-[6px] border border-[#E6E6E3] bg-white text-xs font-medium text-[#1F1F1D] hover:bg-[#F3F4F6] cursor-pointer disabled:opacity-50"
                    >
                      <PauseCircle className="w-3.5 h-3.5 text-[#B54708]" />
                      Take over
                    </button>
                  ) : (
                    <button
                      onClick={handleResume}
                      disabled={actionBusy || selectedConv.opted_out}
                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded-[6px] border border-[#E6E6E3] bg-white text-xs font-medium text-[#0A6F3D] hover:bg-[#ECFDF3] cursor-pointer disabled:opacity-50"
                    >
                      <PlayCircle className="w-3.5 h-3.5" />
                      Resume automation
                    </button>
                  )}

                  {isAdmin && (
                    <div className="inline-flex items-center gap-1">
                      <UserCheck className="w-3.5 h-3.5 text-[#6B6B66]" />
                      <select
                        value={assignTarget}
                        onChange={(e) => handleAssign(e.target.value)}
                        disabled={actionBusy}
                        aria-label="Assign conversation"
                        className="h-7 px-2 text-xs bg-white border border-[#E6E6E3] rounded-[6px] text-[#1F1F1D]"
                      >
                        <option value="">Assign...</option>
                        {salespeople.map((rep) => (
                          <option key={rep.id} value={rep.name}>
                            {rep.name}
                          </option>
                        ))}
                      </select>
                    </div>
                  )}

                  <button
                    onClick={() => setMobilePane('summary')}
                    className="lg:hidden px-2 py-1 rounded-[6px] border border-[#E6E6E3] bg-white text-xs font-medium text-[#3B4BDB]"
                  >
                    Lead info
                  </button>
                </div>
              </div>

              {/* Messages Thread */}
              <div className="flex-1 overflow-y-auto p-4 space-y-3">
                {loadingMsgs ? (
                  <div className="text-center text-xs text-[#6B6B66] py-8">Loading messages...</div>
                ) : messages.length === 0 ? (
                  <div className="text-center text-xs text-[#6B6B66] py-8">No messages in this thread yet.</div>
                ) : (
                  messages.map((m) => {
                    const isOutbound = m.direction === 'outbound';
                    return (
                      <div
                        key={m.id}
                        className={`flex flex-col ${isOutbound ? 'items-end' : 'items-start'}`}
                      >
                        <div className="text-[10px] font-medium text-[#6B6B66] mb-0.5 px-1">
                          {senderBadgeLabel(m)}
                        </div>
                        <div
                          className={`max-w-[85%] sm:max-w-[72%] rounded-[10px] px-3 py-2 text-xs whitespace-pre-wrap border ${
                            isOutbound
                              ? 'bg-[#EEF0FD] border-[#C7D2FE] text-[#1F1F1D]'
                              : 'bg-white border-[#E6E6E3] text-[#1F1F1D]'
                          }`}
                        >
                          <div>{m.text_body || `[${m.message_type}]`}</div>
                          {m.error_message && (
                            <div className="mt-1 text-[10px] text-[#B42318]">
                              {m.error_message}
                            </div>
                          )}
                          <div className="flex items-center justify-end gap-1.5 mt-1 text-[10px] text-[#6B6B66] tabular-nums">
                            <span>
                              {new Date(m.meta_timestamp || m.created_at).toLocaleTimeString([], {
                                hour: '2-digit',
                                minute: '2-digit'
                              })}
                            </span>
                            {isOutbound && <DeliveryStatusIcon status={m.delivery_status} />}
                          </div>
                        </div>
                      </div>
                    );
                  })
                )}
              </div>

              {/* Composer */}
              <div className="p-3 bg-white border-t border-[#E6E6E3]">
                {!canReplyIn24h && (
                  <div className="mb-2 px-3 py-1.5 rounded-[6px] bg-[#FFFAEB] border border-[#FEDF89] text-[11px] text-[#B54708]">
                    Outside the 24-hour customer service window — free-text replies are disabled until the lead messages again.
                  </div>
                )}
                <form onSubmit={handleSendReply} className="flex items-center gap-2">
                  <input
                    type="text"
                    value={replyText}
                    onChange={(e) => setReplyText(e.target.value)}
                    disabled={!canReplyIn24h || sending || selectedConv.opted_out}
                    placeholder={
                      selectedConv.opted_out
                        ? 'Lead opted out of WhatsApp messages'
                        : canReplyIn24h
                        ? 'Type a WhatsApp reply...'
                        : 'Waiting for lead reply to reopen 24h window...'
                    }
                    className="flex-1 h-9 px-3 text-xs bg-white border border-[#E6E6E3] rounded-[6px] focus:outline-none focus:border-[#3B4BDB] disabled:bg-[#F7F7F5] disabled:text-[#6B6B66]"
                  />
                  <button
                    type="submit"
                    disabled={!canReplyIn24h || !replyText.trim() || sending || selectedConv.opted_out}
                    className="inline-flex items-center gap-1.5 h-9 px-3.5 rounded-[6px] bg-[#0A6F3D] text-white text-xs font-semibold hover:bg-[#085A31] disabled:opacity-40 cursor-pointer"
                  >
                    <Send className="w-3.5 h-3.5" />
                    Send
                  </button>
                </form>
              </div>
            </>
          )}
        </div>

        {/* PANE 3: Lead Summary Beside Chat */}
        <div
          className={`${
            mobilePane === 'summary' ? 'flex' : 'hidden'
          } lg:flex flex-col w-full lg:w-80 border-l border-[#E6E6E3] bg-white shrink-0 overflow-y-auto`}
        >
          {selectedConv ? (
            <div className="p-4 space-y-4">
              <div className="flex items-center justify-between lg:hidden border-b border-[#E6E6E3] pb-2">
                <span className="text-xs font-semibold">Lead Summary</span>
                <button
                  onClick={() => setMobilePane('chat')}
                  className="text-xs text-[#3B4BDB] font-medium"
                >
                  Back to chat
                </button>
              </div>

              <div className="space-y-1">
                <div className="text-[11px] font-semibold uppercase tracking-wider text-[#6B6B66]">
                  Lead Card
                </div>
                <div className="text-sm font-semibold text-[#1F1F1D]">
                  {selectedConv.lead_name || selectedConv.phone}
                </div>
                {selectedConv.lead_stage && (
                  <div className="text-xs text-[#6B6B66]">Stage: {selectedConv.lead_stage}</div>
                )}
                {leadCardLink && (
                  <Link
                    to={leadCardLink}
                    className="inline-flex items-center gap-1 text-xs font-semibold text-[#3B4BDB] hover:underline mt-1"
                  >
                    Open lead card
                    <ExternalLink className="w-3 h-3" />
                  </Link>
                )}
              </div>

              {/* Booked Call */}
              <div className="p-3 rounded-[8px] border border-[#E6E6E3] bg-[#F7F7F5] space-y-1">
                <div className="flex items-center gap-1.5 text-xs font-semibold text-[#1F1F1D]">
                  <CalendarCheck className="w-3.5 h-3.5 text-[#0A6F3D]" />
                  Booked Call
                </div>
                {selectedConv.booking ? (
                  <div className="text-xs text-[#1F1F1D] space-y-0.5">
                    <div className="font-medium">{formatIstSlot(selectedConv.booking.slot_start)}</div>
                    <div className="text-[11px] text-[#6B6B66]">
                      Owner: {selectedConv.booking.call_owner} · Status: {selectedConv.booking.status}
                    </div>
                  </div>
                ) : (
                  <div className="text-xs text-[#6B6B66]">No call booked yet.</div>
                )}
              </div>

              {/* Qualification Answers */}
              <div className="space-y-1.5">
                <div className="text-[11px] font-semibold uppercase tracking-wider text-[#6B6B66]">
                  WhatsApp Answers
                </div>
                <div className="border border-[#E6E6E3] rounded-[8px] p-2.5 space-y-1.5 text-xs">
                  <div className="flex justify-between gap-2">
                    <span className="text-[#6B6B66]">Start time</span>
                    <span className="font-medium text-right">
                      {selectedConv.answers?.start_timeline || '—'}
                    </span>
                  </div>
                  <div className="flex justify-between gap-2">
                    <span className="text-[#6B6B66]">Payment</span>
                    <span className="font-medium text-right">
                      {selectedConv.answers?.payment_preference || '—'}
                    </span>
                  </div>
                </div>
              </div>

              {/* Form Answers */}
              {selectedConv.lead_form_answers &&
                Object.keys(selectedConv.lead_form_answers).length > 0 && (
                  <div className="space-y-1.5">
                    <div className="text-[11px] font-semibold uppercase tracking-wider text-[#6B6B66]">
                      Form Answers
                    </div>
                    <div className="border border-[#E6E6E3] rounded-[8px] p-2.5 space-y-1.5 text-xs">
                      {Object.entries(selectedConv.lead_form_answers).map(([k, v]) => (
                        <div key={k} className="border-b border-[#E6E6E3]/60 last:border-b-0 pb-1 last:pb-0">
                          <div className="text-[10px] text-[#6B6B66]">{k}</div>
                          <div className="font-medium text-[#1F1F1D]">{String(v || '—')}</div>
                        </div>
                      ))}
                    </div>
                  </div>
                )}
            </div>
          ) : (
            <div className="p-4 text-xs text-[#6B6B66]">No lead selected.</div>
          )}
        </div>
      </div>
    </div>
  );
}
