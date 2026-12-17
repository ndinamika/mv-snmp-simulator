import React from "react";
import {
  Activity,
  AlertTriangle,
  Play,
  Radio,
  Router,
  Server,
  Shield,
  Square,
  Wifi,
  Network,
} from "lucide-react";
import type { DeviceSummary } from "../api/client";

const VENDOR_STYLES: Record<string, { badge: string; border: string }> = {
  Cisco: {
    badge: "bg-sky-500/15 text-sky-300 border-sky-500/30",
    border: "hover:border-sky-500/50",
  },
  F5: {
    badge: "bg-rose-500/15 text-rose-300 border-rose-500/30",
    border: "hover:border-rose-500/50",
  },
  "Check Point": {
    badge: "bg-fuchsia-500/15 text-fuchsia-300 border-fuchsia-500/30",
    border: "hover:border-fuchsia-500/50",
  },
};

function DeviceIcon({ role }: { role: string }) {
  const cls = "w-5 h-5 text-slate-300";
  switch (role) {
    case "Firewall":
      return <Shield className={cls} />;
    case "Router":
      return <Router className={cls} />;
    case "Switch":
      return <Network className={cls} />;
    case "WLC":
      return <Wifi className={cls} />;
    case "Load Balancer":
      return <Server className={cls} />;
    default:
      return <Activity className={cls} />;
  }
}

interface Props {
  device: DeviceSummary;
  onSelect: (id: string) => void;
  onToggleRun: (device: DeviceSummary) => void;
}

