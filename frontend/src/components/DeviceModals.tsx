import React, { useEffect, useState } from "react";
import { Check, Copy, HelpCircle, Lock, Radio, Server, Terminal, X } from "lucide-react";
import type { DeviceDetail, ProfileSummary } from "../api/client";
import { copyToClipboard } from "../utils/snmpCli";

interface AddDeviceModalProps {
  open: boolean;
  busy: boolean;
  profiles: ProfileSummary[];
  initialPort: number;
  onClose: () => void;
  onSubmit: (data: { id: string; name: string; profile: string; port: number }) => Promise<void>;
}

export const AddDeviceModal: React.FC<AddDeviceModalProps> = ({
  open,
  busy,
  profiles,
  initialPort,
  onClose,
  onSubmit,
}) => {
  const [id, setId] = useState("");
  const [name, setName] = useState("");
  const [profile, setProfile] = useState(profiles[0]?.id || "cisco_router");
  const [port, setPort] = useState(initialPort);

  useEffect(() => {
    if (open) {
      setId("");
      setName("");
      setProfile(profiles[0]?.id || "cisco_router");
      setPort(initialPort);
    }
  }, [open, initialPort, profiles]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !busy) onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, busy, onClose]);

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 backdrop-blur-[2px] p-4"
      onClick={() => !busy && onClose()}
    >
      <form
        role="dialog"
        aria-modal="true"
        aria-labelledby="add-device-title"
        onClick={(e) => e.stopPropagation()}
        onSubmit={(e) => {
          e.preventDefault();
          onSubmit({ id, name, profile, port });
        }}
        className="animate-fade-scale-in w-full max-w-md rounded-xl border border-noc-borderStrong bg-noc-surface p-5 shadow-2xl space-y-4"
      >
        <div className="flex items-start justify-between gap-2">
          <div>
            <h3 id="add-device-title" className="text-base font-semibold text-white">
              Add Simulated Device
            </h3>
            <p className="text-xs text-slate-400 mt-0.5">
              Spawn a live UDP SNMP agent from a vendor YAML profile.
            </p>
          </div>
          <button
            type="button"
            disabled={busy}
            onClick={onClose}
            aria-label="Close modal"
            className="rounded-lg p-1 text-slate-400 hover:bg-noc-elevated hover:text-white transition"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="space-y-3 text-xs">
          <div>
            <label className="text-slate-300 font-medium">Device ID</label>
            <input
              required
              autoFocus
              value={id}
              onChange={(e) => setId(e.target.value)}
              placeholder="e.g. f5-lb-02"
              className="mt-1 w-full rounded-lg border border-noc-borderStrong bg-noc-inset px-3 py-2 font-mono text-slate-100 placeholder:text-slate-500"
            />
          </div>
          <div>
            <label className="text-slate-300 font-medium">Display Name</label>
            <input
              required
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="e.g. F5 BIG-IP DR 02"
              className="mt-1 w-full rounded-lg border border-noc-borderStrong bg-noc-inset px-3 py-2 text-slate-100 placeholder:text-slate-500"
            />
          </div>
          <div>
            <label className="text-slate-300 font-medium">Vendor Profile</label>
            <select
              value={profile}
              onChange={(e) => setProfile(e.target.value)}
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
              value={port}
              onChange={(e) => setPort(Number(e.target.value))}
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
            {busy ? "Starting Agent..." : "Create & Start"}
          </button>
        </div>
      </form>
    </div>
  );
};

interface EditDeviceModalProps {
  open: boolean;
  busy: boolean;
  device: DeviceDetail | null;
  simMode: string;
  onClose: () => void;
  onSubmit: (data: {
    name: string;
    bind_ip: string;
    display_ip: string;
    port: number;
    auto_start: boolean;
  }) => Promise<void>;
}

