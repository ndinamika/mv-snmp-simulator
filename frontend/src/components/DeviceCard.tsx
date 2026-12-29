import React, { useState } from "react";
import {
  Activity,
  AlertTriangle,
  ArrowRightLeft,
  Check,
  Copy,
  Network,
  Play,
  Radio,
  Router,
  Server,
  Shield,
  Square,
  Terminal,
  Wifi,
  WifiOff,
  Zap,
} from "lucide-react";
import type { DeviceSummary } from "../api/client";
import {
  analyzeMetric,
  buildSnmpWalkCommand,
  copyToClipboard,
  formatCliCopyToast,
  getSnmpCliCopyMeta,
  resolveDisplayHost,
} from "../utils/snmpCli";

const VENDOR_ICON_BG: Record<string, string> = {
  Cisco: "bg-sky-500/10 border-sky-500/25 text-sky-300",
  F5: "bg-rose-500/10 border-rose-500/25 text-rose-300",
  "Check Point": "bg-teal-500/10 border-teal-500/25 text-teal-300",
};

export function DeviceIcon({ role, className = "w-5 h-5" }: { role: string; className?: string }) {
  switch (role) {
    case "Firewall":
      return <Shield className={className} />;
    case "Router":
      return <Router className={className} />;
    case "Switch":
      return <Network className={className} />;
    case "WLC":
      return <Wifi className={className} />;
    case "Load Balancer":
      return <Server className={className} />;
    default:
      return <Activity className={className} />;
  }
}

interface Props {
  device: DeviceSummary;
  onSelect: (id: string) => void;
  onToggleRun: (device: DeviceSummary) => void;
  onNotify?: (msg: string) => void;
  portConflictHolder?: DeviceSummary | null;
}

