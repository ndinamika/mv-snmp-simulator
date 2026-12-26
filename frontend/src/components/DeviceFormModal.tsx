import React, { useEffect, useRef } from "react";
import { X } from "lucide-react";
import type { ProfileSummary } from "../api/client";

export interface NewDeviceForm {
  id: string;
  name: string;
  profile: string;
  port: number;
}

export interface EditDeviceForm {
  name: string;
  bind_ip: string;
  display_ip: string;
  port: number;
  auto_start: boolean;
}

function useModalFocusTrap(open: boolean, busy: boolean, onClose: () => void) {
  const ref = useRef<HTMLFormElement | null>(null);
  const prevFocusRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    if (!open) return;
    prevFocusRef.current = document.activeElement as HTMLElement | null;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !busy) {
        onClose();
        return;
      }
      if (e.key === "Tab" && ref.current) {
        const items = Array.from(
          ref.current.querySelectorAll<HTMLElement>(
            'button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'
          )
        );
        if (items.length === 0) return;
        const first = items[0];
        const last = items[items.length - 1];
        if (e.shiftKey && document.activeElement === first) {
          e.preventDefault();
          last.focus();
        } else if (!e.shiftKey && document.activeElement === last) {
          e.preventDefault();
          first.focus();
        }
      }
    };
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("keydown", onKey);
      prevFocusRef.current?.focus?.();
    };
  }, [open, busy, onClose]);

  return ref;
}

interface AddProps {
  open: boolean;
  busy: boolean;
  form: NewDeviceForm;
  profiles: ProfileSummary[];
  onChange: (next: NewDeviceForm) => void;
  onSubmit: (e: React.FormEvent) => void;
  onClose: () => void;
}

export const AddDeviceModal: React.FC<AddProps> = ({
  open,
  busy,
  form,
  profiles,
  onChange,
  onSubmit,
  onClose,
}) => {
  const formRef = useModalFocusTrap(open, busy, onClose);
  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 backdrop-blur-[2px] p-4"
      onClick={() => !busy && onClose()}
    >
      <form
        ref={formRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="add-device-title"
        onClick={(e) => e.stopPropagation()}
        onSubmit={onSubmit}
        className="animate-fade-scale-in w-full max-w-md rounded-xl border border-noc-borderStrong bg-noc-surface p-5 shadow-2xl space-y-4"
      >
        <div className="flex items-center justify-between">
          <div>
            <h3 id="add-device-title" className="text-base font-bold text-white">
              Add Simulated Device
            </h3>
            <p className="text-[11px] text-slate-400 mt-0.5">
              Spawns a live UDP SNMP agent using a vendor YAML profile.
            </p>
          </div>
          <button
            type="button"
            disabled={busy}
            onClick={onClose}
            aria-label="Close modal"
            className="rounded-md p-1 text-slate-400 hover:bg-white/5 hover:text-white transition"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
        <div className="space-y-3 text-xs">
          <div>
            <label className="text-slate-300 font-medium">Device ID (unique slug)</label>
            <input
              required
              autoFocus
              value={form.id}
              onChange={(e) => onChange({ ...form, id: e.target.value })}
              placeholder="e.g. f5-lb-02"
              className="mt-1 w-full rounded-lg border border-noc-borderStrong bg-noc-inset px-3 py-2 font-mono text-slate-100 placeholder:text-slate-500"
            />
          </div>
          <div>
            <label className="text-slate-300 font-medium">Display Name</label>
            <input
              required
              value={form.name}
              onChange={(e) => onChange({ ...form, name: e.target.value })}
              placeholder="e.g. F5 BIG-IP DR 02"
              className="mt-1 w-full rounded-lg border border-noc-borderStrong bg-noc-inset px-3 py-2 text-slate-100 placeholder:text-slate-500"
            />
          </div>
          <div>
            <label className="text-slate-300 font-medium">Vendor Profile Template</label>
            <select
              value={form.profile}
              onChange={(e) => onChange({ ...form, profile: e.target.value })}
              className="mt-1 w-full rounded-lg border border-noc-borderStrong bg-noc-inset px-3 py-2 text-slate-100"
            >
              {profiles.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.vendor} — {p.device_type} ({p.id})
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className="text-slate-300 font-medium">UDP Listening Port</label>
            <input
              type="number"
              min={1}
              max={65535}
              required
              value={form.port}
              onChange={(e) => onChange({ ...form, port: Number(e.target.value) })}
              className="mt-1 w-full rounded-lg border border-noc-borderStrong bg-noc-inset px-3 py-2 font-mono text-slate-100"
            />
          </div>
        </div>
        <div className="flex justify-end gap-2 pt-2">
          <button
            type="button"
            disabled={busy}
            onClick={onClose}
            className="rounded-lg border border-noc-borderStrong bg-noc-inset px-3.5 py-2 text-xs font-medium text-slate-300 hover:bg-noc-elevated hover:text-white transition"
          >
            Cancel
          </button>
          <button
            type="submit"
            disabled={busy}
            className="rounded-lg bg-sky-600 px-4 py-2 text-xs font-semibold text-white hover:bg-sky-500 transition disabled:opacity-50"
          >
            {busy ? "Starting Agent..." : "Create & Start Agent"}
          </button>
        </div>
      </form>
    </div>
  );
};