export const EditDeviceModal: React.FC<EditDeviceModalProps> = ({
  open,
  busy,
  device,
  simMode,
  onClose,
  onSubmit,
}) => {
  const [name, setName] = useState("");
  const [bindIp, setBindIp] = useState("0.0.0.0");
  const [displayIp, setDisplayIp] = useState("127.0.0.1");
  const [port, setPort] = useState(1161);
  const [autoStart, setAutoStart] = useState(true);

  useEffect(() => {
    if (open && device) {
      setName(device.name);
      setBindIp(device.bind_ip);
      setDisplayIp(device.display_ip);
      setPort(device.port);
      setAutoStart(device.auto_start ?? true);
    }
  }, [open, device]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !busy) onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, busy, onClose]);

  if (!open || !device) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 backdrop-blur-[2px] p-4"
      onClick={() => !busy && onClose()}
    >
      <form
        role="dialog"
        aria-modal="true"
        aria-labelledby="edit-device-title"
        onClick={(e) => e.stopPropagation()}
        onSubmit={(e) => {
          e.preventDefault();
          onSubmit({
            name,
            bind_ip: bindIp,
            display_ip: displayIp,
            port,
            auto_start: autoStart,
          });
        }}
        className="animate-fade-scale-in w-full max-w-md rounded-xl border border-noc-borderStrong bg-noc-surface p-5 shadow-2xl space-y-4"
      >
        <div className="flex items-center justify-between">
          <div>
            <h3 id="edit-device-title" className="text-base font-semibold text-white">
              Edit Device Settings
            </h3>
            <p className="font-mono text-[11px] text-slate-400">{device.id}</p>
          </div>
          <button
            type="button"
            disabled={busy}
            onClick={onClose}
            aria-label="Close modal"
            className="rounded-lg p-1 text-slate-400 hover:bg-noc-elevated hover:text-white transition"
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
              value={name}
              onChange={(e) => setName(e.target.value)}
              className="mt-1 w-full rounded-lg border border-noc-borderStrong bg-noc-inset px-3 py-2 text-slate-100"
            />
          </div>
          <div className="grid grid-cols-2 gap-2.5">
            <div>
              <label className="text-slate-300 font-medium">
                Bind IP{" "}
                {simMode === "hub" && <span className="text-[10px] text-slate-500">(Docker)</span>}
              </label>
              <input
                required
                disabled={simMode === "hub"}
                value={bindIp}
                onChange={(e) => setBindIp(e.target.value)}
                className="mt-1 w-full rounded-lg border border-noc-borderStrong bg-noc-inset px-3 py-2 font-mono text-slate-100 disabled:opacity-50"
              />
            </div>
            <div>
              <label className="text-slate-300 font-medium">Display IP</label>
              <input
                required
                value={displayIp}
                onChange={(e) => setDisplayIp(e.target.value)}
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
              value={port}
              onChange={(e) => setPort(Number(e.target.value))}
              className="mt-1 w-full rounded-lg border border-noc-borderStrong bg-noc-inset px-3 py-2 font-mono text-slate-100 disabled:opacity-50"
            />
          </div>
          <label className="flex items-center gap-2 text-slate-300 pt-1 cursor-pointer select-none">
            <input
              type="checkbox"
              checked={autoStart}
              onChange={(e) => setAutoStart(e.target.checked)}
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

interface AuthUnlockModalProps {
  open: boolean;
  error: string | null;
  onUnlock: (token: string) => Promise<void>;
}

export const AuthUnlockModal: React.FC<AuthUnlockModalProps> = ({ open, error, onUnlock }) => {
  const [token, setToken] = useState("");
  const [busy, setBusy] = useState(false);

  if (!open) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 backdrop-blur-sm p-4">
      <form
        role="dialog"
        aria-modal="true"
        aria-labelledby="auth-modal-title"
        onSubmit={async (e) => {
          e.preventDefault();
          setBusy(true);
          try {
            await onUnlock(token);
            setToken("");
          } finally {
            setBusy(false);
          }
        }}
        className="animate-fade-scale-in w-full max-w-sm rounded-xl border border-noc-borderStrong bg-noc-surface p-6 space-y-4 shadow-2xl"
      >
        <div className="flex items-center gap-3">
          <div className="h-9 w-9 shrink-0 rounded-lg bg-sky-500/15 border border-sky-500/35 flex items-center justify-center">
            <Lock className="w-4 h-4 text-sky-400" />
          </div>
          <div>
            <h3 id="auth-modal-title" className="text-base font-semibold text-white">
              Admin Token Required
            </h3>
            <p className="text-xs text-slate-400">
              Enter your SIM_ADMIN_TOKEN to unlock the control plane.
            </p>
          </div>
        </div>
        {error && (
          <div className="rounded-lg border border-rose-500/40 bg-rose-950/30 px-3 py-2 text-xs text-rose-300">
            {error}
          </div>
        )}
        <div>
          <label className="text-xs font-medium text-slate-400">Admin API Token</label>
          <input
            type="password"
            required
            autoFocus
            value={token}
            onChange={(e) => setToken(e.target.value)}
            placeholder="Paste SIM_ADMIN_TOKEN..."
            className="mt-1 w-full rounded-lg border border-noc-borderStrong bg-noc-inset px-3 py-2 font-mono text-xs text-slate-100"
          />
        </div>
        <button
          type="submit"
          disabled={busy}
          className="w-full rounded-lg bg-sky-600 px-4 py-2 text-xs font-semibold text-white hover:bg-sky-500 transition disabled:opacity-50"
        >
          {busy ? "Verifying..." : "Unlock Control Plane"}
        </button>
      </form>
    </div>
  );
};

interface QuickStartModalProps {
  open: boolean;
  simMode: string;
  isSinglePort161Mode: boolean;
  switchingMode: boolean;
  sampleEndpoint: string;
  onClose: () => void;
  onSwitchPortMode: (mode: "single_161" | "multi_port") => void;
  onOpenTraps: () => void;
  onNotify: (msg: string) => void;
}

