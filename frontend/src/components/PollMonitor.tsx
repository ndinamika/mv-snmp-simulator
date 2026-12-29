import React, { useEffect, useMemo, useState } from "react";
import {
  AlertTriangle,
  Check,
  CheckCheck,
  ChevronDown,
  ChevronRight,
  Copy,
  FileText,
  Pause,
  Play,
  RefreshCw,
  Search,
  ShieldAlert,
  Trash2,
  X,
} from "lucide-react";
import { api, type DeviceSummary, type LogTailResponse, type PollEvent } from "../api/client";
import { copyToClipboard } from "../utils/snmpCli";
import {
  isAuthOrAccessEvent,
  isChaosDropEvent,
  isOidMissEvent,
  isRealSnmpError,
  makePollEventId,
} from "../utils/pollEvents";

type IssueFilter = "all" | "any_issue" | "snmp_error" | "auth" | "chaos" | "miss";

interface Props {
  devices: DeviceSummary[];
  pollLogs: PollEvent[];
  clearBadgeOnView: boolean;
  onToggleClearBadgeOnView: (next: boolean) => void;
  unseenErrorCount: number;
  onMarkErrorsSeen: () => void;
  onRefresh: () => void;
}

function makeEventKey(ev: PollEvent, fallbackIdx: number): string {
  return `${makePollEventId(ev)}|${fallbackIdx}`;
}

