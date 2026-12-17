import React, { useEffect, useState } from "react";
import { Activity, AlertTriangle, FileText, RefreshCw, Trash2 } from "lucide-react";
import { api, type DeviceSummary, type LogTailResponse, type PollEvent } from "../api/client";

interface Props {
  devices: DeviceSummary[];
  pollLogs: PollEvent[];
  onRefresh: () => void;
}

export const PollMonitor: React.FC<Props> = ({ devices, pollLogs, onRefresh }) => {
  const [deviceFilter, setDeviceFilter] = useState("");
  const [errorsOnly, setErrorsOnly] = useState(false);
  const [showLogFile, setShowLogFile] = useState(false);
  const [logFileType, setLogFileType] = useState<"snmp_traffic" | "simulator">("snmp_traffic");
  const [logAgent, setLogAgent] = useState("");
  const [hubAgents, setHubAgents] = useState<string[]>([]);
  const [logTail, setLogTail] = useState<LogTailResponse | null>(null);
  const [logError, setLogError] = useState<string | null>(null);
  const [loadingLog, setLoadingLog] = useState(false);

  useEffect(() => {
    api
      .logStatus()
      .then((s) => {
        if (s.mode === "hub" && Array.isArray(s.agents)) {
          setHubAgents(s.agents);
        }
      })
      .catch(() => {});
  }, []);

  const loadLogTail = async (
    target: "snmp_traffic" | "simulator" = logFileType,
    agentId: string = logAgent
  ) => {
    setLoadingLog(true);
    setLogError(null);
    try {
      const data = await api.tailLogFile(target, 200, agentId);
      setLogTail(data);
    } catch (e) {
      setLogError((e as Error).message);
    } finally {
      setLoadingLog(false);
    }
  };

  const hasOidMiss = (ev: PollEvent) =>
    ev.results.some((r) => r.type === "NoSuchObject" || r.type === "NoSuchInstance");

  const filtered = pollLogs.filter((p) => {
    if (deviceFilter && p.device_id !== deviceFilter) return false;
    if (errorsOnly && p.status !== "error" && !hasOidMiss(p)) return false;
    return true;
  });

  const errorCount = pollLogs.filter((p) => p.status === "error").length;

  const opBadgeClass = (ev: PollEvent) => {
    if (
      ev.status === "error" ||
      ev.operation === "AUTH_FAIL" ||
      ev.operation === "ACCESS_DENIED" ||
      ev.operation === "CHAOS_DROP"
    ) {
      return "bg-rose-500/20 text-rose-300 border border-rose-500/40";
    }
    if (ev.operation === "SET") return "bg-amber-500/20 text-amber-300";
    if (ev.operation === "GETBULK") return "bg-indigo-500/20 text-indigo-300";
    return "bg-sky-500/20 text-sky-300";
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[#233047] bg-[#111827] px-4 py-3">
        <div className="flex items-center gap-2 text-sm font-semibold text-slate-100">
          <Activity className="w-4 h-4 text-sky-400" />
          Live Incoming SNMP Polling Stream ({filtered.length} recent events)
          {errorCount > 0 && (
            <span className="inline-flex items-center gap-1 rounded-full bg-rose-500/20 px-2 py-0.5 text-[11px] font-medium text-rose-300">
              <AlertTriangle className="w-3 h-3" /> {errorCount} error{errorCount === 1 ? "" : "s"}
            </span>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-2 text-xs">
          <select
            value={deviceFilter}
            onChange={(e) => setDeviceFilter(e.target.value)}
            className="rounded-lg border border-[#2a3954] bg-[#0c121e] px-2.5 py-1.5 text-slate-100"
          >
            <option value="">All Devices</option>
            {devices.map((d) => (
              <option key={d.id} value={d.id}>
                {d.name}
              </option>
            ))}
          </select>
          <button
            onClick={() => setErrorsOnly((v) => !v)}
            className={`rounded-lg px-3 py-1.5 font-medium ${
              errorsOnly
                ? "bg-rose-600 text-white"
                : "bg-slate-800 text-slate-300 hover:text-slate-100"
            }`}
          >
            Errors &amp; Misses
          </button>
          <button
            onClick={() => {
              const next = !showLogFile;
              setShowLogFile(next);
              if (next) loadLogTail(logFileType);
            }}
            className={`flex items-center gap-1 rounded-lg px-3 py-1.5 font-medium ${
              showLogFile
                ? "bg-sky-600 text-white"
                : "bg-slate-800 text-slate-300 hover:text-sky-300"
            }`}
          >
            <FileText className="w-3.5 h-3.5" /> Log File
          </button>
          <button
            onClick={async () => {
              await api.clearPollLogs();
              onRefresh();
            }}
            className="flex items-center gap-1 rounded-lg bg-slate-800 px-3 py-1.5 text-slate-300 hover:text-rose-300"
          >
            <Trash2 className="w-3.5 h-3.5" /> Clear
          </button>
        </div>
      </div>

      {showLogFile && (
        <div className="rounded-xl border border-[#233047] bg-[#111827] p-3 space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
            <div className="flex items-center gap-2">
              <button
                onClick={() => {
                  setLogFileType("snmp_traffic");
                  loadLogTail("snmp_traffic");
                }}
                className={`rounded px-2.5 py-1 font-medium ${
                  logFileType === "snmp_traffic"
                    ? "bg-sky-600 text-white"
                    : "bg-slate-800 text-slate-300"
                }`}
              >
                snmp_traffic.log
              </button>
              <button
                onClick={() => {
                  setLogFileType("simulator");
                  loadLogTail("simulator");
                }}
                className={`rounded px-2.5 py-1 font-medium ${
                  logFileType === "simulator"
                    ? "bg-sky-600 text-white"
                    : "bg-slate-800 text-slate-300"
                }`}
              >
                simulator.log
              </button>
              {hubAgents.length > 0 && (
                <select
                  value={logAgent}
                  onChange={(e) => {
                    const nextAgent = e.target.value;
                    setLogAgent(nextAgent);
                    loadLogTail(logFileType, nextAgent);
                  }}
                  className="rounded border border-[#2a3954] bg-[#0c121e] px-2 py-1 text-slate-200"
                >
                  <option value="">Hub Log</option>
                  {hubAgents.map((a) => (
                    <option key={a} value={a}>
                      Agent: {a}
                    </option>
                  ))}
                </select>
              )}
              {logTail && (
                <span className="font-mono text-[11px] text-slate-400">
                  {logTail.path} ({logTail.count} lines)
                </span>
              )}
            </div>
            <button
              onClick={() => loadLogTail(logFileType)}
              disabled={loadingLog}
              className="flex items-center gap-1 rounded bg-slate-800 px-2.5 py-1 text-slate-300 hover:text-white disabled:opacity-50"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loadingLog ? "animate-spin" : ""}`} /> Refresh
            </button>
          </div>
          {logError ? (
            <div className="rounded bg-rose-950/40 px-3 py-2 text-xs text-rose-300">{logError}</div>
          ) : (
            <pre className="max-h-72 overflow-auto rounded-lg bg-[#080c14] p-3 font-mono text-[11px] leading-relaxed text-slate-300 whitespace-pre-wrap break-all">
              {logTail && logTail.lines.length > 0
                ? logTail.lines.join("\n")
                : "Log file is currently empty."}
            </pre>
          )}
        </div>
      )}

      <div className="overflow-x-auto rounded-xl border border-[#233047] bg-[#111827]">
        <table className="w-full text-left text-xs">
          <thead className="border-b border-[#233047] bg-[#0c121e] text-slate-400 uppercase text-[10px]">
            <tr>
              <th className="px-3 py-2.5">Time</th>
              <th className="px-3 py-2.5">Source NMS</th>
              <th className="px-3 py-2.5">Device</th>
              <th className="px-3 py-2.5">Auth</th>
              <th className="px-3 py-2.5">Op</th>
              <th className="px-3 py-2.5">Requested OID(s)</th>
              <th className="px-3 py-2.5">Result / Diagnostic</th>
              <th className="px-3 py-2.5 text-right">Latency</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-[#1b2538] font-mono">
            {filtered.length === 0 ? (
              <tr>
                <td colSpan={8} className="px-4 py-10 text-center font-sans text-slate-500">
                  Waiting for incoming SNMP GET / GETNEXT / GETBULK / SET traffic... Auth failures and VACM denials from your NMS will also appear here.
                </td>
              </tr>
            ) : (
              filtered.map((ev, i) => {
                const isError = ev.status === "error";
                const isMiss = !isError && hasOidMiss(ev);
                return (
                  <tr
                    key={i}
                    className={
                      isError
                        ? "bg-rose-950/20 hover:bg-rose-950/30"
                        : isMiss
                        ? "bg-amber-950/10 hover:bg-amber-950/20"
                        : "hover:bg-[#162033]"
                    }
                  >
                    <td className="px-3 py-2 text-slate-400 whitespace-nowrap">
                      {new Date(ev.timestamp).toLocaleTimeString()}
                    </td>
                    <td className="px-3 py-2 text-slate-300 whitespace-nowrap">
                      {ev.source || "—"}
                    </td>
                    <td className="px-3 py-2 font-sans text-slate-200 whitespace-nowrap">
                      {ev.device_name}
                    </td>
                    <td className="px-3 py-2 text-slate-300 whitespace-nowrap">
                      {ev.version ? (
                        <span>
                          <span className="uppercase text-slate-400">{ev.version}</span>
                          {ev.security_name ? ` · ${ev.security_name}` : ""}
                          {ev.version === "v3" && ev.security_level
                            ? ` (${ev.security_level})`
                            : ""}
                        </span>
                      ) : (
                        "—"
                      )}
                    </td>
                    <td className="px-3 py-2 whitespace-nowrap">
                      <span
                        className={`rounded px-1.5 py-0.5 text-[10px] font-semibold ${opBadgeClass(
                          ev
                        )}`}
                      >
                        {ev.operation}
                      </span>
                    </td>
                    <td className="px-3 py-2 text-sky-300 max-w-xs truncate">
                      {ev.requested_oids.length > 0
                        ? ev.requested_oids.map((o) => `.${o}`).join(", ")
                        : "—"}
                    </td>
                    <td
                      className={`px-3 py-2 max-w-md truncate ${
                        isError
                          ? "text-rose-300 font-sans"
                          : isMiss
                          ? "text-amber-300"
                          : "text-emerald-300"
                      }`}
                      title={
                        isError
                          ? ev.error || ""
                          : ev.results.map((r) => `${r.oid}=${r.value} (${r.type})`).join(" | ")
                      }
                    >
                      {isError
                        ? ev.error || "SNMP error"
                        : ev.results.map((r) => `${r.value} (${r.type})`).join(" | ")}
                    </td>
                    <td className="px-3 py-2 text-right text-slate-400 whitespace-nowrap">
                      {ev.latency_ms}ms
                    </td>
                  </tr>
                );
              })
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
};
