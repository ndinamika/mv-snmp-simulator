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
  getSnmpCliCopyMeta,
  resolveDisplayHost,
} from "../utils/snmpCli";

const VENDOR_STYLES: Record<string, { badge: string; border: string; iconBg: string }> = {
  Cisco: {
    badge: "bg-sky-500/15 text-sky-300 border-sky-500/30",
    border: "hover:border-sky-500/50",
    iconBg: "bg-sky-500/10 border-sky-500/25 text-sky-300",
  },
  F5: {
    badge: "bg-rose-500/15 text-rose-300 border-rose-500/30",
    border: "hover:border-rose-500/50",
    iconBg: "bg-rose-500/10 border-rose-500/25 text-rose-300",
  },
  "Check Point": {
    badge: "bg-fuchsia-500/15 text-fuchsia-300 border-fuchsia-500/30",
    border: "hover:border-fuchsia-500/50",
    iconBg: "bg-fuchsia-500/10 border-fuchsia-500/25 text-fuchsia-300",
  },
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

  const style = VENDOR_STYLES[device.vendor] || {
    badge: "bg-slate-500/15 text-slate-300 border-slate-500/30",
    border: "hover:border-slate-500/50",
    iconBg: "bg-slate-800 border-slate-700 text-slate-300",
  };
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
          : `${cliMeta.toast} for ${device.name}`
      );
      setTimeout(() => setCopiedKey((cur) => (cur === key ? null : cur)), 1600);
    }
  };

  return (
    <div
      role="button"
      tabIndex={isUnreachable ? -1 : 0}
      aria-disabled={isUnreachable}
      onClick={() => {
        if (!isUnreachable) onSelect(device.id);
      }}
      onKeyDown={(e) => {
        if (!isUnreachable && (e.key === "Enter" || e.key === " ")) {
          e.preventDefault();
          onSelect(device.id);
        }
      }}
      className={`group relative flex flex-col justify-between rounded-xl border bg-noc-surface p-4 transition-all duration-150 ${
        isUnreachable
          ? "cursor-not-allowed border-rose-500/60 opacity-85"
          : hasBlackhole
          ? "cursor-pointer border-rose-500/60 shadow-[0_0_24px_-10px_rgba(244,63,94,0.45)]"
          : hasFault || hasChaos
          ? "cursor-pointer border-amber-500/55 shadow-[0_0_24px_-10px_rgba(245,158,11,0.45)]"
          : !device.running
          ? "cursor-pointer border-noc-border/80 opacity-85 hover:opacity-100"
          : "cursor-pointer border-noc-border"
      } ${isUnreachable ? "" : style.border}`}
    >
      {(hasFault || hasBlackhole) && !isUnreachable && (
        <div
          className={`pointer-events-none absolute inset-x-4 top-0 h-[2px] rounded-full bg-gradient-to-r ${
            hasBlackhole
              ? "from-rose-500/0 via-rose-500/90 to-rose-500/0"
              : "from-amber-500/0 via-amber-400/90 to-rose-500/0"
          }`}
        />
      )}

      <div>
        {/* Header: Icon + Name + Status Pill + Explicit Run/Stop Control */}
        <div className="flex items-start justify-between gap-2.5">
          <div className="flex items-center gap-3 min-w-0">
            <div
              className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-lg border ${style.iconBg}`}
            >
              <DeviceIcon role={device.device_type} className="w-5 h-5" />
            </div>
            <div className="min-w-0">
              <h3 className="font-semibold text-sm text-slate-100 truncate group-hover:text-sky-300 transition-colors">
                {device.name}
              </h3>
              <p className="text-[11px] text-slate-400 truncate mt-0.5" title={device.platform}>
                {device.platform}
              </p>
            </div>
          </div>

          {isUnreachable ? (
            <span className="inline-flex shrink-0 items-center gap-1 rounded-full border border-rose-500/40 bg-rose-500/15 px-2.5 py-0.5 text-[10px] font-semibold text-rose-300">
              <AlertTriangle className="w-3 h-3" /> Unreachable
            </span>
          ) : (
            <div className="flex items-center gap-1.5 shrink-0">
              <span
                className={`inline-flex items-center gap-1.5 rounded-full border px-2 py-0.5 text-[10px] font-semibold tracking-wide ${
                  device.running
                    ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-300"
                    : "border-slate-700 bg-slate-800/80 text-slate-400"
                }`}
              >
                <span
                  className={`h-1.5 w-1.5 rounded-full ${
                    device.running ? "bg-emerald-400" : "bg-slate-500"
                  }`}
                />
                {device.running ? "Online" : "Stopped"}
              </span>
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
                className={`flex h-7 items-center justify-center gap-1 rounded-lg border transition ${
                  device.running
                    ? "w-7 border-noc-borderStrong bg-noc-inset text-slate-400 hover:border-rose-500/50 hover:bg-rose-500/15 hover:text-rose-300"
                    : portConflictHolder
                    ? "px-2 border-sky-500/40 bg-sky-500/15 text-sky-300 hover:bg-sky-500/25 text-[10px] font-semibold"
                    : "w-7 border-emerald-500/40 bg-emerald-500/15 text-emerald-300 hover:bg-emerald-500/25"
                }`}
              >
                {device.running ? (
                  <Square className="w-3 h-3 fill-current" />
                ) : portConflictHolder ? (
                  <>
                    <ArrowRightLeft className="w-3 h-3" /> Activate
                  </>
                ) : (
                  <Play className="w-3 h-3 fill-current" />
                )}
              </button>
            </div>
          )}
        </div>

        {isUnreachable && device.error && (
          <div className="mt-2.5 rounded-lg border border-rose-500/35 bg-rose-950/30 px-2.5 py-1.5 text-[11px] text-rose-300">
            {device.error}
          </div>
        )}

        {/* Vendor / Role / Chaos / SNMP Version Chips */}
        <div className="mt-3 flex items-center justify-between gap-2 text-[11px]">
          <div className="flex flex-wrap items-center gap-1.5 min-w-0">
            <span className={`shrink-0 rounded-md border px-2 py-0.5 font-medium ${style.badge}`}>
              {device.vendor}
            </span>
            <span className="truncate rounded-md border border-noc-border bg-noc-inset px-2 py-0.5 text-slate-300">
              {device.device_type}
            </span>
            {hasBlackhole && (
              <span className="inline-flex items-center gap-1 rounded-md border border-rose-500/40 bg-rose-500/20 px-1.5 py-0.5 text-[10px] font-semibold text-rose-300">
                <WifiOff className="w-3 h-3" /> BLACKHOLE
              </span>
            )}
            {hasChaos && (
              <span className="inline-flex items-center gap-1 rounded-md border border-amber-500/40 bg-amber-500/15 px-1.5 py-0.5 font-mono text-[10px] text-amber-300">
                <Zap className="w-3 h-3" />
                {device.chaos?.latency_ms ? `${device.chaos.latency_ms}ms` : ""}
                {device.chaos?.latency_ms && device.chaos?.packet_loss_pct ? " · " : ""}
                {device.chaos?.packet_loss_pct ? `${device.chaos.packet_loss_pct}%` : ""}
              </span>
            )}
          </div>
          <div className="flex shrink-0 items-center gap-1">
            {device.snmp_v2.enabled && (
              <span className="rounded bg-slate-800/80 px-1.5 py-0.5 text-[10px] font-mono text-slate-400">
                v2c
              </span>
            )}
            {device.snmp_v3_users.length > 0 && (
              <span className="rounded bg-indigo-500/15 px-1.5 py-0.5 text-[10px] font-mono text-indigo-300">
                v3
              </span>
            )}
          </div>
        </div>

        {/* Endpoint & Quick CLI Bar */}
        <div className="mt-2 flex items-center justify-between gap-1.5 rounded-lg border border-noc-border/80 bg-noc-code px-2.5 py-1.5 text-[11px]">
          <button
            type="button"
            onClick={(e) => handleCopy(e, "endpoint")}
            title={`Copy UDP endpoint ${endpoint}`}
            className="inline-flex items-center gap-1.5 font-mono text-sky-300 hover:text-sky-200 transition min-w-0"
          >
            <span className="truncate">UDP {endpoint}</span>
            {copiedKey === "endpoint" ? (
              <Check className="w-3 h-3 shrink-0 text-emerald-400" />
            ) : (
              <Copy className="w-3 h-3 shrink-0 text-slate-500" />
            )}
          </button>

          <button
            type="button"
            onClick={(e) => handleCopy(e, "cli")}
            title={getSnmpCliCopyMeta("WALK").tooltip}
            className="inline-flex shrink-0 items-center gap-1 rounded border border-noc-border bg-noc-inset px-1.5 py-0.5 text-[10px] font-medium text-slate-400 hover:border-sky-500/40 hover:text-sky-300 transition"
          >
            {copiedKey === "cli" ? (
              <>
                <Check className="w-3 h-3 text-emerald-400" /> Copied
              </>
            ) : (
              <>
                <Terminal className="w-3 h-3" /> {getSnmpCliCopyMeta("WALK").label}
              </>
            )}
          </button>
        </div>

        {/* Live Metrics Grid */}
        <div className="mt-3.5 grid grid-cols-2 gap-2">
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
              <div
                key={k}
                className="rounded-lg bg-noc-inset border border-noc-border/80 px-2.5 py-2"
              >
                <div className="text-[10px] font-medium uppercase tracking-wider text-slate-500 truncate">
                  {m.label}
                </div>
                <div className="mt-1 flex items-center gap-1.5 min-w-0">
                  {sem.hasStatusDot && (
                    <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${dotColor}`} />
                  )}
                  <span
                    className={`text-sm font-semibold font-mono tabular-nums truncate ${valueColor}`}
                    title={m.display}
                  >
                    {m.display}
                  </span>
                </div>
                {sem.percent !== null && (
                  <div className="mt-1.5 h-1 w-full overflow-hidden rounded-full bg-slate-800/90">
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

      {/* Footer stats & fault badge */}
      <div className="mt-3.5 pt-2.5 border-t border-noc-border flex items-center justify-between text-xs text-slate-400">
        <div className="flex items-center gap-3 font-mono tabular-nums text-[11px]">
          <span title="Total OIDs">{device.oid_count} OIDs</span>
          <span className="flex items-center gap-1" title="SNMP Poll Requests">
            <Activity className="w-3.5 h-3.5 text-sky-400" /> {device.poll_count}
          </span>
          <span className="flex items-center gap-1" title="SNMP Traps Sent">
            <Radio className="w-3.5 h-3.5 text-amber-400" /> {device.trap_count}
          </span>
        </div>

        {hasFault ? (
          <span className="inline-flex items-center gap-1 rounded-full bg-amber-500/15 border border-amber-500/35 px-2 py-0.5 text-[11px] font-medium text-amber-300">
            <AlertTriangle className="w-3 h-3" />
            {device.active_scenarios.length} fault{device.active_scenarios.length > 1 ? "s" : ""}
          </span>
        ) : (
          <span className="text-emerald-400/90 text-[11px] font-medium">Healthy</span>
        )}
      </div>
    </div>
  );
};

