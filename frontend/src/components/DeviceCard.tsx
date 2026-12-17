import React from "react";
import {
  Activity,
  AlertTriangle,
  Network,
  Play,
  Radio,
  Router,
  Server,
  Shield,
  Square,
  Wifi,
} from "lucide-react";
import type { DeviceSummary } from "../api/client";

const VENDOR_BADGE: Record<string, string> = {
  Cisco: "bg-sky-500/12 text-sky-300 border-sky-400/25",
  F5: "bg-rose-500/12 text-rose-300 border-rose-400/25",
  "Check Point": "bg-teal-500/12 text-teal-300 border-teal-400/25",
};

function DeviceIcon({ role }: { role: string }) {
  const cls = "w-5 h-5 text-slate-300";
  switch (role) {
    case "Firewall":
      return <Shield className={cls} aria-hidden="true" />;
    case "Router":
      return <Router className={cls} aria-hidden="true" />;
    case "Switch":
      return <Network className={cls} aria-hidden="true" />;
    case "WLC":
      return <Wifi className={cls} aria-hidden="true" />;
    case "Load Balancer":
      return <Server className={cls} aria-hidden="true" />;
    default:
      return <Activity className={cls} aria-hidden="true" />;
  }
}

interface Props {
  device: DeviceSummary;
  onSelect: (id: string) => void;
  onToggleRun: (device: DeviceSummary) => void;
}