export const DeviceCard: React.FC<Props> = ({ device, onSelect, onToggleRun }) => {
  const style = VENDOR_STYLES[device.vendor] || {
    badge: "bg-slate-500/15 text-slate-300 border-slate-500/30",
    border: "hover:border-slate-500/50",
  };
  const hasFault = device.active_scenarios.length > 0;
  const isUnreachable = device.reachable === false;

  return (
    <div
      onClick={() => {
        if (!isUnreachable) onSelect(device.id);
      }}
      className={`group rounded-xl border bg-[#111827] p-4 transition-all ${
        isUnreachable
          ? "cursor-not-allowed border-rose-500/60 opacity-85"
          : hasFault
          ? "cursor-pointer border-amber-500/60 shadow-[0_0_20px_-8px_rgba(245,158,11,0.35)]"
          : "cursor-pointer border-[#233047]"
      } ${isUnreachable ? "" : style.border}`}
    >
      <div className="flex items-start justify-between gap-2">
        <div className="flex items-center gap-3">
          <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-[#192338] border border-[#273652]">
            <DeviceIcon role={device.device_type} />
          </div>
          <div>
            <div className="flex items-center gap-2">
              <h3 className="font-semibold text-slate-100 group-hover:text-sky-300 transition-colors">
                {device.name}
              </h3>
            </div>
            <p className="text-xs text-slate-400 truncate max-w-[230px]">{device.platform}</p>
          </div>
        </div>

        {isUnreachable ? (
          <span className="flex items-center gap-1 rounded-lg px-2.5 py-1 text-xs font-medium border bg-rose-500/15 text-rose-300 border-rose-500/40">
            <AlertTriangle className="w-3 h-3" /> Unreachable
          </span>
        ) : (
          <button
            onClick={(e) => {
              e.stopPropagation();
              onToggleRun(device);
            }}
            title={device.running ? "Stop SNMP Agent" : "Start SNMP Agent"}
            className={`flex items-center gap-1 rounded-lg px-2.5 py-1 text-xs font-medium border transition ${
              device.running
                ? "bg-emerald-500/15 text-emerald-300 border-emerald-500/30 hover:bg-rose-500/20 hover:text-rose-300 hover:border-rose-500/40"
                : "bg-slate-800 text-slate-400 border-slate-700 hover:bg-emerald-500/20 hover:text-emerald-300"
            }`}
          >
            {device.running ? (
              <>
                <Square className="w-3 h-3 fill-current" /> Online
              </>
            ) : (
              <>
                <Play className="w-3 h-3 fill-current" /> Stopped
              </>
            )}
          </button>
        )}
      </div>

      {isUnreachable && device.error && (
        <div className="mt-2.5 rounded-lg border border-rose-500/30 bg-rose-950/30 px-2.5 py-1.5 text-[11px] text-rose-300">
          {device.error}
        </div>
      )}

      {/* Vendor / Role / Endpoint Badges */}
      <div className="mt-3 flex flex-wrap items-center gap-1.5 text-[11px]">
        <span className={`rounded-md border px-2 py-0.5 font-medium ${style.badge}`}>
          {device.vendor}
        </span>
        <span className="rounded-md border border-slate-700 bg-slate-800/80 px-2 py-0.5 text-slate-300">
          {device.device_type}
        </span>
        <span className="rounded-md border border-slate-700/80 bg-[#0d1320] px-2 py-0.5 font-mono text-sky-300">
          {device.display_ip}:{device.port}
        </span>
        {device.snmp_v2.enabled && (
          <span className="rounded-md bg-slate-800/70 px-1.5 py-0.5 text-slate-400">v2c</span>
        )}
        {device.snmp_v3_users.length > 0 && (
          <span className="rounded-md bg-indigo-500/15 px-1.5 py-0.5 text-indigo-300">v3</span>
        )}
        {device.chaos?.blackhole && (
          <span className="rounded-md border border-rose-500/40 bg-rose-500/20 px-1.5 py-0.5 font-semibold text-rose-300">
            BLACKHOLE
          </span>
        )}
        {!device.chaos?.blackhole &&
          ((device.chaos?.latency_ms ?? 0) > 0 || (device.chaos?.packet_loss_pct ?? 0) > 0) && (
            <span className="rounded-md border border-amber-500/40 bg-amber-500/15 px-1.5 py-0.5 font-mono text-amber-300">
              {device.chaos?.latency_ms ? `${device.chaos.latency_ms}ms` : ""}
              {device.chaos?.latency_ms && device.chaos?.packet_loss_pct ? " · " : ""}
              {device.chaos?.packet_loss_pct ? `${device.chaos.packet_loss_pct}% loss` : ""}
            </span>
          )}
      </div>

      {/* Live Metrics Grid */}
      <div className="mt-4 grid grid-cols-2 gap-2">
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
            <div
              key={k}
              className="rounded-lg bg-[#0c121e] border border-[#1d293e] px-2.5 py-1.5"
            >
              <div className="text-[10px] uppercase tracking-wider text-slate-500">
                {m.label}
              </div>
              <div
                className={`mt-0.5 text-sm font-semibold font-mono truncate ${
                  isBad ? "text-amber-400" : "text-slate-100"
                }`}
              >
                {m.display}
              </div>
            </div>
          );
        })}
      </div>

      {/* Footer stats & fault badge */}
      <div className="mt-3 pt-2.5 border-t border-[#1e2a40] flex items-center justify-between text-xs text-slate-400">
        <div className="flex items-center gap-3">
          <span title="Total OIDs">{device.oid_count} OIDs</span>
          <span className="flex items-center gap-1" title="SNMP Poll Requests">
            <Activity className="w-3.5 h-3.5 text-sky-400" /> {device.poll_count}
          </span>
          <span className="flex items-center gap-1" title="SNMP Traps Sent">
            <Radio className="w-3.5 h-3.5 text-amber-400" /> {device.trap_count}
          </span>
        </div>

        {hasFault ? (
          <span className="flex items-center gap-1 text-amber-400 font-medium">
            <AlertTriangle className="w-3.5 h-3.5" />
            {device.active_scenarios.length} fault{device.active_scenarios.length > 1 ? "s" : ""}
          </span>
        ) : (
          <span className="text-emerald-400/90 text-[11px]">Healthy</span>
        )}
      </div>
    </div>
  );
};