export const DeviceCardSkeleton: React.FC = () => (
  <div className="rounded-xl border border-noc-border bg-noc-surface p-4 animate-pulse space-y-3.5">
    <div className="flex items-center justify-between">
      <div className="flex items-center gap-3">
        <div className="h-10 w-10 rounded-lg bg-slate-800" />
        <div className="space-y-1.5">
          <div className="h-3.5 w-32 rounded bg-slate-800" />
          <div className="h-2.5 w-44 rounded bg-slate-800/70" />
        </div>
      </div>
      <div className="h-6 w-16 rounded-full bg-slate-800" />
    </div>
    <div className="flex gap-1.5">
      <div className="h-5 w-14 rounded bg-slate-800" />
      <div className="h-5 w-16 rounded bg-slate-800" />
      <div className="h-5 w-28 rounded bg-slate-800" />
    </div>
    <div className="grid grid-cols-2 gap-2">
      <div className="h-14 rounded-lg bg-noc-inset border border-noc-border/60" />
      <div className="h-14 rounded-lg bg-noc-inset border border-noc-border/60" />
      <div className="h-14 rounded-lg bg-noc-inset border border-noc-border/60" />
      <div className="h-14 rounded-lg bg-noc-inset border border-noc-border/60" />
    </div>
    <div className="pt-2.5 border-t border-noc-border flex justify-between">
      <div className="h-3 w-36 rounded bg-slate-800" />
      <div className="h-3 w-14 rounded bg-slate-800" />
    </div>
  </div>
);
