import React, { useState } from "react";
import {
  Activity,
  AlertTriangle,
  ArrowRightLeft,
  Check,
  Copy,
  Play,
  Radio,
  Square,
  Terminal,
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
import { DeviceIcon } from "./DeviceCard";

interface Props {
  devices: DeviceSummary[];
  findConflictHolder?: (device: DeviceSummary) => DeviceSummary | null;
  onSelect: (id: string) => void;
  onToggleRun: (device: DeviceSummary) => void;
  onNotify?: (msg: string) => void;
}

export const DeviceTable: React.FC<Props> = ({
  devices,
  findConflictHolder,
  onSelect,
  onToggleRun,
  onNotify,
}) => {
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const handleCopy = async (e: React.MouseEvent, key: string, text: string, label: string) => {
    e.stopPropagation();
    const ok = await copyToClipboard(text);
    if (ok) {
      setCopiedId(key);
      onNotify?.(label);
      setTimeout(() => setCopiedId((cur) => (cur === key ? null : cur)), 1500);
    }
  };

  return (
    <div className="overflow-x-auto noc-card">
      <table className="w-full text-left text-xs">
        <thead className="border-b border-noc-border bg-noc-elevated/60 text-[10px] font-semibold uppercase tracking-wider text-slate-400">
          <tr>
            <th className="px-3.5 py-2.5">Device</th>
            <th className="px-2.5 py-2.5">Endpoint</th>
            <th className="px-2.5 py-2.5">Live Metrics</th>
            <th className="px-2.5 py-2.5">Traffic</th>
            <th className="px-2.5 py-2.5">Status</th>
            <th className="px-3.5 py-2.5 text-right">Actions</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-noc-border/70">
          {devices.map((d) => {
            const hasFault = d.active_scenarios.length > 0;
            const isUnreachable = d.reachable === false;
            const hasBlackhole = Boolean(d.chaos?.blackhole);
            const conflictHolder = !d.running && findConflictHolder ? findConflictHolder(d) : null;
            const endpoint = `${resolveDisplayHost(d)}:${d.port}`;
            return (
              <tr
                key={d.id}
                tabIndex={isUnreachable ? -1 : 0}
                onClick={(e) => {
                  if (isUnreachable) return;
                  if ((e.target as HTMLElement).closest("button, a, input, select")) return;
                  onSelect(d.id);
                }}
                onKeyDown={(e) => {
                  if (!isUnreachable && (e.key === "Enter" || e.key === " ")) {
                    e.preventDefault();
                    onSelect(d.id);
                  }
                }}
                className={`transition-colors ${
                  isUnreachable
                    ? "cursor-not-allowed bg-rose-950/15 opacity-80"
                    : "cursor-pointer hover:bg-noc-elevated/70 focus:outline-none focus:bg-noc-elevated/80"
                } ${hasFault ? "bg-amber-950/10" : ""}`}
              >
                <td className="px-3.5 py-2.5">
                  <div className="flex items-center gap-2.5 min-w-[180px] max-w-[260px]">
                    <div className="relative flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-noc-border bg-noc-inset text-slate-300">
                      <DeviceIcon role={d.device_type} className="w-4 h-4" />
                      <span
                        className={`absolute -bottom-0.5 -right-0.5 h-2.5 w-2.5 rounded-full border-2 border-noc-surface ${
                          d.running ? "bg-emerald-400" : "bg-slate-600"
                        }`}
                      />
                    </div>
                    <div className="min-w-0">
                      <div
                        className="font-semibold text-slate-100 leading-snug break-words"
                        title={d.name}
                      >
                        {d.name}
                      </div>
                      <div className="text-[11px] text-slate-400 truncate">
                        {d.vendor} · {d.device_type}
                      </div>
                    </div>
                  </div>
                </td>

                <td className="px-2.5 py-2.5 whitespace-nowrap">
                  <button
                    type="button"
                    onClick={(e) =>
                      handleCopy(e, `ep:${d.id}`, endpoint, `Copied endpoint ${endpoint}`)
                    }
                    title="Copy endpoint"
                    className="inline-flex items-center gap-1 rounded border border-noc-border bg-noc-code px-2 py-0.5 font-mono text-[11px] text-slate-200 hover:border-sky-500/40 hover:text-sky-300"
                  >
                    {endpoint}
                    {copiedId === `ep:${d.id}` ? (
                      <Check className="w-3 h-3 text-emerald-400" />
                    ) : (
                      <Copy className="w-2.5 h-2.5 text-slate-500" />
                    )}
                  </button>
                </td>

                <td className="px-2.5 py-2.5">
                  <div className="grid grid-cols-2 gap-1 min-w-[230px] max-w-[320px]">
                    {Object.entries(d.metrics).map(([k, m]) => {
                      const sem = analyzeMetric(m.display);
                      const cls =
                        sem.tone === "critical"
                          ? "bg-rose-500/10 text-rose-300"
                          : sem.tone === "warning"
                          ? "bg-amber-500/10 text-amber-300"
                          : sem.tone === "healthy" && sem.hasStatusDot
                          ? "bg-emerald-500/10 text-emerald-300"
                          : "bg-noc-elevated text-slate-200";
                      return (
                        <span
                          key={k}
                          title={`${m.label}: ${m.display}`}
                          className={`inline-flex items-center justify-between gap-1.5 rounded px-1.5 py-0.5 text-[10px] font-mono tabular-nums min-w-0 overflow-hidden ${cls}`}
                        >
                          <span className="font-sans text-slate-400 shrink-0">{m.label}</span>
                          <span className="min-w-0 truncate font-semibold text-right">{m.display}</span>
                        </span>
                      );
                    })}
                  </div>
                </td>

                <td className="px-2.5 py-2.5 whitespace-nowrap font-mono tabular-nums text-[11px] text-slate-300">
                  <div className="flex items-center gap-2.5">
                    <span className="inline-flex items-center gap-1" title="SNMP Polls">
                      <Activity className="w-3 h-3 text-sky-400" /> {d.poll_count}
                    </span>
                    <span className="inline-flex items-center gap-1" title="SNMP Traps">
                      <Radio className="w-3 h-3 text-amber-400" /> {d.trap_count}
                    </span>
                  </div>
                </td>

                <td className="px-2.5 py-2.5 whitespace-nowrap">
                  {isUnreachable ? (
                    <span className="inline-flex items-center gap-1 rounded-full bg-rose-500/15 border border-rose-500/35 px-2 py-0.5 text-[10px] font-semibold text-rose-300">
                      Unreachable
                    </span>
                  ) : hasBlackhole ? (
                    <span className="inline-flex items-center gap-1 rounded-full bg-amber-500/20 border border-amber-500/40 px-2 py-0.5 text-[10px] font-semibold text-amber-300">
                      Blackhole
                    </span>
                  ) : hasFault ? (
                    <span className="inline-flex items-center gap-1 rounded-full bg-amber-500/15 border border-amber-500/35 px-2 py-0.5 text-[10px] font-semibold text-amber-300">
                      <AlertTriangle className="w-3 h-3" />
                      {d.active_scenarios.length} fault{d.active_scenarios.length > 1 ? "s" : ""}
                    </span>
                  ) : d.running ? (
                    <span className="inline-flex items-center gap-1.5 text-[11px] font-medium text-emerald-400">
                      <span className="h-1.5 w-1.5 rounded-full bg-emerald-400" /> Online
                    </span>
                  ) : (
                    <span className="text-[11px] text-slate-500">Stopped</span>
                  )}
                </td>

                <td className="px-3.5 py-2.5 whitespace-nowrap text-right">
                  <div className="inline-flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={(e) => {
                        const cliMeta = getSnmpCliCopyMeta("WALK");
                        const cmd = buildSnmpWalkCommand(d);
                        handleCopy(
                          e,
                          `cli:${d.id}`,
                          cmd,
                          formatCliCopyToast(`${cliMeta.toast} for ${d.name}`, cmd)
                        );
                      }}
                      title={getSnmpCliCopyMeta("WALK").tooltip}
                      aria-label={getSnmpCliCopyMeta("WALK").tooltip}
                      className="rounded-lg border border-noc-border bg-noc-inset p-1.5 text-slate-400 hover:border-sky-500/40 hover:text-sky-300 transition"
                    >
                      {copiedId === `cli:${d.id}` ? (
                        <Check className="w-3.5 h-3.5 text-emerald-400" />
                      ) : (
                        <Terminal className="w-3.5 h-3.5" />
                      )}
                    </button>
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        onToggleRun(d);
                      }}
                      title={
                        d.running
                          ? "Stop Agent"
                          : conflictHolder
                          ? `Stop ${conflictHolder.name} and activate on UDP :${d.port}`
                          : "Start Agent"
                      }
                      className={`inline-flex items-center gap-1 rounded-lg border px-2.5 py-1 text-[11px] font-medium transition ${
                        d.running
                          ? "border-noc-borderStrong bg-noc-inset text-slate-300 hover:border-rose-500/50 hover:bg-rose-500/15 hover:text-rose-300"
                          : conflictHolder
                          ? "border-sky-500/40 bg-sky-500/15 text-sky-300 hover:bg-sky-500/25"
                          : "border-emerald-500/40 bg-emerald-500/15 text-emerald-300 hover:bg-emerald-500/25"
                      }`}
                    >
                      {d.running ? (
                        <>
                          <Square className="w-2.5 h-2.5 fill-current" /> Stop
                        </>
                      ) : conflictHolder ? (
                        <>
                          <ArrowRightLeft className="w-3 h-3" /> Activate
                        </>
                      ) : (
                        <>
                          <Play className="w-2.5 h-2.5 fill-current" /> Start
                        </>
                      )}
                    </button>
                  </div>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
};