export const PollMonitor: React.FC<Props> = ({
  devices,
  pollLogs,
  clearBadgeOnView,
  onToggleClearBadgeOnView,
  unseenErrorCount,
  onMarkErrorsSeen,
  onRefresh,
}) => {
  const [deviceFilter, setDeviceFilter] = useState("");
  const [searchQuery, setSearchQuery] = useState("");
  const [opFilter, setOpFilter] = useState("ALL");
  const [issueFilter, setIssueFilter] = useState<IssueFilter>("all");

  const [paused, setPaused] = useState(false);
  const [pausedSnapshot, setPausedSnapshot] = useState<PollEvent[]>([]);
  const [expandedKey, setExpandedKey] = useState<string | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  const [showLogFile, setShowLogFile] = useState(false);
  const [logFileType, setLogFileType] = useState<"snmp_traffic" | "simulator">("snmp_traffic");
  const [logAgent, setLogAgent] = useState("");
  const [hubAgents, setHubAgents] = useState<string[]>([]);
  const [logTail, setLogTail] = useState<LogTailResponse | null>(null);
  const [logSearch, setLogSearch] = useState("");
  const [logError, setLogError] = useState<string | null>(null);
  const [loadingLog, setLoadingLog] = useState(false);

  useEffect(() => {
    api
      .logStatus()
      .then((s) => {
        if (s.mode === "hub" && Array.isArray(s.agents)) setHubAgents(s.agents);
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
      setLogTail(await api.tailLogFile(target, 200, agentId));
    } catch (e) {
      setLogError((e as Error).message);
    } finally {
      setLoadingLog(false);
    }
  };

  const activeSource = paused ? pausedSnapshot : pollLogs;
  const bufferedCount = paused ? Math.max(0, pollLogs.length - pausedSnapshot.length) : 0;

  const availableOps = useMemo(() => {
    const base = ["GET", "GETNEXT", "GETBULK", "SET", "CHAOS_DROP", "AUTH_FAIL", "ACCESS_DENIED"];
    const present = new Set(activeSource.map((p) => p.operation));
    return ["ALL", ...base.filter((o) => present.has(o) || ["GET", "GETBULK", "SET"].includes(o))];
  }, [activeSource]);

  const realErrorCount = useMemo(
    () => activeSource.filter(isRealSnmpError).length,
    [activeSource]
  );
  const authErrorCount = useMemo(
    () => activeSource.filter(isAuthOrAccessEvent).length,
    [activeSource]
  );
  const chaosDropCount = useMemo(
    () => activeSource.filter(isChaosDropEvent).length,
    [activeSource]
  );
  const oidMissCount = useMemo(
    () => activeSource.filter(isOidMissEvent).length,
    [activeSource]
  );
  const totalIssueCount = realErrorCount + authErrorCount + chaosDropCount + oidMissCount;

  const filtered = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return activeSource.filter((p) => {
      if (deviceFilter && p.device_id !== deviceFilter) return false;
      if (opFilter !== "ALL" && p.operation !== opFilter) return false;
      if (issueFilter === "any_issue" && p.status !== "error" && !isOidMissEvent(p)) return false;
      if (issueFilter === "snmp_error" && !isRealSnmpError(p)) return false;
      if (issueFilter === "auth" && !isAuthOrAccessEvent(p)) return false;
      if (issueFilter === "chaos" && !isChaosDropEvent(p)) return false;
      if (issueFilter === "miss" && !isOidMissEvent(p)) return false;
      if (q) {
        const resText = p.results.map((r) => `${r.oid} ${r.type} ${r.value}`).join(" ");
        const hay = `${p.source ?? ""} ${p.device_name} ${p.operation} ${p.version ?? ""} ${p.security_name ?? ""} ${p.requested_oids.join(" ")} ${p.error ?? ""} ${resText}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [activeSource, deviceFilter, opFilter, issueFilter, searchQuery]);

  const filteredLogLines = useMemo(() => {
    if (!logTail) return [];
    const q = logSearch.trim().toLowerCase();
    return q ? logTail.lines.filter((line) => line.toLowerCase().includes(q)) : logTail.lines;
  }, [logTail, logSearch]);

  const handleTogglePause = () => {
    if (!paused) {
      setPausedSnapshot(pollLogs);
      setPaused(true);
    } else {
      setPaused(false);
    }
  };

  const handleCopy = async (key: string, text: string) => {
    if (await copyToClipboard(text)) {
      setCopiedKey(key);
      setTimeout(() => setCopiedKey((cur) => (cur === key ? null : cur)), 1400);
    }
  };

  const opBadgeClass = (ev: PollEvent) => {
    if (isRealSnmpError(ev)) {
      return "bg-rose-500/20 text-rose-300 border border-rose-500/40";
    }
    if (isAuthOrAccessEvent(ev) || isChaosDropEvent(ev)) {
      return "bg-amber-500/20 text-amber-300 border border-amber-500/40";
    }
    if (ev.operation === "SET") return "bg-amber-500/20 text-amber-300";
    if (ev.operation === "GETBULK") return "bg-slate-700/70 text-slate-200";
    return "bg-sky-500/20 text-sky-300";
  };

  const toggleIssueFilter = (next: IssueFilter) =>
    setIssueFilter((cur) => (cur === next ? "all" : next));

  return (
    <div className="space-y-4">
      {/* Page Header */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="text-xl font-bold tracking-tight text-white">Live SNMP Traffic</h1>
            <span className="font-mono text-xs text-slate-400 tabular-nums">
              {filtered.length} / {activeSource.length} events
            </span>
            {realErrorCount > 0 && (
              <button
                type="button"
                onClick={() => toggleIssueFilter("snmp_error")}
                title="SNMP protocol / SET errors — click to filter"
                className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-medium transition ${
                  issueFilter === "snmp_error"
                    ? "bg-rose-600 border-rose-400 text-white"
                    : "bg-rose-500/20 border-rose-500/35 text-rose-300 hover:bg-rose-500/30"
                }`}
              >
                <AlertTriangle className="w-3 h-3" /> {realErrorCount} SNMP error
                {realErrorCount === 1 ? "" : "s"}
              </button>
            )}
            {authErrorCount > 0 && (
              <button
                type="button"
                onClick={() => toggleIssueFilter("auth")}
                title="Wrong community string, USM auth failure, or VACM rejection (expected during negative credential tests) — click to filter"
                className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-medium transition ${
                  issueFilter === "auth"
                    ? "bg-amber-600 border-amber-400 text-white"
                    : "bg-amber-500/15 border-amber-500/35 text-amber-300 hover:bg-amber-500/25"
                }`}
              >
                <ShieldAlert className="w-3 h-3" /> {authErrorCount} auth/access
              </button>
            )}
            {chaosDropCount > 0 && (
              <button
                type="button"
                onClick={() => toggleIssueFilter("chaos")}
                title="Intentional simulated packet loss or blackhole drops — click to filter"
                className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-medium transition ${
                  issueFilter === "chaos"
                    ? "bg-slate-600 border-slate-400 text-white"
                    : "bg-slate-700/60 border-slate-600 text-slate-300 hover:bg-slate-700"
                }`}
              >
                {chaosDropCount} chaos drop{chaosDropCount === 1 ? "" : "s"}
              </button>
            )}
            {oidMissCount > 0 && (
              <button
                type="button"
                onClick={() => toggleIssueFilter("miss")}
                title="NoSuchObject / NoSuchInstance responses — click to filter"
                className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-medium transition ${
                  issueFilter === "miss"
                    ? "bg-amber-600 border-amber-400 text-white"
                    : "bg-amber-500/10 border-amber-500/30 text-amber-200 hover:bg-amber-500/20"
                }`}
              >
                {oidMissCount} OID miss{oidMissCount === 1 ? "" : "es"}
              </button>
            )}
          </div>
          <p className="text-xs text-slate-400 mt-0.5">
            Real-time incoming SNMP polls, auth/credential checks, OID misses, and raw traffic log files.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 text-xs">
          <label
            className="inline-flex items-center gap-1.5 rounded-lg border border-noc-border bg-noc-surface px-2.5 py-1.5 text-[11px] text-slate-300 cursor-pointer select-none hover:border-noc-borderStrong"
            title="Automatically clear the navigation error badge once you open Live SNMP Traffic"
          >
            <input
              type="checkbox"
              checked={clearBadgeOnView}
              onChange={(e) => onToggleClearBadgeOnView(e.target.checked)}
              className="rounded border-slate-600 bg-slate-800 text-sky-500"
            />
            Clear badge on view
          </label>

          {unseenErrorCount > 0 && (
            <button
              type="button"
              onClick={onMarkErrorsSeen}
              title="Dismiss current error badge without clearing the poll log"
              className="inline-flex items-center gap-1 rounded-lg border border-emerald-500/35 bg-emerald-500/15 px-2.5 py-1.5 text-[11px] font-medium text-emerald-300 hover:bg-emerald-500/25 transition"
            >
              <CheckCheck className="w-3.5 h-3.5" /> Acknowledge ({unseenErrorCount})
            </button>
          )}
          <button
            type="button"
            onClick={handleTogglePause}
            className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 font-medium transition ${
              paused
                ? "border-amber-500/50 bg-amber-500/20 text-amber-200"
                : "border-noc-borderStrong bg-noc-surface text-slate-200 hover:bg-noc-elevated"
            }`}
          >
            {paused ? (
              <>
                <Play className="w-3.5 h-3.5 fill-current" />
                Resume{bufferedCount > 0 ? ` (+${bufferedCount})` : ""}
              </>
            ) : (
              <>
                <Pause className="w-3.5 h-3.5" /> Pause
              </>
            )}
          </button>

          <button
            type="button"
            onClick={() => {
              const next = !showLogFile;
              setShowLogFile(next);
              if (next) loadLogTail(logFileType, logAgent);
            }}
            className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 font-medium transition ${
              showLogFile
                ? "border-sky-500/50 bg-sky-600 text-white"
                : "border-noc-borderStrong bg-noc-surface text-slate-300 hover:text-sky-300"
            }`}
          >
            <FileText className="w-3.5 h-3.5" /> Log File
          </button>

          <button
            type="button"
            onClick={async () => {
              await api.clearPollLogs();
              setPausedSnapshot([]);
              setExpandedKey(null);
              onRefresh();
            }}
            className="inline-flex items-center gap-1.5 rounded-lg border border-noc-borderStrong bg-noc-surface px-3 py-1.5 text-slate-300 hover:text-rose-300 transition"
          >
            <Trash2 className="w-3.5 h-3.5" /> Clear
          </button>
        </div>
      </div>

      {/* Single-Row Filter Bar */}
      <div className="flex flex-wrap items-center gap-2 text-xs">
        <div className="relative flex-1 min-w-[200px]">
          <Search className="w-3.5 h-3.5 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Search by OID, source NMS IP, value, community, or error..."
            className="w-full rounded-lg border border-noc-borderStrong bg-noc-surface pl-8 pr-7 py-1.5 text-xs text-slate-100 placeholder:text-slate-500 focus:border-sky-500"
          />
          {searchQuery && (
            <button
              type="button"
              onClick={() => setSearchQuery("")}
              className="absolute right-2 top-1/2 -translate-y-1/2 text-slate-500 hover:text-slate-200"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          )}
        </div>

        <select
          aria-label="Filter by device"
          value={deviceFilter}
          onChange={(e) => setDeviceFilter(e.target.value)}
          className="rounded-lg border border-noc-borderStrong bg-noc-surface px-2.5 py-1.5 text-slate-100"
        >
          <option value="">All Devices</option>
          {devices.map((d) => (
            <option key={d.id} value={d.id}>
              {d.name}
            </option>
          ))}
        </select>

        <select
          aria-label="Filter by operation"
          value={opFilter}
          onChange={(e) => setOpFilter(e.target.value)}
          className="rounded-lg border border-noc-borderStrong bg-noc-surface px-2.5 py-1.5 font-mono text-slate-100"
        >
          {availableOps.map((op) => (
            <option key={op} value={op}>
              {op === "ALL" ? "All Operations" : op}
            </option>
          ))}
        </select>

        <button
          type="button"
          onClick={() => toggleIssueFilter("any_issue")}
          className={`rounded-lg border px-2.5 py-1.5 font-medium transition ${
            issueFilter !== "all"
              ? "border-rose-500/50 bg-rose-600 text-white"
              : "border-noc-borderStrong bg-noc-surface text-slate-300 hover:text-white"
          }`}
        >
          Issues ({totalIssueCount})
        </button>
      </div>

      {/* Collapsible Raw Log File Viewer */}
      {showLogFile && (
        <div className="noc-card p-3.5 space-y-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => {
                  setLogFileType("snmp_traffic");
                  loadLogTail("snmp_traffic", logAgent);
                }}
                className={`rounded-md px-2.5 py-1 font-medium transition ${
                  logFileType === "snmp_traffic"
                    ? "bg-sky-600 text-white"
                    : "bg-noc-inset border border-noc-border text-slate-300"
                }`}
              >
                snmp_traffic.log
              </button>
              <button
                type="button"
                onClick={() => {
                  setLogFileType("simulator");
                  loadLogTail("simulator", logAgent);
                }}
                className={`rounded-md px-2.5 py-1 font-medium transition ${
                  logFileType === "simulator"
                    ? "bg-sky-600 text-white"
                    : "bg-noc-inset border border-noc-border text-slate-300"
                }`}
              >
                simulator.log
              </button>
              {hubAgents.length > 0 && (
                <select
                  aria-label="Select log source agent"
                  value={logAgent}
                  onChange={(e) => {
                    const nextAgent = e.target.value;
                    setLogAgent(nextAgent);
                    loadLogTail(logFileType, nextAgent);
                  }}
                  className="rounded-md border border-noc-borderStrong bg-noc-inset px-2 py-1 text-slate-200"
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
                  {filteredLogLines.length}/{logTail.count} lines
                </span>
              )}
            </div>

            <div className="flex items-center gap-2">
              <input
                value={logSearch}
                onChange={(e) => setLogSearch(e.target.value)}
                placeholder="Grep log..."
                className="w-40 rounded-md border border-noc-borderStrong bg-noc-inset px-2.5 py-1 text-xs text-slate-100 placeholder:text-slate-500"
              />
              {logTail && filteredLogLines.length > 0 && (
                <button
                  type="button"
                  onClick={() => handleCopy("log:all", filteredLogLines.join("\n"))}
                  className="inline-flex items-center gap-1 rounded-md border border-noc-borderStrong bg-noc-inset px-2.5 py-1 text-slate-300 hover:text-white"
                >
                  {copiedKey === "log:all" ? (
                    <Check className="w-3.5 h-3.5 text-emerald-400" />
                  ) : (
                    <Copy className="w-3.5 h-3.5" />
                  )}
                  Copy
                </button>
              )}
              <button
                type="button"
                onClick={() => loadLogTail(logFileType, logAgent)}
                disabled={loadingLog}
                className="inline-flex items-center gap-1 rounded-md border border-noc-borderStrong bg-noc-inset px-2.5 py-1 text-slate-300 hover:text-white disabled:opacity-50"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${loadingLog ? "animate-spin" : ""}`} /> Refresh
              </button>
            </div>
          </div>

          {logError ? (
            <div className="rounded-lg bg-rose-950/40 border border-rose-500/35 px-3 py-2 text-xs text-rose-300">
              {logError}
            </div>
          ) : (
            <pre className="max-h-72 overflow-auto rounded-lg border border-noc-border bg-noc-code p-3 font-mono text-[11px] leading-relaxed text-slate-300 whitespace-pre-wrap break-all">
              {filteredLogLines.length > 0 ? filteredLogLines.join("\n") : "No matching log lines."}
            </pre>
          )}
        </div>
      )}

      {/* Expandable Polling Table */}
      <div className="overflow-x-auto noc-card">
        <table className="w-full table-fixed text-left text-xs">
          <thead className="border-b border-noc-border bg-noc-elevated/60 text-slate-400 uppercase text-[10px] font-semibold tracking-wider">
            <tr>
              <th className="w-7 px-2 py-2.5" aria-label="Expand row" />
              <th className="w-[80px] px-2 py-2.5">Time</th>
              <th className="w-[12%] px-2 py-2.5">Source NMS</th>
              <th className="w-[14%] px-2 py-2.5">Device</th>
              <th className="w-[10%] px-2 py-2.5 hidden xl:table-cell">Auth</th>
              <th className="w-[74px] px-2 py-2.5">Op</th>
              <th className="w-[18%] px-2 py-2.5">Requested OID(s)</th>
              <th className="px-2 py-2.5">Result / Diagnostic</th>
              <th
                className="w-[70px] px-2.5 py-2.5 text-right"
                title="Measured agent processing latency plus any configured chaos delay"
              >
                Latency
              </th>
            </tr>
          </thead>
          <tbody className="divide-y divide-noc-border/70 font-mono">
            {filtered.length === 0 ? (
              <tr>
                <td colSpan={9} className="px-4 py-12 text-center font-sans text-slate-500">
                  {activeSource.length === 0
                    ? "Waiting for incoming SNMP GET / GETNEXT / GETBULK / SET traffic..."
                    : "No polling events match your current filters."}
                </td>
              </tr>
            ) : (
              filtered.map((ev, idx) => {
                const rowKey = makeEventKey(ev, idx);
                const isRealErr = isRealSnmpError(ev);
                const isExpectedErr = isAuthOrAccessEvent(ev) || isChaosDropEvent(ev);
                const isError = ev.status === "error";
                const isMiss = !isError && isOidMissEvent(ev);
                const isExpanded = expandedKey === rowKey;
                const isNextOp = ev.operation === "GETNEXT" || ev.operation === "GETBULK";
                const showResponseOid =
                  !isError &&
                  ev.results.length > 0 &&
                  (isNextOp || ev.results.some((r, ri) => r.oid !== ev.requested_oids[ri]));
                const authLabel = ev.version
                  ? `${ev.version.toUpperCase()} ${ev.security_name || ""}`.trim()
                  : "—";
                const reqOidsText =
                  ev.requested_oids.length > 0
                    ? ev.requested_oids.map((o) => `.${o}`).join(", ")
                    : "—";
                const resultText = isError
                  ? ev.error || "SNMP error"
                  : ev.results.length === 0
                  ? "—"
                  : ev.results.length > 1
                  ? `${ev.results.length} varbinds — ${
                      showResponseOid ? `.${ev.results[0].oid} = ` : ""
                    }${ev.results[0].value}`
                  : showResponseOid
                  ? `.${ev.results[0].oid} = ${ev.results[0].value} (${ev.results[0].type})`
                  : `${ev.results[0].value} (${ev.results[0].type})`;

                return (
                  <React.Fragment key={rowKey}>
                    <tr
                      tabIndex={0}
                      aria-expanded={isExpanded}
                      onClick={() => setExpandedKey(isExpanded ? null : rowKey)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter" || e.key === " ") {
                          e.preventDefault();
                          setExpandedKey(isExpanded ? null : rowKey);
                        }
                      }}
                      className={`cursor-pointer transition-colors focus:outline-none focus:bg-noc-elevated/80 ${
                        isRealErr
                          ? "bg-rose-950/20 hover:bg-rose-950/30"
                          : isExpectedErr || isMiss
                          ? "bg-amber-950/15 hover:bg-amber-950/25"
                          : "hover:bg-noc-elevated/70"
                      }`}
                    >
                      <td className="px-2 py-2 text-slate-500">
                        {isExpanded ? (
                          <ChevronDown className="w-3.5 h-3.5" />
                        ) : (
                          <ChevronRight className="w-3.5 h-3.5" />
                        )}
                      </td>
                      <td className="px-2 py-2 text-slate-400 whitespace-nowrap tabular-nums">
                        {new Date(ev.timestamp).toLocaleTimeString([], { hour12: false })}
                      </td>
                      <td
                        className="px-2 py-2 text-slate-300 truncate"
                        title={ev.source || undefined}
                      >
                        {ev.source || "—"}
                      </td>
                      <td
                        className="px-2 py-2 font-sans text-slate-200 truncate"
                        title={ev.device_name}
                      >
                        {ev.device_name}
                      </td>
                      <td
                        className="px-2 py-2 text-slate-300 truncate hidden xl:table-cell"
                        title={authLabel}
                      >
                        {authLabel}
                      </td>
                      <td className="px-2 py-2 whitespace-nowrap">
                        <span
                          className={`rounded px-1.5 py-0.5 text-[10px] font-semibold ${opBadgeClass(
                            ev
                          )}`}
                        >
                          {ev.operation}
                        </span>
                      </td>
                      <td className="px-2 py-2 text-slate-200 truncate" title={reqOidsText}>
                        {reqOidsText}
                      </td>
                      <td
                        title={resultText}
                        className={`px-2 py-2 truncate ${
                          isRealErr
                            ? "text-rose-300 font-sans"
                            : isExpectedErr
                            ? "text-amber-200 font-sans"
                            : isMiss
                            ? "text-amber-300"
                            : "text-emerald-300"
                        }`}
                      >
                        {resultText}
                      </td>
                      <td className="px-2.5 py-2 text-right text-slate-400 whitespace-nowrap tabular-nums">
                        {ev.latency_ms}ms
                      </td>
                    </tr>

                    {isExpanded && (
                      <tr className="bg-noc-code/90">
                        <td colSpan={9} className="px-5 py-3.5 font-sans">
                          <div className="space-y-3 text-xs">
                            <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-400">
                              <div className="flex flex-wrap items-center gap-3">
                                <span>
                                  Device: <strong className="text-slate-200">{ev.device_name}</strong>
                                </span>
                                <span>
                                  Source:{" "}
                                  <strong className="font-mono text-slate-200">
                                    {ev.source || "internal"}
                                  </strong>
                                </span>
                                <span className="font-mono">{ev.timestamp}</span>
                              </div>
                              <span className="font-mono">RTT: {ev.latency_ms}ms</span>
                            </div>

                            {ev.requested_oids.length > 0 && (
                              <div className="flex flex-wrap gap-1.5">
                                {ev.requested_oids.map((oid, oi) => (
                                  <button
                                    key={oi}
                                    type="button"
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      handleCopy(`req:${rowKey}:${oi}`, oid);
                                    }}
                                    className="inline-flex items-center gap-1 rounded border border-noc-border bg-noc-inset px-2 py-0.5 font-mono text-[11px] text-slate-200 hover:border-noc-borderStrong"
                                  >
                                    .{oid}
                                    {copiedKey === `req:${rowKey}:${oi}` ? (
                                      <Check className="w-3 h-3 text-emerald-400" />
                                    ) : (
                                      <Copy className="w-2.5 h-2.5 text-slate-500" />
                                    )}
                                  </button>
                                ))}
                              </div>
                            )}

                            {isError && (
                              <div className="rounded-lg border border-rose-500/40 bg-rose-950/30 px-3 py-2 text-rose-200">
                                {ev.error || "SNMP error"}
                              </div>
                            )}

                            {ev.results.length > 0 && (
                              <div className="rounded-lg border border-noc-border bg-noc-inset p-2.5 font-mono text-[11px] space-y-1 max-h-56 overflow-y-auto">
                                {ev.results.map((r, ri) => {
                                  const miss =
                                    r.type === "NoSuchObject" || r.type === "NoSuchInstance";
                                  return (
                                    <div key={ri} className="flex flex-wrap gap-x-2">
                                      <span className="text-slate-200">.{r.oid}</span>
                                      <span className={miss ? "text-amber-400" : "text-slate-500"}>
                                        [{r.type}]
                                      </span>
                                      <span
                                        className={`break-all ${
                                          miss ? "text-amber-300" : "text-emerald-300"
                                        }`}
                                      >
                                        {r.value}
                                      </span>
                                    </div>
                                  );
                                })}
                              </div>
                            )}
                          </div>
                        </td>
                      </tr>
                    )}
                  </React.Fragment>
                );
              })
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
};
