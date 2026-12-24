// src/components/WhatsAppAdminSettings.tsx
// Admin-only WhatsApp Automation Settings & Exclusions manager (Phase 4).

import React, { useEffect, useState } from 'react';
import { useApp } from '../context/AppContext';
import {
  fetchWhatsAppExclusions,
  fetchWhatsAppSettings,
  postWhatsAppAction,
  removeWhatsAppExclusion,
  updateWhatsAppSettings,
  type WhatsAppExclusionRow,
  type WhatsAppSettingsRow
} from '../services/whatsappService';
import { FORM_TEMPLATE_CONFIRM_TEXT, buildSettingsFormPatch } from '../services/whatsappAdmin';
import { AlertTriangle, Check, Plus, ShieldAlert, Trash2 } from 'lucide-react';

export const WhatsAppAdminSettings: React.FC = () => {
  const { currentUser, salespeople = [] } = useApp();
  const isAdmin = currentUser?.role === 'Admin';

  const [settings, setSettings] = useState<WhatsAppSettingsRow | null>(null);
  const [exclusions, setExclusions] = useState<WhatsAppExclusionRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const [confirmEnableOpen, setConfirmEnableOpen] = useState(false);
  const [confirmTemplateOpen, setConfirmTemplateOpen] = useState(false);
  const [testNumbersText, setTestNumbersText] = useState('');
  const [newExclPhone, setNewExclPhone] = useState('');
  const [newExclReason, setNewExclReason] = useState('');

  const loadData = async () => {
    setLoading(true);
    try {
      const [s, ex] = await Promise.all([
        fetchWhatsAppSettings(),
        fetchWhatsAppExclusions()
      ]);
      if (s) {
        setSettings(s);
        setTestNumbersText((s.test_numbers || []).join(', '));
      }
      setExclusions(ex);
    } catch (err: any) {
      setErrorMsg(err?.message || 'Failed to load WhatsApp settings.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (isAdmin) loadData();
  }, [isAdmin]);

  if (!isAdmin) return null;

  const handleToggleAutomation = async () => {
    if (!settings) return;
    if (!settings.automation_enabled) {
      setConfirmEnableOpen(true);
      return;
    }
    await saveSettingsPatch({ automation_enabled: false }, 'WhatsApp automation turned OFF.');
  };

  const confirmEnableAutomation = async () => {
    setConfirmEnableOpen(false);
    await saveSettingsPatch({ automation_enabled: true }, 'WhatsApp automation turned ON.');
  };

  const saveSettingsPatch = async (patch: Partial<WhatsAppSettingsRow>, toast: string) => {
    setSaving(true);
    setErrorMsg(null);
    setStatusMsg(null);
    try {
      const updated = await updateWhatsAppSettings(patch);
      setSettings(updated);
      setTestNumbersText((updated.test_numbers || []).join(', '));
      setStatusMsg(toast);
    } catch (err: any) {
      setErrorMsg(err?.message || 'Failed to save settings.');
    } finally {
      setSaving(false);
    }
  };

  const handleToggleFormTemplate = async () => {
    if (!settings) return;
    if (!settings.form_template_enabled) {
      setConfirmTemplateOpen(true);
      return;
    }
    await saveSwitch({ form_template_enabled: false }, 'Form template turned OFF.');
  };

  // Saves one switch without discarding unsaved edits in the form below
  const saveSwitch = async (patch: Partial<WhatsAppSettingsRow>, toast: string) => {
    setSaving(true);
    setErrorMsg(null);
    setStatusMsg(null);
    try {
      const updated = await updateWhatsAppSettings(patch);
      setSettings((current) =>
        current ? { ...current, form_template_enabled: updated.form_template_enabled } : updated
      );
      setStatusMsg(toast);
    } catch (err: any) {
      setErrorMsg(err?.message || 'Failed to save settings.');
    } finally {
      setSaving(false);
    }
  };

  const handleSaveForm = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!settings) return;
    await saveSettingsPatch(
      buildSettingsFormPatch(settings, testNumbersText),
      'WhatsApp automation settings saved.'
    );
  };

  const handleAddExclusion = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newExclPhone.trim()) return;
    setErrorMsg(null);
    setStatusMsg(null);
    try {
      const res = await postWhatsAppAction({
        action: 'add_exclusion',
        phone: newExclPhone.trim(),
        reason: newExclReason.trim()
      });
      if (!res?.ok) {
        setErrorMsg(res?.error || 'Could not add exclusion.');
        return;
      }
      setNewExclPhone('');
      setNewExclReason('');
      setStatusMsg('Number added to WhatsApp exclusions.');
      setExclusions(await fetchWhatsAppExclusions());
    } catch (err: any) {
      setErrorMsg(err?.message || 'Failed to add exclusion.');
    }
  };

  const handleRemoveExclusion = async (id: string) => {
    setErrorMsg(null);
    try {
      await removeWhatsAppExclusion(id);
      setExclusions((prev) => prev.filter((x) => x.id !== id));
    } catch (err: any) {
      setErrorMsg(err?.message || 'Failed to remove exclusion.');
    }
  };

  if (loading) {
    return (
      <div className="bg-white p-6 rounded-2xl border border-[#E6E6E3] text-xs text-[#6B6B66]">
        Loading WhatsApp automation configuration...
      </div>
    );
  }

  if (!settings) return null;

  return (
    <div className="bg-white p-6 rounded-2xl border border-[#E6E6E3] shadow-xs space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#E6E6E3] pb-4">
        <div>
          <h2 className="text-base font-bold text-[#1F1F1D]">
            WhatsApp Automation & Booking Controls (Admin Only)
          </h2>
          <p className="text-xs text-[#6B6B66]">
            Control the main automation switch, test mode, exclusions, curriculum link, call hours, and default assignee.
          </p>
        </div>

        {/* Main Switch with Confirmation */}
        <button
          type="button"
          onClick={handleToggleAutomation}
          disabled={saving}
          className={`px-4 py-2 rounded-[8px] text-xs font-semibold border transition-colors cursor-pointer ${
            settings.automation_enabled
              ? 'bg-[#ECFDF3] text-[#0A6F3D] border-[#ABEFC6]'
              : 'bg-[#FEF3F2] text-[#B42318] border-[#FECDCA]'
          }`}
        >
          {settings.automation_enabled ? 'Main Switch: ON (Click to Pause)' : 'Main Switch: OFF (Click to Enable)'}
        </button>
      </div>

      {/* Confirmation Modal for Turning Main Switch ON */}
      {confirmEnableOpen && (
        <div className="fixed inset-0 z-50 bg-black/40 flex items-center justify-center p-4">
          <div className="bg-white border border-[#E6E6E3] rounded-xl max-w-md w-full p-5 space-y-4 shadow-xl">
            <div className="flex items-start gap-3">
              <ShieldAlert className="w-5 h-5 text-[#B54708] shrink-0 mt-0.5" />
              <div className="space-y-1">
                <h3 className="text-sm font-bold text-[#1F1F1D]">
                  Turn ON WhatsApp Automation?
                </h3>
                <p className="text-xs text-[#6B6B66]">
                  {settings.test_mode
                    ? 'Test mode is currently ON — automatic messages will only be sent to your listed test numbers.'
                    : 'WARNING: Test mode is OFF — enabling this will send automatic WhatsApp replies to all incoming eligible leads.'}
                </p>
              </div>
            </div>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setConfirmEnableOpen(false)}
                className="px-3 py-1.5 rounded-[6px] border border-[#E6E6E3] text-xs font-medium text-[#1F1F1D] cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={confirmEnableAutomation}
                className="px-3 py-1.5 rounded-[6px] bg-[#0A6F3D] text-white text-xs font-semibold cursor-pointer"
              >
                Confirm & Turn ON
              </button>
            </div>
          </div>
        </div>
      )}

      {statusMsg && (
        <div className="px-3 py-2 rounded-[6px] bg-[#ECFDF3] border border-[#ABEFC6] text-xs text-[#0A6F3D] flex items-center gap-1.5">
          <Check className="w-4 h-4" />
          {statusMsg}
        </div>
      )}
      {errorMsg && (
        <div className="px-3 py-2 rounded-[6px] bg-[#FEF3F2] border border-[#FECDCA] text-xs text-[#B42318] flex items-center gap-1.5">
          <AlertTriangle className="w-4 h-4" />
          {errorMsg}
        </div>
      )}

      {/* Form-only template switch */}
      <div className="flex flex-wrap items-center justify-between gap-3 p-3 rounded-[8px] bg-[#F7F7F5] border border-[#E6E6E3] text-xs">
        <div className="min-w-0">
          <div className="font-semibold text-[#1F1F1D]">Message form leads who haven't written to us</div>
          <div className="text-[11px] text-[#6B6B66] break-all">
            Template: {settings.form_template_name || 'aipm_start_v1'} · 10 AM to 9 PM IST
          </div>
        </div>
        <button
          type="button"
          role="switch"
          aria-checked={settings.form_template_enabled}
          onClick={handleToggleFormTemplate}
          disabled={saving}
          className={`px-4 py-2 rounded-[8px] font-semibold border cursor-pointer disabled:opacity-50 ${
            settings.form_template_enabled
              ? 'bg-[#ECFDF3] text-[#0A6F3D] border-[#ABEFC6]'
              : 'bg-white text-[#6B6B66] border-[#E6E6E3]'
          }`}
        >
          {settings.form_template_enabled ? 'Template: ON' : 'Template: OFF'}
        </button>
      </div>

      {confirmTemplateOpen && (
        <div className="fixed inset-0 z-50 bg-black/40 flex items-center justify-center p-4">
          <div role="dialog" aria-modal="true" className="bg-white border border-[#E6E6E3] rounded-xl max-w-md w-full p-5 space-y-4 shadow-xl">
            <div className="flex items-start gap-3">
              <ShieldAlert className="w-5 h-5 text-[#B54708] shrink-0 mt-0.5" />
              <div className="space-y-1">
                <h3 className="text-sm font-bold text-[#1F1F1D]">Turn ON the form template?</h3>
                <p className="text-xs text-[#6B6B66]">{FORM_TEMPLATE_CONFIRM_TEXT}</p>
              </div>
            </div>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setConfirmTemplateOpen(false)}
                className="px-3 py-1.5 rounded-[6px] border border-[#E6E6E3] text-xs font-medium text-[#1F1F1D] cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={async () => {
                  setConfirmTemplateOpen(false);
                  await saveSwitch({ form_template_enabled: true }, 'Form template turned ON.');
                }}
                className="px-3 py-1.5 rounded-[6px] bg-[#0A6F3D] text-white text-xs font-semibold cursor-pointer"
              >
                Confirm & Turn ON
              </button>
            </div>
          </div>
        </div>
      )}

      <form onSubmit={handleSaveForm} className="space-y-4 text-xs">
        <div className="flex items-center justify-between p-3 rounded-[8px] bg-[#F7F7F5] border border-[#E6E6E3]">
          <div>
            <div className="font-semibold text-[#1F1F1D]">Test Mode</div>
            <div className="text-[11px] text-[#6B6B66]">
              When ON, only listed test numbers can receive any WhatsApp message (including staff replies).
            </div>
          </div>
          <input
            type="checkbox"
            checked={settings.test_mode}
            onChange={(e) => setSettings({ ...settings, test_mode: e.target.checked })}
            className="w-4 h-4 accent-[#0A6F3D] cursor-pointer"
          />
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <div className="space-y-1">
            <label className="font-semibold text-[#1F1F1D]">Test Numbers (comma or newline separated)</label>
            <textarea
              rows={2}
              value={testNumbersText}
              onChange={(e) => setTestNumbersText(e.target.value)}
              placeholder="+9198..., +6591..."
              className="w-full p-2.5 border border-[#E6E6E3] rounded-[6px] bg-white text-xs"
            />
          </div>

          <div className="space-y-1">
            <label className="font-semibold text-[#1F1F1D]">Curriculum Link (Step 3B)</label>
            <input
              type="url"
              value={settings.curriculum_link}
              onChange={(e) => setSettings({ ...settings, curriculum_link: e.target.value })}
              placeholder="https://..."
              className="w-full h-9 px-2.5 border border-[#E6E6E3] rounded-[6px] bg-white text-xs"
            />
          </div>

          <div className="space-y-1">
            <label className="font-semibold text-[#1F1F1D]">Call Hours Start (IST)</label>
            <input
              type="text"
              value={settings.call_hours_start}
              onChange={(e) => setSettings({ ...settings, call_hours_start: e.target.value })}
              placeholder="10:00"
              className="w-full h-9 px-2.5 border border-[#E6E6E3] rounded-[6px] bg-white text-xs"
            />
          </div>

          <div className="space-y-1">
            <label className="font-semibold text-[#1F1F1D]">Call Hours End (IST)</label>
            <input
              type="text"
              value={settings.call_hours_end}
              onChange={(e) => setSettings({ ...settings, call_hours_end: e.target.value })}
              placeholder="22:00"
              className="w-full h-9 px-2.5 border border-[#E6E6E3] rounded-[6px] bg-white text-xs"
            />
          </div>

          <div className="space-y-1">
            <label className="font-semibold text-[#1F1F1D]">Call Owner</label>
            <input
              type="text"
              value={settings.call_owner}
              onChange={(e) => setSettings({ ...settings, call_owner: e.target.value })}
              className="w-full h-9 px-2.5 border border-[#E6E6E3] rounded-[6px] bg-white text-xs"
            />
          </div>

          <div className="space-y-1">
            <label className="font-semibold text-[#1F1F1D]">Default Assignee</label>
            <select
              value={settings.default_assignee}
              onChange={(e) => setSettings({ ...settings, default_assignee: e.target.value })}
              className="w-full h-9 px-2.5 border border-[#E6E6E3] rounded-[6px] bg-white text-xs"
            >
              <option value="Yameen">Yameen</option>
              {salespeople
                .filter((r) => r.name !== 'Yameen')
                .map((rep) => (
                  <option key={rep.id} value={rep.name}>
                    {rep.name}
                  </option>
                ))}
            </select>
          </div>
        </div>

        <button
          type="submit"
          disabled={saving}
          className="px-4 py-2 rounded-[6px] bg-[#3B4BDB] text-white text-xs font-semibold hover:bg-[#2F3CC0] cursor-pointer disabled:opacity-50"
        >
          {saving ? 'Saving...' : 'Save WhatsApp Configuration'}
        </button>
      </form>

      {/* Exclusions Manager */}
      <div className="pt-4 border-t border-[#E6E6E3] space-y-3">
        <div className="text-xs font-bold text-[#1F1F1D]">
          Excluded Numbers ({exclusions.length})
        </div>
        <form onSubmit={handleAddExclusion} className="flex flex-wrap items-center gap-2">
          <input
            type="text"
            value={newExclPhone}
            onChange={(e) => setNewExclPhone(e.target.value)}
            placeholder="Phone (e.g. 9876543210 or +65...)"
            className="h-8 px-2.5 border border-[#E6E6E3] rounded-[6px] text-xs flex-1 min-w-[180px]"
          />
          <input
            type="text"
            value={newExclReason}
            onChange={(e) => setNewExclReason(e.target.value)}
            placeholder="Reason (optional)"
            className="h-8 px-2.5 border border-[#E6E6E3] rounded-[6px] text-xs flex-1 min-w-[140px]"
          />
          <button
            type="submit"
            className="inline-flex items-center gap-1 h-8 px-3 rounded-[6px] bg-[#1F1F1D] text-white text-xs font-semibold cursor-pointer"
          >
            <Plus className="w-3.5 h-3.5" />
            Add Exclusion
          </button>
        </form>

        {exclusions.length > 0 && (
          <div className="divide-y divide-[#E6E6E3] border border-[#E6E6E3] rounded-[8px] max-h-48 overflow-y-auto">
            {exclusions.map((ex) => (
              <div key={ex.id} className="flex items-center justify-between px-3 py-2 text-xs">
                <div>
                  <span className="font-semibold text-[#1F1F1D] tabular-nums">{ex.phone}</span>
                  {ex.reason && <span className="text-[#6B6B66] ml-2">— {ex.reason}</span>}
                </div>
                <button
                  type="button"
                  onClick={() => handleRemoveExclusion(ex.id)}
                  className="text-[#B42318] hover:bg-[#FEF3F2] p-1 rounded cursor-pointer"
                  title="Remove exclusion"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
};