interface EditProps {
  open: boolean;
  deviceId: string | null;
  busy: boolean;
  simMode: string;
  form: EditDeviceForm;
  onChange: (next: EditDeviceForm) => void;
  onSubmit: (e: React.FormEvent) => void;
  onClose: () => void;
}

export const EditDeviceModal: React.FC<EditProps> = ({
  open,
  deviceId,
  busy,
  simMode,
  form,
  onChange,
  onSubmit,
  onClose,
}) => {
  const formRef = useModalFocusTrap(open, busy, onClose);
  if (!open || !deviceId) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 backdrop-blur-[2px] p-4"
      onClick={() => !busy && onClose()}
    >
      <form
        ref={formRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="edit-device-title"
        onClick={(e) => e.stopPropagation()}
        onSubmit={onSubmit}
        className="animate-fade-scale-in w-full max-w-md rounded-xl border border-noc-borderStrong bg-noc-surface p-5 shadow-2xl space-y-4"
      >
        <div className="flex items-center justify-between">
          <h3 id="edit-device-title" className="text-base font-bold text-white">
            Edit Device ({deviceId})
          </h3>
          <button
            type="button"
            disabled={busy}
            onClick={onClose}
            aria-label="Close modal"
            className="rounded-md p-1 text-slate-400 hover:bg-white/5 hover:text-white transition"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
        <div className="space-y-3 text-xs">
          <div>
            <label className="text-slate-300 font-medium">Display Name</label>
            <input
              required
              autoFocus
              value={form.name}
              onChange={(e) => onChange({ ...form, name: e.target.value })}
              className="mt-1 w-full rounded-lg border border-noc-borderStrong bg-noc-inset px-3 py-2 text-slate-100"
            />
          </div>
          <div className="grid grid-cols-2 gap-2.5">
            <div>
              <label className="text-slate-300 font-medium">
                Bind IP{" "}
                {simMode === "hub" && (
                  <span className="text-[10px] text-slate-500">(Docker)</span>
                )}
              </label>
              <input
                required
                disabled={simMode === "hub"}
                value={form.bind_ip}
                onChange={(e) => onChange({ ...form, bind_ip: e.target.value })}
                className="mt-1 w-full rounded-lg border border-noc-borderStrong bg-noc-inset px-3 py-2 font-mono text-slate-100 disabled:opacity-50"
              />
            </div>
            <div>
              <label className="text-slate-300 font-medium">Display IP</label>
              <input
                required
                value={form.display_ip}
                onChange={(e) => onChange({ ...form, display_ip: e.target.value })}
                className="mt-1 w-full rounded-lg border border-noc-borderStrong bg-noc-inset px-3 py-2 font-mono text-slate-100"
              />
            </div>
          </div>
          <div>
            <label className="text-slate-300 font-medium">
              UDP Listening Port{" "}
              {simMode === "hub" && (
                <span className="text-[10px] text-slate-500">(Container-managed)</span>
              )}
            </label>
            <input
              type="number"
              min={1}
              max={65535}
              required
              disabled={simMode === "hub"}
              value={form.port}
              onChange={(e) => onChange({ ...form, port: Number(e.target.value) })}
              className="mt-1 w-full rounded-lg border border-noc-borderStrong bg-noc-inset px-3 py-2 font-mono text-slate-100 disabled:opacity-50"
            />
          </div>
          <label className="flex items-center gap-2 text-slate-300 pt-1 cursor-pointer select-none">
            <input
              type="checkbox"
              checked={form.auto_start}
              onChange={(e) => onChange({ ...form, auto_start: e.target.checked })}
              className="rounded border-slate-600 bg-slate-800 text-sky-500"
            />
            Auto-start SNMP agent on server startup
          </label>
        </div>
        <div className="flex justify-end gap-2 pt-2">
          <button
            type="button"
            disabled={busy}
            onClick={onClose}
            className="rounded-lg border border-noc-borderStrong bg-noc-inset px-3.5 py-2 text-xs font-medium text-slate-300 hover:bg-noc-elevated hover:text-white transition"
          >
            Cancel
          </button>
          <button
            type="submit"
            disabled={busy}
            className="rounded-lg bg-sky-600 px-4 py-2 text-xs font-semibold text-white hover:bg-sky-500 transition disabled:opacity-50"
          >
            {busy ? "Saving..." : "Save Changes"}
          </button>
        </div>
      </form>
    </div>
  );
};
