import React, { useState } from "react";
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
  const [logTail, setLogTail] = useState<LogTailResponse | null>(null);
  const [logError, setLogError] = useState<string | null>(null);
  const [loadingLog, setLoadingLog] = useState(false);

  const loadLogTail = async (target: "snmp_traffic" | "simulator" = logFileType) => {
    setLoadingLog(true);
    setLogError(null);
    try {
      const data = await api.tailLogFile(target, 200);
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
    if (ev.status === "error" || ev.operation === "AUTH_FAIL" || ev.operation === "ACCESS_DENIED") {
      return "bg-rose-500/15 text-rose-300 border border-rose-500/35";
    }
    if (ev.operation === "SET") return "bg-amber-500/15 text-amber-300 border border-amber-500/30";
    if (ev.operation === "GETBULK") return "bg-teal-500/15 text-teal-300 border border-teal-500/30";
    return "bg-sky-500/15 text-sky-300 border border-sky-400/25";
  };

  return (
    <div className="space-y-5">
      <div className="surface-panel flex flex-wrap items-center justify-between gap-3 px-5 py-4">
        <div className="flex flex-wrap items-center gap-2.5 text-sm font-medium text-slate-100">
          <Activity className="w-4 h-4 text-sky-400 shrink-0" aria-hidden="true" />
          <span className="font-mono tabular-nums">
            {filtered.length} recent {filtered.length === 1 ? "event" : "events"}
          </span>
          {errorCount > 0 && (
            <span className="inline-flex items-center gap-1 rounded-md bg-rose-500/15 border border-rose-500/35 px-2 py-0.5 text-xs font-medium text-rose-300">
              <AlertTriangle className="w-3.5 h-3.5" aria-hidden="true" />
              {errorCount} error{errorCount === 1 ? "" : "s"}
            </span>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <label htmlFor="poll-device-filter" className="sr-only">
            Filter events by device
          </label>
          <select
            id="poll-device-filter"
            value={deviceFilter}
            onChange={(e) => setDeviceFilter(e.target.value)}
            className="input-field w-auto min-w-[160px]"
          >
            <option value="">All devices</option>
            {devices.map((d) => (
              <option key={d.id} value={d.id}>
                {d.name}
              </option>
            ))}
          </select>

          <button
            type="button"
            aria-pressed={errorsOnly}
            onClick={() => setErrorsOnly((v) => !v)}
            className={`btn ${errorsOnly ? "btn-danger" : "btn-secondary"}`}
          >
            Errors and misses
          </button>

          <button
            type="button"
            aria-expanded={showLogFile}
            onClick={() => {
              const next = !showLogFile;
              setShowLogFile(next);
              if (next) loadLogTail(logFileType);
            }}
            className={`btn ${
              showLogFile ? "bg-sky-400/15 text-sky-200 border border-sky-400/40" : "btn-secondary"
            }`}
          >
            <FileText className="w-4 h-4" aria-hidden="true" />
            <span>Log file</span>
          </button>

          <button
            type="button"
            onClick={async () => {
              await api.clearPollLogs();
              onRefresh();
            }}
            className="btn btn-secondary"
          >
            <Trash2 className="w-4 h-4" aria-hidden="true" />
            <span>Clear</span>
          </button>
        </div>
      </div>

      {showLogFile && (
        <section className="surface-panel p-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                aria-pressed={logFileType === "snmp_traffic"}
                onClick={() => {
                  setLogFileType("snmp_traffic");
                  loadLogTail("snmp_traffic");
                }}
                className={`filter-chip ${logFileType === "snmp_traffic" ? "filter-chip-active" : ""}`}
              >
                snmp_traffic.log
              </button>
              <button
                type="button"
                aria-pressed={logFileType === "simulator"}
                onClick={() => {
                  setLogFileType("simulator");
                  loadLogTail("simulator");
                }}
                className={`filter-chip ${logFileType === "simulator" ? "filter-chip-active" : ""}`}
              >
                simulator.log
              </button>
              {logTail && (
                <span className="font-mono tabular-nums text-xs text-slate-400">
                  {logTail.path} ({logTail.count} lines)
                </span>
              )}
            </div>
            <button
              type="button"
              onClick={() => loadLogTail(logFileType)}
              disabled={loadingLog}
              className="btn btn-secondary"
            >
              <RefreshCw
                className={`w-4 h-4 ${loadingLog ? "animate-spin" : ""}`}
                aria-hidden="true"
              />
              <span>Refresh</span>
            </button>
          </div>

          {logError ? (
            <div
              role="alert"
              className="rounded-lg border border-rose-500/40 bg-rose-950/30 px-3.5 py-2.5 text-sm text-rose-200"
            >
              {logError}
            </div>
          ) : (
            <pre className="max-h-72 overflow-auto rounded-lg bg-noc-inset border border-[var(--border-subtle)] p-3.5 font-mono text-xs leading-relaxed text-slate-300 whitespace-pre-wrap break-all">
              {logTail && logTail.lines.length > 0
                ? logTail.lines.join("\n")
                : "Log file is currently empty."}
            </pre>
          )}
        </section>
      )}

      <div className="surface-panel overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-left text-[13px]">
            <thead className="border-b border-[var(--border-subtle)] bg-noc-rail text-slate-300 text-xs font-medium">
              <tr>
                <th className="px-2.5 py-3">Time</th>
                <th className="px-2.5 py-3">Source NMS</th>
                <th className="px-2.5 py-3">Device</th>
                <th className="px-2.5 py-3">Auth</th>
                <th className="px-2.5 py-3">Op</th>
                <th className="px-2.5 py-3">Requested OIDs</th>
                <th className="px-2.5 py-3">Result or diagnostic</th>
                <th className="px-2.5 py-3 text-right">Latency</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--border-subtle)] font-mono text-xs">
              {filtered.length === 0 ? (
                <tr>
                  <td colSpan={8} className="px-4 py-10 text-center font-sans text-sm text-slate-400">
                    No SNMP polling traffic recorded yet. Incoming GET, GETNEXT, GETBULK, SET requests, and auth errors appear here live.
                  </td>
                </tr>
              ) : (
                filtered.map((ev, idx) => {
                  const isError = ev.status === "error";
                  const isMiss = !isError && hasOidMiss(ev);
                  const rowKey = `${ev.timestamp}-${ev.device_id}-${ev.operation}-${ev.requested_oids[0] || "none"}-${idx}`;
                  return (
                    <tr
                      key={rowKey}
                      className={
                        isError
                          ? "bg-rose-950/20 hover:bg-rose-950/30"
                          : isMiss
                          ? "bg-amber-950/15 hover:bg-amber-950/25"
                          : "hover:bg-noc-hover/60"
                      }
                    >
                      <td className="px-2.5 py-2.5 text-slate-400 whitespace-nowrap tabular-nums">
                        {new Date(ev.timestamp).toLocaleTimeString()}
                      </td>
                      <td className="px-2.5 py-2.5 text-slate-300 whitespace-nowrap">
                        {ev.source || "—"}
                      </td>
                      <td className="px-2.5 py-2.5 font-sans text-[13px] text-slate-100 whitespace-nowrap max-w-[155px] truncate" title={ev.device_name}>
                        {ev.device_name}
                      </td>
                      <td className="px-2.5 py-2.5 text-slate-300 whitespace-nowrap max-w-[165px] truncate">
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
                      <td className="px-2.5 py-2.5 whitespace-nowrap">
                        <span className={`rounded px-2 py-0.5 text-xs font-medium ${opBadgeClass(ev)}`}>
                          {ev.operation}
                        </span>
                      </td>
                      <td
                        className="px-2.5 py-2.5 text-sky-300 max-w-[135px] truncate"
                        title={
                          ev.requested_oids.length > 0
                            ? ev.requested_oids.map((o) => `.${o}`).join(", ")
                            : ""
                        }
                      >
                        {ev.requested_oids.length > 0
                          ? ev.requested_oids.map((o) => `.${o}`).join(", ")
                          : "—"}
                      </td>
                      <td
                        className={`px-2.5 py-2.5 max-w-[180px] truncate ${
                          isError
                            ? "text-rose-300 font-sans text-[13px]"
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
                      <td className="px-2.5 py-2.5 text-right text-slate-300 whitespace-nowrap tabular-nums">
                        {ev.latency_ms} ms
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
};