export const DeviceCard: React.FC<Props> = ({
  device,
  onSelect,
  onToggleRun,
  onNotify,
  portConflictHolder,
}) => {
  const [copiedKey, setCopiedKey] = useState<"endpoint" | "cli" | null>(null);

  const iconBg =
    VENDOR_ICON_BG[device.vendor] || "bg-slate-800 border-slate-700 text-slate-300";
  const hasFault = device.active_scenarios.length > 0;
  const isUnreachable = device.reachable === false;
  const hasBlackhole = Boolean(device.chaos?.blackhole);
  const hasChaos =
    !hasBlackhole &&
    ((device.chaos?.latency_ms ?? 0) > 0 || (device.chaos?.packet_loss_pct ?? 0) > 0);
  const endpoint = `${resolveDisplayHost(device)}:${device.port}`;

  const handleCopy = async (e: React.MouseEvent, key: "endpoint" | "cli") => {
    e.stopPropagation();
    const text = key === "endpoint" ? endpoint : buildSnmpWalkCommand(device);
    const cliMeta = getSnmpCliCopyMeta("WALK");
    const ok = await copyToClipboard(text);
    if (ok) {
      setCopiedKey(key);
      onNotify?.(
        key === "endpoint"
          ? `Copied endpoint ${endpoint}`
          : formatCliCopyToast(`${cliMeta.toast} for ${device.name}`, text)
      );
      setTimeout(() => setCopiedKey((cur) => (cur === key ? null : cur)), 1600);
    }
  };

  return (
    <article
      aria-disabled={isUnreachable}
      onClick={(e) => {
        if (isUnreachable) return;
        const target = e.target as HTMLElement;
        if (target.closest("button, a, input, select, textarea")) return;
        onSelect(device.id);
      }}
      className={`group flex flex-col justify-between rounded-xl border bg-noc-surface p-4 transition-colors duration-150 ${
        isUnreachable
          ? "cursor-not-allowed border-rose-500/50 opacity-80"
          : hasFault || hasBlackhole || hasChaos
          ? "cursor-pointer border-amber-500/50 hover:border-amber-400/70"
          : !device.running
          ? "cursor-pointer border-noc-border opacity-85 hover:opacity-100 hover:border-noc-borderStrong"
          : "cursor-pointer border-noc-border hover:border-sky-500/50"
      }`}
    >
      <div>
        {/* Header */}
        <div className="flex items-start justify-between gap-2.5">
          <div className="flex items-center gap-3 min-w-0">
            <div
              className={`relative flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border ${iconBg}`}
            >
              <DeviceIcon role={device.device_type} className="w-4 h-4" />
              <span
                className={`absolute -bottom-0.5 -right-0.5 h-2.5 w-2.5 rounded-full border-2 border-noc-surface ${
                  isUnreachable
                    ? "bg-rose-400"
                    : device.running
                    ? "bg-emerald-400"
                    : "bg-slate-600"
                }`}
              />
            </div>
            <div className="min-w-0">
              <button
                type="button"
                disabled={isUnreachable}
                onClick={() => onSelect(device.id)}
                className="block max-w-full text-left font-semibold text-sm leading-snug text-slate-100 break-words group-hover:text-sky-300 transition-colors disabled:cursor-not-allowed"
                title={device.name}
              >
                {device.name}
              </button>
              <p className="text-[11px] text-slate-400 truncate" title={device.platform}>
                {device.vendor} · {device.device_type}
              </p>
            </div>
          </div>

          {isUnreachable ? (
            <span className="inline-flex shrink-0 items-center gap-1 rounded-full border border-rose-500/40 bg-rose-500/15 px-2 py-0.5 text-[10px] font-semibold text-rose-300">
              Unreachable
            </span>
          ) : (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onToggleRun(device);
              }}
              title={
                device.running
                  ? "Stop SNMP Agent"
                  : portConflictHolder
                  ? `Stop ${portConflictHolder.name} and activate on UDP :${device.port}`
                  : "Start SNMP Agent"
              }
              aria-label={
                device.running
                  ? `Stop ${device.name}`
                  : portConflictHolder
                  ? `Activate ${device.name} on UDP ${device.port}`
                  : `Start ${device.name}`
              }
              className={`inline-flex h-7 shrink-0 items-center justify-center gap-1 rounded-lg border px-2 text-[11px] font-medium transition ${
                device.running
                  ? "border-noc-borderStrong bg-noc-inset text-slate-300 hover:border-rose-500/50 hover:bg-rose-500/15 hover:text-rose-300"
                  : portConflictHolder
                  ? "border-sky-500/40 bg-sky-500/15 text-sky-300 hover:bg-sky-500/25"
                  : "border-emerald-500/40 bg-emerald-500/15 text-emerald-300 hover:bg-emerald-500/25"
              }`}
            >
              {device.running ? (
                <>
                  <Square className="w-2.5 h-2.5 fill-current" /> Stop
                </>
              ) : portConflictHolder ? (
                <>
                  <ArrowRightLeft className="w-3 h-3" /> Activate
                </>
              ) : (
                <>
                  <Play className="w-2.5 h-2.5 fill-current" /> Start
                </>
              )}
            </button>
          )}
        </div>

        {isUnreachable && device.error && (
          <div className="mt-2.5 rounded-lg border border-rose-500/35 bg-rose-950/30 px-2.5 py-1.5 text-[11px] text-rose-300">
            {device.error}
          </div>
        )}

        {/* Endpoint & CLI Bar */}
        <div className="mt-3 flex items-center justify-between gap-2 rounded-lg border border-noc-border/80 bg-noc-code px-2.5 py-1.5 text-[11px]">
          <button
            type="button"
            onClick={(e) => handleCopy(e, "endpoint")}
            title={`Copy UDP endpoint ${endpoint}`}
            className="inline-flex items-center gap-1.5 font-mono text-slate-200 hover:text-sky-300 transition min-w-0"
          >
            <span className="truncate">{endpoint}</span>
            {copiedKey === "endpoint" ? (
              <Check className="w-3 h-3 shrink-0 text-emerald-400" />
            ) : (
              <Copy className="w-3 h-3 shrink-0 text-slate-500" />
            )}
          </button>

          <div className="flex items-center gap-1.5 shrink-0">
            {hasBlackhole && (
              <span className="inline-flex items-center gap-0.5 rounded bg-amber-500/20 px-1.5 py-0.5 text-[10px] font-semibold text-amber-300">
                <WifiOff className="w-2.5 h-2.5" /> Blackhole
              </span>
            )}
            {hasChaos && (
              <span className="inline-flex items-center gap-0.5 rounded bg-amber-500/15 px-1.5 py-0.5 font-mono text-[10px] text-amber-300">
                <Zap className="w-2.5 h-2.5" />
                {device.chaos?.latency_ms ? `${device.chaos.latency_ms}ms` : `${device.chaos?.packet_loss_pct}%`}
              </span>
            )}
            <button
              type="button"
              onClick={(e) => handleCopy(e, "cli")}
              title={getSnmpCliCopyMeta("WALK").tooltip}
              aria-label={getSnmpCliCopyMeta("WALK").tooltip}
              className="rounded border border-noc-border bg-noc-inset p-1 text-slate-400 hover:border-sky-500/40 hover:text-sky-300 transition"
            >
              {copiedKey === "cli" ? (
                <Check className="w-3 h-3 text-emerald-400" />
              ) : (
                <Terminal className="w-3 h-3" />
              )}
            </button>
          </div>
        </div>

        {/* Metrics Grid */}
        <div className="mt-3 grid grid-cols-2 gap-2">
          {Object.entries(device.metrics).map(([k, m]) => {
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
            const barColor =
              sem.tone === "critical"
                ? "bg-rose-500"
                : sem.tone === "warning"
                ? "bg-amber-400"
                : "bg-sky-400";

            return (
              <div key={k} className="rounded-lg bg-noc-elevated/80 px-2.5 py-2">
                <div className="text-[10px] font-medium text-slate-400 truncate">{m.label}</div>
                <div className="mt-0.5 flex items-center gap-1.5 min-w-0">
                  {sem.hasStatusDot && (
                    <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${dotColor}`} />
                  )}
                  <span
                    className={`text-xs font-semibold font-mono tabular-nums truncate ${valueColor}`}
                    title={m.display}
                  >
                    {m.display}
                  </span>
                </div>
                {sem.percent !== null && (
                  <div className="mt-1.5 h-1 w-full overflow-hidden rounded-full bg-slate-800">
                    <div
                      className={`h-full rounded-full transition-all duration-300 ${barColor}`}
                      style={{ width: `${sem.percent}%` }}
                    />
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </div>

      {/* Footer */}
      <div className="mt-3 pt-2.5 border-t border-noc-border/80 flex items-center justify-between text-[11px] text-slate-400">
        <div className="flex items-center gap-3 font-mono tabular-nums">
          <span className="inline-flex items-center gap-1" title="SNMP Polls">
            <Activity className="w-3 h-3 text-sky-400" /> {device.poll_count}
          </span>
          <span className="inline-flex items-center gap-1" title="SNMP Traps">
            <Radio className="w-3 h-3 text-amber-400" /> {device.trap_count}
          </span>
          <span className="text-slate-500">{device.oid_count} OIDs</span>
        </div>

        {hasFault ? (
          <span className="inline-flex items-center gap-1 rounded-full bg-amber-500/15 border border-amber-500/35 px-2 py-0.5 text-[10px] font-semibold text-amber-300">
            <AlertTriangle className="w-2.5 h-2.5" />
            {device.active_scenarios.length} fault{device.active_scenarios.length > 1 ? "s" : ""}
          </span>
        ) : device.running ? (
          <span className="text-emerald-400 font-medium">Online</span>
        ) : (
          <span className="text-slate-500">Stopped</span>
        )}
      </div>
    </article>
  );
};

export const DeviceCardSkeleton: React.FC = () => (
  <div className="noc-card p-4 animate-pulse space-y-3">
    <div className="flex items-center justify-between">
      <div className="flex items-center gap-3">
        <div className="h-9 w-9 rounded-lg bg-slate-800" />
        <div className="space-y-1.5">
          <div className="h-3.5 w-28 rounded bg-slate-800" />
          <div className="h-2.5 w-24 rounded bg-slate-800/70" />
        </div>
      </div>
      <div className="h-7 w-14 rounded-lg bg-slate-800" />
    </div>
    <div className="h-8 rounded-lg bg-noc-code" />
    <div className="grid grid-cols-2 gap-2">
      <div className="h-12 rounded-lg bg-noc-elevated" />
      <div className="h-12 rounded-lg bg-noc-elevated" />
      <div className="h-12 rounded-lg bg-noc-elevated" />
      <div className="h-12 rounded-lg bg-noc-elevated" />
    </div>
  </div>
);
