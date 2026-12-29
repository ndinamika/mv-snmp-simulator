import React, { useEffect, useRef, useState } from "react";
import {
  Activity,
  AlertTriangle,
  ArrowRightLeft,
  Check,
  Copy,
  MoreHorizontal,
  Pencil,
  Play,
  Radio,
  RotateCcw,
  Square,
  Terminal,
  Trash2,
  WifiOff,
  Zap,
} from "lucide-react";
import type { DeviceDetail, DeviceSummary } from "../api/client";
import {
  analyzeMetric,
  buildSnmpWalkCommand,
  copyToClipboard,
  formatCliCopyToast,
  getSnmpCliCopyMeta,
  resolveDisplayHost,
} from "../utils/snmpCli";
import { DeviceIcon } from "./DeviceCard";

interface Props {
  device: DeviceDetail;
  conflictHolder: DeviceSummary | null;
  simMode: string;
  onToggleRun: () => Promise<void>;
  onResetBaseline: () => Promise<void>;
  onEdit: () => void;
  onDelete: () => void;
  onNotify: (msg: string) => void;
}

export const DeviceHeader: React.FC<Props> = ({
  device,
  conflictHolder,
  simMode,
  onToggleRun,
  onResetBaseline,
  onEdit,
  onDelete,
  onNotify,
}) => {
  const [menuOpen, setMenuOpen] = useState(false);
  const [toggleBusy, setToggleBusy] = useState(false);
  const [copiedKey, setCopiedKey] = useState<"ep" | "cli" | null>(null);

  const menuRef = useRef<HTMLDivElement | null>(null);
  const menuTriggerRef = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    setMenuOpen(false);
  }, [device.id]);

  useEffect(() => {
    if (!menuOpen) return;
    const handleMouseDown = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        setMenuOpen(false);
      }
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setMenuOpen(false);
        menuTriggerRef.current?.focus();
      }
    };
    document.addEventListener("mousedown", handleMouseDown);
    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("mousedown", handleMouseDown);
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [menuOpen]);

  const handleLifecycleClick = async () => {
    if (toggleBusy) return;
    setToggleBusy(true);
    try {
      await onToggleRun();
    } finally {
      setToggleBusy(false);
    }
  };

  const displayEndpoint = `${resolveDisplayHost(device)}:${device.port}`;
  const hasBlackhole = Boolean(device.chaos?.blackhole);
  const hasChaos =
    !hasBlackhole &&
    ((device.chaos?.latency_ms ?? 0) > 0 || (device.chaos?.packet_loss_pct ?? 0) > 0);
  const metricsEntries = Object.entries(device.metrics);

  const handleCopy = async (key: "ep" | "cli", text: string, label: string) => {
    if (await copyToClipboard(text)) {
      setCopiedKey(key);
      onNotify(label);
      setTimeout(() => setCopiedKey((cur) => (cur === key ? null : cur)), 1500);
    }
  };

  return (
    <div className="noc-card overflow-visible">
      {/* Top Row: Identity + Quick Copy + Lifecycle Control */}
      <div className="flex flex-wrap items-center justify-between gap-2.5 px-4 py-2.5">
        <div className="flex items-center gap-3 min-w-0">
          <div className="relative flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-noc-borderStrong bg-noc-inset text-sky-300">
            <DeviceIcon role={device.device_type} className="w-5 h-5" />
            <span
              className={`absolute -bottom-0.5 -right-0.5 h-3 w-3 rounded-full border-2 border-noc-surface ${
                device.running ? "bg-emerald-400" : "bg-slate-600"
              }`}
            />
          </div>

          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h1
                className="text-base sm:text-lg font-bold tracking-tight leading-snug text-white break-words"
                title={device.name}
              >
                {device.name}
              </h1>
              <span
                className={`inline-flex items-center gap-1.5 rounded-full border px-2 py-0.5 text-[10px] font-semibold ${
                  device.running
                    ? "border-emerald-500/35 bg-emerald-500/15 text-emerald-300"
                    : "border-slate-700 bg-slate-800 text-slate-400"
                }`}
              >
                <span
                  className={`h-1.5 w-1.5 rounded-full ${
                    device.running ? "bg-emerald-400" : "bg-slate-500"
                  }`}
                />
                {device.running ? "Online" : "Stopped"}
              </span>
              {hasBlackhole && (
                <span className="inline-flex items-center gap-1 rounded-full border border-amber-500/40 bg-amber-500/20 px-2 py-0.5 text-[10px] font-semibold text-amber-300">
                  <WifiOff className="w-3 h-3" /> Blackhole
                </span>
              )}
              {hasChaos && (
                <span className="inline-flex items-center gap-1 rounded-full border border-amber-500/40 bg-amber-500/15 px-2 py-0.5 font-mono text-[10px] font-medium text-amber-300">
                  <Zap className="w-3 h-3" />
                  {device.chaos?.latency_ms ? `${device.chaos.latency_ms}ms` : ""}
                  {device.chaos?.latency_ms && device.chaos?.packet_loss_pct ? " · " : ""}
                  {device.chaos?.packet_loss_pct ? `${device.chaos.packet_loss_pct}% loss` : ""}
                </span>
              )}
            </div>
            <p className="text-xs text-slate-400 truncate mt-0.5" title={device.platform}>
              {device.vendor} {device.device_type} · {device.platform}
            </p>
          </div>
        </div>

        {/* Right Actions */}
        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={() => handleCopy("ep", displayEndpoint, `Copied endpoint ${displayEndpoint}`)}
            title="Copy UDP endpoint"
            className="inline-flex items-center gap-1.5 rounded-lg border border-noc-border bg-noc-code px-2.5 py-1.5 font-mono text-xs text-slate-200 hover:border-sky-500/40 hover:text-sky-300 transition"
          >
            <span>UDP {displayEndpoint}</span>
            {copiedKey === "ep" ? (
              <Check className="w-3 h-3 text-emerald-400" />
            ) : (
              <Copy className="w-3 h-3 text-slate-500" />
            )}
          </button>

          <button
            type="button"
            onClick={() => {
              const meta = getSnmpCliCopyMeta("WALK");
              const cmd = buildSnmpWalkCommand(device);
              handleCopy(
                "cli",
                cmd,
                formatCliCopyToast(`${meta.toast} for ${device.name}`, cmd)
              );
            }}
            title={getSnmpCliCopyMeta("WALK").tooltip}
            className="inline-flex items-center gap-1.5 rounded-lg border border-noc-borderStrong bg-noc-inset px-2.5 py-1.5 text-xs font-medium text-slate-300 hover:border-sky-500/40 hover:text-sky-300 transition"
          >
            {copiedKey === "cli" ? (
              <Check className="w-3.5 h-3.5 text-emerald-400" />
            ) : (
              <Terminal className="w-3.5 h-3.5" />
            )}
            <span className="hidden sm:inline">snmpwalk</span>
          </button>

          <button
            type="button"
            disabled={toggleBusy}
            onClick={handleLifecycleClick}
            className={`inline-flex items-center gap-1.5 rounded-lg px-3.5 py-1.5 text-xs font-semibold transition disabled:opacity-50 ${
              device.running
                ? "bg-rose-600/90 hover:bg-rose-600 text-white"
                : conflictHolder
                ? "bg-sky-600 hover:bg-sky-500 text-white"
                : "bg-emerald-600 hover:bg-emerald-500 text-white"
            }`}
          >
            {device.running ? (
              <>
                <Square className="w-3 h-3 fill-current" /> Stop
              </>
            ) : conflictHolder ? (
              <>
                <ArrowRightLeft className="w-3.5 h-3.5" /> Activate :{device.port}
              </>
            ) : (
              <>
                <Play className="w-3 h-3 fill-current" /> Start
              </>
            )}
          </button>

          <div ref={menuRef} className="relative">
            <button
              ref={menuTriggerRef}
              type="button"
              aria-label="More device actions"
              aria-haspopup="menu"
              aria-expanded={menuOpen}
              onClick={() => setMenuOpen((o) => !o)}
              className={`rounded-lg border p-1.5 transition ${
                menuOpen
                  ? "border-noc-borderStrong bg-noc-elevated text-white"
                  : "border-noc-borderStrong bg-noc-inset text-slate-300 hover:bg-noc-elevated hover:text-white"
              }`}
              title="More device actions"
            >
              <MoreHorizontal className="w-4 h-4" />
            </button>

            {menuOpen && (
              <div
                role="menu"
                aria-label="Device actions"
                className="animate-fade-scale-in absolute right-0 top-full z-40 mt-1.5 w-48 rounded-xl border border-noc-borderStrong bg-noc-surface p-1 shadow-2xl"
              >
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setMenuOpen(false);
                    onEdit();
                  }}
                  className="w-full flex items-center gap-2 rounded-lg px-2.5 py-2 text-left text-xs font-medium text-slate-200 hover:bg-noc-elevated hover:text-white transition"
                >
                  <Pencil className="w-3.5 h-3.5 text-slate-400" />
                  Edit Settings
                </button>

                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setMenuOpen(false);
                    onResetBaseline();
                  }}
                  className="w-full flex items-center gap-2 rounded-lg px-2.5 py-2 text-left text-xs font-medium text-slate-200 hover:bg-noc-elevated hover:text-white transition"
                >
                  <RotateCcw className="w-3.5 h-3.5 text-slate-400" />
                  Reset OIDs to Baseline
                </button>

                {simMode !== "hub" && (
                  <>
                    <div role="separator" className="my-1 border-t border-noc-border" />
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setMenuOpen(false);
                        onDelete();
                      }}
                      className="w-full flex items-center gap-2 rounded-lg px-2.5 py-2 text-left text-xs font-medium text-rose-400 hover:bg-rose-500/15 hover:text-rose-300 transition"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                      Delete Device
                    </button>
                  </>
                )}
              </div>
            )}
          </div>
        </div>
      </div>

      {/* Bottom Row: Integrated Live Telemetry & Traffic Summary */}
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1.5 border-t border-noc-border/80 bg-noc-inset/60 px-4 py-2 rounded-b-xl text-xs">
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
          {metricsEntries.map(([k, m]) => {
            const sem = analyzeMetric(m.display);
            const valueColor =
              sem.tone === "critical"
                ? "text-rose-400"
                : sem.tone === "warning"
                ? "text-amber-400"
                : sem.tone === "healthy" && sem.hasStatusDot
                ? "text-emerald-300"
                : "text-slate-100";
            const dotColor =
              sem.tone === "critical"
                ? "bg-rose-400"
                : sem.tone === "warning"
                ? "bg-amber-400"
                : "bg-emerald-400";

            return (
              <div key={k} className="flex items-center gap-1.5">
                <span className="text-[11px] text-slate-400">{m.label}</span>
                {sem.hasStatusDot && (
                  <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${dotColor}`} />
                )}
                <span className={`font-mono font-semibold tabular-nums ${valueColor}`}>
                  {m.display}
                </span>
              </div>
            );
          })}
        </div>

        <div className="flex items-center gap-3.5 font-mono text-[11px] tabular-nums text-slate-400">
          <span className="inline-flex items-center gap-1">
            <Activity className="w-3.5 h-3.5 text-sky-400" />
            <strong className="text-slate-200">{device.poll_count}</strong> polls
          </span>
          <span className="inline-flex items-center gap-1">
            <Radio className="w-3.5 h-3.5 text-amber-400" />
            <strong className="text-slate-200">{device.trap_count}</strong> traps
          </span>
          {device.active_scenarios.length > 0 && (
            <span className="inline-flex items-center gap-1 rounded-full border border-amber-500/35 bg-amber-500/15 px-2 py-0.5 font-sans text-[10px] font-semibold text-amber-300">
              <AlertTriangle className="w-3 h-3" />
              {device.active_scenarios.length} active fault
              {device.active_scenarios.length === 1 ? "" : "s"}
            </span>
          )}
        </div>
      </div>
    </div>
  );
};