export const DeviceCard: React.FC<Props> = ({ device, onSelect, onToggleRun }) => {
  const vendorClass =
    VENDOR_BADGE[device.vendor] || "bg-slate-700/40 text-slate-200 border-slate-600/40";
  const hasFault = device.active_scenarios.length > 0;

  const protocols: string[] = [];
  if (device.snmp_v2.enabled) protocols.push("v2c");
  if (device.snmp_v3_users.length > 0) protocols.push("v3");

  return (
    <article
      className={`group relative flex flex-col justify-between rounded-xl border bg-noc-surface p-5 transition-[transform,border-color,background-color] duration-150 hover:-translate-y-0.5 hover:bg-[#151c29] ${
        hasFault
          ? "border-amber-500/40 border-l-2 border-l-amber-400 hover:border-amber-400/70"
          : "border-[var(--border-subtle)] hover:border-[var(--border-strong)]"
      }`}
    >
      {/* Top row: Icon, title button (stretched card trigger), explicit Start/Stop action */}
      <div className="flex items-start justify-between gap-3">
        <div className="flex items-start gap-3 min-w-0 flex-1">
          <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-noc-inset border border-[var(--border-subtle)]">
            <DeviceIcon role={device.device_type} />
          </div>
          <div className="min-w-0 flex-1">
            <h2 className="text-[15px] font-semibold text-slate-100 leading-snug">
              <button
                type="button"
                onClick={() => onSelect(device.id)}
                className="text-left group-hover:text-sky-300 transition-colors after:absolute after:inset-0 after:rounded-xl focus-visible:outline-none focus-visible:after:ring-2 focus-visible:after:ring-sky-400 focus-visible:after:ring-offset-2 focus-visible:after:ring-offset-noc-canvas"
              >
                {device.name}
              </button>
            </h2>
            <p className="text-[13px] text-slate-400 truncate mt-0.5" title={device.platform}>
              {device.platform}
            </p>
          </div>
        </div>

        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            onToggleRun(device);
          }}
          aria-label={device.running ? `Stop ${device.name}` : `Start ${device.name}`}
          className={`relative z-10 inline-flex items-center gap-1.5 min-h-[44px] lg:min-h-[32px] rounded-lg px-3 text-xs font-medium border transition-[transform,background-color,border-color,color] duration-150 active:scale-[0.98] shrink-0 ${
            device.running
              ? "bg-noc-inset text-slate-200 border-[var(--border-strong)] hover:bg-rose-500/15 hover:text-rose-200 hover:border-rose-500/40"
              : "bg-emerald-500/12 text-emerald-300 border-emerald-500/35 hover:bg-emerald-500/20"
          }`}
        >
          {device.running ? (
            <>
              <Square className="w-3 h-3 fill-current" aria-hidden="true" />
              <span>Stop</span>
            </>
          ) : (
            <>
              <Play className="w-3 h-3 fill-current" aria-hidden="true" />
              <span>Start</span>
            </>
          )}
        </button>
      </div>

      {/* Single compact metadata line */}
      <div className="mt-3.5 flex flex-wrap items-center gap-x-2.5 gap-y-1.5 text-xs text-slate-400">
        <span className={`rounded-md border px-2 py-0.5 font-medium ${vendorClass}`}>
          {device.vendor}
        </span>
        <span className="text-slate-300">{device.device_type}</span>
        <span className="font-mono tabular-nums text-sky-300">
          {device.display_ip}:{device.port}
        </span>
        {protocols.length > 0 && (
          <span className="font-mono text-slate-300 whitespace-nowrap rounded bg-noc-inset border border-[var(--border-subtle)] px-1.5 py-0.5">
            {protocols.join(" · ")}
          </span>
        )}
      </div>

      {/* Flat typographic 2x2 metric grid (no nested bordered boxes) */}
      <dl className="mt-4 py-3.5 border-y border-[var(--border-subtle)] grid grid-cols-2 gap-x-4 gap-y-3">
        {Object.entries(device.metrics).map(([k, m]) => {
          const upper = m.display.toUpperCase();
          const isBad =
            upper.includes("DOWN") ||
            upper.includes("RED") ||
            upper.includes("STANDBY") ||
            upper.includes("DISASSOCIATED") ||
            upper.includes("DEGRADED") ||
            upper.includes("ATTENTION") ||
            upper.includes("IDLE") ||
            upper.includes("FAILED");
          return (
            <div key={k} className="min-w-0">
              <dt className="text-xs text-slate-400 truncate">{m.label}</dt>
              <dd
                className={`mt-0.5 text-[15px] font-medium font-mono tabular-nums truncate ${
                  isBad ? "text-amber-300" : "text-slate-100"
                }`}
                title={m.display}
              >
                {m.display}
              </dd>
            </div>
          );
        })}
      </dl>

      {/* Footer status & counters */}
      <div className="mt-3.5 flex flex-wrap items-center justify-between gap-2 text-xs">
        <div className="flex items-center gap-3.5 text-slate-400 font-mono tabular-nums">
          <span title="Total OIDs">{device.oid_count} OIDs</span>
          <span className="inline-flex items-center gap-1" title="SNMP poll requests">
            <Activity className="w-3.5 h-3.5 text-sky-400" aria-hidden="true" />
            {device.poll_count}
          </span>
          <span className="inline-flex items-center gap-1" title="SNMP traps sent">
            <Radio className="w-3.5 h-3.5 text-amber-400" aria-hidden="true" />
            {device.trap_count}
          </span>
        </div>

        <div className="flex items-center gap-2">
          {!device.running ? (
            <span className="inline-flex items-center gap-1.5 text-slate-400 font-medium">
              <span className="h-2 w-2 rounded-full bg-slate-500" aria-hidden="true" />
              Stopped
            </span>
          ) : hasFault ? (
            <span className="inline-flex items-center gap-1 text-amber-300 font-medium">
              <AlertTriangle className="w-3.5 h-3.5" aria-hidden="true" />
              {device.active_scenarios.length} active fault
              {device.active_scenarios.length > 1 ? "s" : ""}
            </span>
          ) : (
            <span className="inline-flex items-center gap-1.5 text-emerald-300 font-medium">
              <span className="h-2 w-2 rounded-full bg-emerald-400" aria-hidden="true" />
              Online
            </span>
          )}
        </div>
      </div>
    </article>
  );
};