export const QuickStartModal: React.FC<QuickStartModalProps> = ({
  open,
  simMode,
  isSinglePort161Mode,
  switchingMode,
  sampleEndpoint,
  onClose,
  onSwitchPortMode,
  onOpenTraps,
  onNotify,
}) => {
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 backdrop-blur-[2px] p-4"
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="quickstart-title"
        onClick={(e) => e.stopPropagation()}
        className="animate-fade-scale-in w-full max-w-lg rounded-xl border border-noc-borderStrong bg-noc-surface p-5 shadow-2xl space-y-4"
      >
        <div className="flex items-start justify-between gap-2">
          <div className="flex items-center gap-2.5">
            <div className="flex h-8 w-8 items-center justify-center rounded-lg border border-sky-500/35 bg-sky-500/15 text-sky-300">
              <HelpCircle className="w-4 h-4" />
            </div>
            <div>
              <h3 id="quickstart-title" className="text-base font-semibold text-white">
                Quick Start Guide
              </h3>
              <p className="text-xs text-slate-400">
                Connect your NMS to MV SNMP Simulator in 3 steps.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close guide"
            className="rounded-lg p-1 text-slate-400 hover:bg-noc-elevated hover:text-white"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="space-y-2.5 text-xs">
          <div className="rounded-lg border border-noc-border bg-noc-inset p-3 space-y-1.5">
            <div className="flex items-center gap-2 font-semibold text-slate-100">
              <Server className="w-3.5 h-3.5 text-sky-400" />
              1. Pick a device &amp; port mode
            </div>
            <p className="text-slate-400 leading-relaxed">
              Select any simulated device from the left rail. Use{" "}
              <strong className="text-slate-200">:161</strong> mode if your NMS requires standard
              UDP 161 (1 active device per IP), or{" "}
              <strong className="text-slate-200">1161+</strong> to run all devices concurrently.
            </p>
            {simMode === "standalone" && !isSinglePort161Mode && (
              <button
                type="button"
                disabled={switchingMode}
                onClick={() => onSwitchPortMode("single_161")}
                className="rounded-md border border-sky-500/40 bg-sky-500/15 px-2.5 py-1 text-[11px] font-medium text-sky-200 hover:bg-sky-500/25 transition disabled:opacity-50"
              >
                Switch to Standard Port 161
              </button>
            )}
          </div>

          <div className="rounded-lg border border-noc-border bg-noc-inset p-3 space-y-1.5">
            <div className="flex items-center gap-2 font-semibold text-slate-100">
              <Terminal className="w-3.5 h-3.5 text-emerald-400" />
              2. Point your NMS or CLI here
            </div>
            <p className="text-slate-400 leading-relaxed">
              Poll <code className="font-mono text-slate-200">{sampleEndpoint}</code> using SNMPv2c
              community <code className="font-mono text-slate-200">public</code> or SNMPv3 user{" "}
              <code className="font-mono text-slate-200">snmpadmin</code> (SHA / AES128).
            </p>
            <button
              type="button"
              onClick={async () => {
                if (await copyToClipboard(sampleEndpoint)) {
                  setCopied(true);
                  onNotify(`Copied endpoint ${sampleEndpoint}`);
                  setTimeout(() => setCopied(false), 1500);
                }
              }}
              className="inline-flex items-center gap-1.5 rounded-md border border-noc-borderStrong bg-noc-surface px-2.5 py-1 font-mono text-[11px] text-slate-200 hover:border-sky-500/40 hover:text-sky-300 transition"
            >
              {copied ? (
                <Check className="w-3 h-3 text-emerald-400" />
              ) : (
                <Copy className="w-3 h-3 text-slate-400" />
              )}
              Copy {sampleEndpoint}
            </button>
          </div>

          <div className="rounded-lg border border-noc-border bg-noc-inset p-3 space-y-1.5">
            <div className="flex items-center gap-2 font-semibold text-slate-100">
              <Radio className="w-3.5 h-3.5 text-amber-400" />
              3. Simulate faults &amp; verify traps
            </div>
            <p className="text-slate-400 leading-relaxed">
              Adjust live gauges in <strong className="text-slate-200">Controls</strong>, inject
              outages in <strong className="text-slate-200">Faults &amp; Chaos</strong>, or add your
              NMS receiver under <strong className="text-slate-200">Traps</strong>. Use{" "}
              <kbd className="rounded border border-noc-borderStrong bg-noc-surface px-1 py-px font-mono text-[10px]">
                Ctrl K
              </kbd>{" "}
              anytime to jump quickly.
            </p>
            <button
              type="button"
              onClick={() => {
                onClose();
                onOpenTraps();
              }}
              className="rounded-md border border-amber-500/35 bg-amber-500/15 px-2.5 py-1 text-[11px] font-medium text-amber-200 hover:bg-amber-500/25 transition"
            >
              Open Trap Studio →
            </button>
          </div>
        </div>

        <div className="flex justify-end">
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg bg-sky-600 px-4 py-1.5 text-xs font-semibold text-white hover:bg-sky-500 transition"
          >
            Got it
          </button>
        </div>
      </div>
    </div>
  );
};
