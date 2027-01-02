import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Activity,
  AlertTriangle,
  Check,
  CheckCircle2,
  Copy,
  Database,
  Download,
  ExternalLink,
  FileCode2,
  FileText,
  HelpCircle,
  Loader2,
  Lock,
  LogOut,
  Palette,
  Radio,
  RefreshCw,
  RotateCcw,
  Save,
  Server,
  Shield,
  ShieldAlert,
  Sliders,
  Trash2,
  Upload,
  XCircle,
} from "lucide-react";
import {
  api,
  type ConfigResetScope,
  type LabConfigBundle,
  type LogLevelName,
  type SettingsSnapshot,
} from "../api/client";
import type { ConfirmDialogOptions } from "./ConfirmDialog";
import type { ToastVariant } from "./ToastStack";
import { COLOR_SCHEMES, type ColorSchemeId } from "../utils/themes";
import { OID_REFRESH_OPTIONS, type OidRefreshIntervalMs } from "../utils/preferences";
import { copyToClipboard } from "../utils/snmpCli";

type SettingsSectionId = "runtime" | "logging" | "config" | "security" | "preferences";

const LOG_LEVELS: LogLevelName[] = ["DEBUG", "INFO", "WARNING", "ERROR"];

const PYSNMP_FLAG_DESCRIPTIONS: Record<string, string> = {
  secmod: "SNMPv3 USM auth/priv & security model",
  msgproc: "SNMP message framing & version parsing",
  dsp: "Command responder & dispatcher routing",
  io: "Raw UDP transport packets & sockets",
  mibinstrum: "MIB instrumentation & OID lookups",
  acl: "VACM view & access control decisions",
  mibbuild: "MIB compiler & symbol loading",
  mibview: "MIB view index resolution",
  proxy: "Proxy forwarder diagnostics",
  app: "High-level SNMP app callbacks",
  all: "Enable every PySNMP debug category (very verbose)",
};

function formatBytes(bytes: number): string {
  if (bytes <= 0) return "0 B";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function triggerDownload(filename: string, content: string, mimeType: string) {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

interface Props {
  simMode: string;
  deviceCount: number;
  isSinglePort161Mode: boolean;
  switchingMode: boolean;
  onSwitchPortMode: (mode: "single_161" | "multi_port", basePort?: number) => Promise<void>;
  colorScheme: ColorSchemeId;
  onSelectColorScheme: (scheme: ColorSchemeId) => void;
  clearBadgeOnView: boolean;
  onToggleClearBadgeOnView: (next: boolean) => void;
  oidRefreshMs: OidRefreshIntervalMs;
  onChangeOidRefreshMs: (ms: OidRefreshIntervalMs) => void;
  railCollapsed: boolean;
  onToggleRailCollapsed: () => void;
  quickStartDismissed: boolean;
  onResetQuickStart: () => void;
  onOpenQuickStart: () => void;
  onOpenMonitor: () => void;
  authRequired: boolean;
  authenticated: boolean;
  onSignOut: () => void;
  onDataChanged: () => Promise<void>;
  onNotify: (msg: string, variant?: ToastVariant) => void;
  onRequestConfirm: (options: ConfirmDialogOptions, action: () => Promise<void>) => void;
}

export const SettingsPage: React.FC<Props> = ({
  simMode,
  deviceCount,
  isSinglePort161Mode,
  switchingMode,
  onSwitchPortMode,
  colorScheme,
  onSelectColorScheme,
  clearBadgeOnView,
  onToggleClearBadgeOnView,
  oidRefreshMs,
  onChangeOidRefreshMs,
  railCollapsed,
  onToggleRailCollapsed,
  quickStartDismissed,
  onResetQuickStart,
  onOpenQuickStart,
  onOpenMonitor,
  authRequired,
  authenticated,
  onSignOut,
  onDataChanged,
  onNotify,
  onRequestConfirm,
}) => {
  const [section, setSection] = useState<SettingsSectionId>("runtime");
  const [snapshot, setSnapshot] = useState<SettingsSnapshot | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  // Runtime form state
  const [basePort, setBasePort] = useState<number>(1161);
  const [trapEnabled, setTrapEnabled] = useState<boolean>(true);
  const [trapPort, setTrapPort] = useState<number>(1160);
  const [telemetryInterval, setTelemetryInterval] = useState<number>(1.0);
  const [maxPollLog, setMaxPollLog] = useState<number>(500);
  const [maxTrapLog, setMaxTrapLog] = useState<number>(500);
  const [savingRuntime, setSavingRuntime] = useState(false);
  const [clearingBuffer, setClearingBuffer] = useState<"polls" | "traps" | null>(null);

  // Logging form state
  const [logLevel, setLogLevel] = useState<LogLevelName>("INFO");
  const [pysnmpFlags, setPysnmpFlags] = useState<string[]>([]);
  const [applyToAgents, setApplyToAgents] = useState<boolean>(true);
  const [savingLogging, setSavingLogging] = useState(false);
  const [agentLogResults, setAgentLogResults] = useState<
    { url: string; ok: boolean; error?: string | null }[]
  >([]);
  const [downloadingLog, setDownloadingLog] = useState<"snmp_traffic" | "simulator" | null>(null);

  // Lab Config Export/Import/Reset state
  const [exporting, setExporting] = useState(false);
  const [importBundle, setImportBundle] = useState<LabConfigBundle | null>(null);
  const [importFileName, setImportFileName] = useState<string>("");
  const [importReplace, setImportReplace] = useState<boolean>(true);
  const [importing, setImporting] = useState(false);
  const [resettingScope, setResettingScope] = useState<ConfigResetScope | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  // Security snippet copy feedback
  const [copiedHardening, setCopiedHardening] = useState(false);

  const hydrateForms = useCallback((s: SettingsSnapshot) => {
    setSnapshot(s);
    setTrapEnabled(s.runtime.trap_receiver_enabled);
    setTrapPort(s.runtime.trap_receiver_port);
    setTelemetryInterval(s.runtime.telemetry_interval_sec);
    setMaxPollLog(s.runtime.max_poll_log_size);
    setMaxTrapLog(s.runtime.max_trap_log_size);
    const lvl = s.logging.level.toUpperCase();
    setLogLevel(
      (LOG_LEVELS.includes(lvl as LogLevelName) ? lvl : "INFO") as LogLevelName
    );
    setPysnmpFlags(
      s.logging.pysnmp_debug
        ? s.logging.pysnmp_debug
            .split(",")
            .map((f) => f.trim().toLowerCase())
            .filter(Boolean)
        : []
    );
  }, []);

  const loadSettings = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const data = await api.getSettings();
      hydrateForms(data);
    } catch (e) {
      setLoadError((e as Error).message);
    } finally {
      setLoading(false);
    }
  }, [hydrateForms]);

  useEffect(() => {
    loadSettings();
  }, [loadSettings]);

  const runtimeDirty = useMemo(() => {
    if (!snapshot) return false;
    return (
      trapEnabled !== snapshot.runtime.trap_receiver_enabled ||
      Number(trapPort) !== snapshot.runtime.trap_receiver_port ||
      Math.abs(Number(telemetryInterval) - snapshot.runtime.telemetry_interval_sec) > 0.001 ||
      Number(maxPollLog) !== snapshot.runtime.max_poll_log_size ||
      Number(maxTrapLog) !== snapshot.runtime.max_trap_log_size
    );
  }, [snapshot, trapEnabled, trapPort, telemetryInterval, maxPollLog, maxTrapLog]);

  const loggingDirty = useMemo(() => {
    if (!snapshot) return false;
    const currentFlags = snapshot.logging.pysnmp_debug
      ? snapshot.logging.pysnmp_debug
          .split(",")
          .map((f) => f.trim().toLowerCase())
          .filter(Boolean)
          .sort()
          .join(",")
      : "";
    const nextFlags = [...pysnmpFlags].sort().join(",");
    return logLevel !== snapshot.logging.level.toUpperCase() || currentFlags !== nextFlags;
  }, [snapshot, logLevel, pysnmpFlags]);

  const handleSaveRuntime = async () => {
    if (!snapshot) return;
    setSavingRuntime(true);
    try {
      const payload = {
        ...(snapshot.runtime.mode !== "agent"
          ? {
              trap_receiver_enabled: trapEnabled,
              trap_receiver_port: Number(trapPort),
            }
          : {}),
        telemetry_interval_sec: Number(telemetryInterval),
        max_poll_log_size: Number(maxPollLog),
        max_trap_log_size: Number(maxTrapLog),
      };
      const res = await api.updateRuntimeSettings(payload);
      hydrateForms(res.settings);
      onNotify("Runtime settings applied and saved to config/settings.local.yaml", "success");
    } catch (e) {
      onNotify(`Runtime update failed: ${(e as Error).message}`, "error");
    } finally {
      setSavingRuntime(false);
    }
  };

  const handleClearBuffer = async (target: "polls" | "traps") => {
    setClearingBuffer(target);
    try {
      if (target === "polls") {
        await api.clearPollLogs();
        onNotify("Cleared in-memory SNMP poll log buffer", "info");
      } else {
        await api.clearTrapLogs();
        onNotify("Cleared in-memory SNMP trap log buffer", "info");
      }
      await Promise.all([loadSettings(), onDataChanged()]);
    } catch (e) {
      onNotify(`Clear failed: ${(e as Error).message}`, "error");
    } finally {
      setClearingBuffer(null);
    }
  };

  const togglePysnmpFlag = (flag: string) => {
    setPysnmpFlags((prev) => {
      if (flag === "all") {
        return prev.includes("all") ? [] : ["all"];
      }
      const withoutAll = prev.filter((f) => f !== "all");
      return withoutAll.includes(flag)
        ? withoutAll.filter((f) => f !== flag)
        : [...withoutAll, flag];
    });
  };

  const handleSaveLogging = async () => {
    setSavingLogging(true);
    setAgentLogResults([]);
    try {
      const res = await api.updateLoggingSettings({
        level: logLevel,
        pysnmp_debug: pysnmpFlags.join(","),
        apply_to_agents: applyToAgents,
      });
      hydrateForms(res.settings);
      setAgentLogResults(res.updated.agent_results || []);
      const debugSummary = res.updated.pysnmp_debug
        ? ` · PySNMP debug: ${res.updated.pysnmp_debug}`
        : "";
      onNotify(`Logging updated to ${res.updated.level}${debugSummary}`, "success");
    } catch (e) {
      onNotify(`Logging update failed: ${(e as Error).message}`, "error");
    } finally {
      setSavingLogging(false);
    }
  };

  const handleDownloadLog = async (file: "snmp_traffic" | "simulator") => {
    setDownloadingLog(file);
    try {
      const text = await api.downloadLogFile(file, 5000);
      triggerDownload(`${file}.log`, text, "text/plain;charset=utf-8");
      onNotify(`Downloaded ${file}.log`, "success");
    } catch (e) {
      onNotify(`Download failed: ${(e as Error).message}`, "error");
    } finally {
      setDownloadingLog(null);
    }
  };

  const handleExportLab = async () => {
    setExporting(true);
    try {
      const bundle = await api.exportLabConfig();
      const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, "-");
      triggerDownload(
        `mv-snmp-lab-config-${stamp}.json`,
        JSON.stringify(bundle, null, 2),
        "application/json;charset=utf-8"
      );
      onNotify("Exported lab configuration snapshot", "success");
    } catch (e) {
      onNotify(`Export failed: ${(e as Error).message}`, "error");
    } finally {
      setExporting(false);
    }
  };

  const handlePickImportFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const text = await file.text();
      const parsed = JSON.parse(text) as LabConfigBundle;
      if (!parsed || typeof parsed !== "object") {
        throw new Error("File does not contain a JSON configuration object.");
      }
      setImportBundle(parsed);
      setImportFileName(file.name);
    } catch (err) {
      setImportBundle(null);
      setImportFileName("");
      onNotify(`Invalid config file: ${(err as Error).message}`, "error");
    } finally {
      e.target.value = "";
    }
  };

  const handleApplyImport = () => {
    if (!importBundle) return;
    const isHub = (snapshot?.runtime.mode || simMode) === "hub";
    const devCount = !isHub && Array.isArray(importBundle.devices) ? importBundle.devices.length : 0;
    const trapCount = Array.isArray(importBundle.trap_destinations)
      ? importBundle.trap_destinations.length
      : 0;
    onRequestConfirm(
      {
        title: importReplace ? "Replace lab configuration from snapshot?" : "Merge snapshot into current lab?",
        description: `Will import ${
          !isHub && importBundle.devices ? `${devCount} device(s), ` : ""
        }${trapCount} trap target(s)${importBundle.settings ? ", and runtime/log settings" : ""}.`,
        confirmLabel: importReplace ? "Replace & Apply" : "Merge & Apply",
        variant: importReplace ? "warning" : "default",
      },
      async () => {
        setImporting(true);
        try {
          const res = await api.importLabConfig({
            devices: isHub ? undefined : importBundle.devices ?? undefined,
            trap_destinations: importBundle.trap_destinations ?? undefined,
            device_state: isHub ? undefined : importBundle.device_state ?? undefined,
            settings: importBundle.settings ?? undefined,
            replace_existing: importReplace,
          });
          hydrateForms(res.settings);
          setImportBundle(null);
          setImportFileName("");
          await onDataChanged();
          onNotify(
            `Imported ${res.summary.imported_devices} device(s) and ${res.summary.imported_traps} trap target(s)`,
            "success"
          );
        } finally {
          setImporting(false);
        }
      }
    );
  };

  const handleResetScope = (scope: ConfigResetScope, label: string, description: string) => {
    onRequestConfirm(
      {
        title: `${label}?`,
        description,
        confirmLabel: label,
        variant: scope === "all" ? "danger" : "warning",
      },
      async () => {
        setResettingScope(scope);
        try {
          const res = await api.resetConfig(scope);
          hydrateForms(res.settings);
          await onDataChanged();
          const count = res.result.removed_files.length;
          onNotify(
            count > 0
              ? `Reset complete — removed ${res.result.removed_files.join(", ")}`
              : "Already using seed defaults (no local overrides to remove)",
            "success"
          );
        } finally {
          setResettingScope(null);
        }
      }
    );
  };

  const effectiveMode = snapshot?.runtime.mode || simMode;
  const isHubMode = effectiveMode === "hub";

  const navItems: {
    id: SettingsSectionId;
    label: string;
    subtitle: string;
    icon: React.FC<{ className?: string }>;
    badge?: string;
    badgeTone?: "amber" | "sky" | "rose";
  }[] = [
    {
      id: "runtime",
      label: "Runtime & Network",
      subtitle: "Ports, trap receiver, buffers",
      icon: Server,
    },
    {
      id: "logging",
      label: "Logging & Diagnostics",
      subtitle: "Log level, PySNMP trace, files",
      icon: FileText,
      badge: snapshot?.logging.pysnmp_debug ? "TRACE" : undefined,
      badgeTone: "amber",
    },
    {
      id: "config",
      label: "Lab Config & State",
      subtitle: "Export, import, factory reset",
      icon: Database,
    },
    {
      id: "security",
      label: "Security & Control Plane",
      subtitle: "Auth posture, CORS, bind host",
      icon: Shield,
      badge: snapshot?.security.exposed_without_auth ? "WARN" : undefined,
      badgeTone: "rose",
    },
    {
      id: "preferences",
      label: "Interface & Preferences",
      subtitle: "Themes, refresh rate, layout",
      icon: Palette,
    },
  ];

  const envHardeningSnippet = `# Recommended .env hardening before exposing beyond localhost\nSIM_BIND_HOST=127.0.0.1\nSIM_ADMIN_TOKEN=replace-with-a-strong-random-token\nSIM_CORS_ORIGINS=http://localhost:8080,http://127.0.0.1:8080`;

  return (
    <div className="noc-container space-y-4">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold tracking-tight text-white">Settings</h1>
          <p className="text-xs text-slate-400 mt-0.5">
            Configure live simulator runtime, SNMP protocol diagnostics, lab snapshots, and operator
            preferences.
          </p>
        </div>
        <button
          type="button"
          onClick={() => loadSettings()}
          disabled={loading}
          className="inline-flex items-center gap-1.5 rounded-lg border border-noc-border bg-noc-inset px-3 py-1.5 text-xs font-medium text-slate-300 hover:border-noc-borderStrong hover:text-white transition disabled:opacity-60"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${loading ? "animate-spin" : ""}`} />
          Refresh
        </button>
      </div>

      {loadError && (
        <div className="rounded-xl border border-rose-500/40 bg-rose-950/20 px-4 py-3 text-xs text-rose-300 flex items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <AlertTriangle className="w-4 h-4 shrink-0" />
            <span>Failed to load settings: {loadError}</span>
          </div>
          <button
            type="button"
            onClick={() => loadSettings()}
            className="rounded-lg border border-rose-500/40 px-2.5 py-1 text-[11px] font-medium hover:bg-rose-500/15"
          >
            Retry
          </button>
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-[240px_minmax(0,1fr)] gap-4 items-start">
        {/* Left Section Nav */}
        <aside className="noc-card p-2 space-y-1 lg:sticky lg:top-20">
          {navItems.map((item) => {
            const Icon = item.icon;
            const active = section === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setSection(item.id)}
                className={`w-full flex items-center justify-between gap-2 rounded-lg px-2.5 py-2 text-left transition ${
                  active
                    ? "bg-sky-500/15 text-sky-300 border border-sky-500/30"
                    : "border border-transparent text-slate-300 hover:bg-noc-elevated/70 hover:text-white"
                }`}
              >
                <div className="flex items-center gap-2.5 min-w-0">
                  <Icon
                    className={`w-4 h-4 shrink-0 ${active ? "text-sky-400" : "text-slate-400"}`}
                  />
                  <div className="min-w-0">
                    <div className="text-xs font-medium truncate">{item.label}</div>
                    <div className="text-[10px] text-slate-500 truncate">{item.subtitle}</div>
                  </div>
                </div>
                {item.badge && (
                  <span
                    className={`rounded-full border px-1.5 py-px font-mono text-[9px] font-semibold ${
                      item.badgeTone === "rose"
                        ? "border-rose-500/40 bg-rose-500/20 text-rose-300"
                        : "border-amber-500/40 bg-amber-500/20 text-amber-300"
                    }`}
                  >
                    {item.badge}
                  </span>
                )}
              </button>
            );
          })}
        </aside>

        {/* Right Section Content */}
        <div className="space-y-4 min-w-0">
          {loading && !snapshot ? (
            <div className="space-y-4 animate-pulse">
              <div className="h-24 rounded-xl bg-noc-surface border border-noc-border" />
              <div className="h-56 rounded-xl bg-noc-surface border border-noc-border" />
            </div>
          ) : (
            <>
              {/* ============================================================
                  1. RUNTIME & NETWORK
              ============================================================ */}
              {section === "runtime" && snapshot && (
                <div className="space-y-4">
                  {/* Runtime KPI summary */}
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                    <div className="noc-card p-3">
                      <div className="text-[10px] uppercase tracking-wider text-slate-500">
                        Runtime Mode
                      </div>
                      <div className="mt-1 flex items-center gap-2">
                        <span className="font-mono text-sm font-semibold text-white uppercase">
                          {snapshot.runtime.mode}
                        </span>
                        <span className="rounded bg-sky-500/15 border border-sky-500/30 px-1.5 py-px font-mono text-[10px] text-sky-300">
                          v{snapshot.version}
                        </span>
                      </div>
                    </div>
                    <div className="noc-card p-3">
                      <div className="text-[10px] uppercase tracking-wider text-slate-500">
                        HTTP Endpoint
                      </div>
                      <div className="mt-1 font-mono text-sm font-semibold text-slate-200 truncate">
                        {snapshot.runtime.bind_host}:{snapshot.runtime.http_port}
                      </div>
                    </div>
                    <div className="noc-card p-3">
                      <div className="text-[10px] uppercase tracking-wider text-slate-500">
                        SNMP Agents
                      </div>
                      <div className="mt-1 font-mono text-sm font-semibold text-emerald-300 tabular-nums">
                        {snapshot.runtime.running_count} / {snapshot.runtime.device_count} online
                      </div>
                    </div>
                    <div className="noc-card p-3">
                      <div className="text-[10px] uppercase tracking-wider text-slate-500">
                        Trap Receiver
                      </div>
                      <div className="mt-1 flex items-center gap-1.5 font-mono text-sm font-semibold">
                        <span
                          className={`h-2 w-2 rounded-full ${
                            snapshot.runtime.trap_receiver_running
                              ? "bg-emerald-400"
                              : "bg-slate-500"
                          }`}
                        />
                        <span
                          className={
                            snapshot.runtime.trap_receiver_running
                              ? "text-emerald-300"
                              : "text-slate-400"
                          }
                        >
                          {snapshot.runtime.trap_receiver_running
                            ? `UDP :${snapshot.runtime.trap_receiver_port}`
                            : "Stopped"}
                        </span>
                      </div>
                    </div>
                  </div>

                  {/* SNMP Port Mode (standalone) or Hub Federation Health */}
                  {!isHubMode ? (
                    <div className="noc-card p-4 space-y-3">
                      <div className="flex items-start justify-between gap-3">
                        <div>
                          <h2 className="text-sm font-semibold text-white">SNMP Port Allocation Mode</h2>
                          <p className="text-xs text-slate-400 mt-0.5">
                            Switch between standard UDP 161 (1 active agent per host IP) and
                            concurrent multi-port allocation for all {deviceCount} simulated devices.
                          </p>
                        </div>
                        <span className="rounded-full border border-noc-border bg-noc-inset px-2.5 py-0.5 font-mono text-[11px] text-sky-300">
                          {isSinglePort161Mode ? "UDP :161 Single-Active" : "Multi-Port 1161+"}
                        </span>
                      </div>

                      <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                        <div
                          className={`rounded-xl border p-3.5 space-y-2.5 transition ${
                            isSinglePort161Mode
                              ? "border-sky-500/50 bg-sky-500/10"
                              : "border-noc-border bg-noc-inset"
                          }`}
                        >
                          <div className="flex items-center justify-between">
                            <span className="text-xs font-semibold text-white">
                              Standard Port :161 (Single-Active)
                            </span>
                            {isSinglePort161Mode && (
                              <span className="text-[10px] font-semibold text-sky-300">Active</span>
                            )}
                          </div>
                          <p className="text-[11px] text-slate-400 leading-relaxed">
                            Ideal when your NMS cannot customize the SNMP port. Only 1 device binds
                            UDP 161 at a time; activating another swaps automatically.
                          </p>
                          <button
                            type="button"
                            disabled={switchingMode || isSinglePort161Mode || deviceCount === 0}
                            onClick={() => onSwitchPortMode("single_161")}
                            className="rounded-lg bg-sky-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-sky-500 disabled:opacity-50 transition"
                          >
                            {isSinglePort161Mode ? "Currently Active" : "Switch to UDP :161"}
                          </button>
                        </div>

                        <div
                          className={`rounded-xl border p-3.5 space-y-2.5 transition ${
                            !isSinglePort161Mode
                              ? "border-sky-500/50 bg-sky-500/10"
                              : "border-noc-border bg-noc-inset"
                          }`}
                        >
                          <div className="flex items-center justify-between">
                            <span className="text-xs font-semibold text-white">
                              Multi-Port (All Devices Concurrent)
                            </span>
                            {!isSinglePort161Mode && (
                              <span className="text-[10px] font-semibold text-sky-300">Active</span>
                            )}
                          </div>
                          <p className="text-[11px] text-slate-400 leading-relaxed">
                            Assigns sequential UDP ports starting from Base Port so every simulated
                            device runs simultaneously on one IP.
                          </p>
                          <div className="flex items-center gap-2">
                            <label className="text-[11px] text-slate-400" htmlFor="settings-base-port">
                              Base port
                            </label>
                            <input
                              id="settings-base-port"
                              type="number"
                              min={1024}
                              max={65000}
                              value={basePort}
                              onChange={(e) => setBasePort(Number(e.target.value))}
                              className="w-24 rounded-lg border border-noc-border bg-noc-surface px-2.5 py-1 font-mono text-xs text-white"
                            />
                            <button
                              type="button"
                              disabled={switchingMode || deviceCount === 0}
                              onClick={() => onSwitchPortMode("multi_port", basePort)}
                              className="rounded-lg bg-sky-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-sky-500 disabled:opacity-50 transition"
                            >
                              {isSinglePort161Mode ? "Switch to Multi-Port" : "Re-assign Ports"}
                            </button>
                          </div>
                        </div>
                      </div>
                    </div>
                  ) : (
                    <div className="noc-card p-4 space-y-3">
                      <div>
                        <h2 className="text-sm font-semibold text-white">
                          Docker Hub Federated Agents
                        </h2>
                        <p className="text-xs text-slate-400 mt-0.5">
                          In <code className="font-mono text-slate-300">hub</code> mode, each device
                          runs in its own container on a dedicated IP and UDP 161.
                        </p>
                      </div>
                      {snapshot.runtime.agents.length === 0 ? (
                        <div className="rounded-lg border border-noc-border bg-noc-inset p-3 text-xs text-slate-400">
                          No remote agents configured via <code className="font-mono">SIM_HUB_AGENTS</code>.
                        </div>
                      ) : (
                        <div className="divide-y divide-noc-border rounded-xl border border-noc-border bg-noc-inset">
                          {snapshot.runtime.agents.map((ag) => (
                            <div
                              key={ag.url}
                              className="flex flex-wrap items-center justify-between gap-2 px-3 py-2.5 text-xs"
                            >
                              <div className="flex items-center gap-2 min-w-0">
                                {ag.reachable ? (
                                  <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
                                ) : (
                                  <XCircle className="w-4 h-4 text-rose-400 shrink-0" />
                                )}
                                <span className="font-mono text-slate-200 truncate">{ag.url}</span>
                              </div>
                              <div className="flex items-center gap-2 text-[11px]">
                                {ag.device_ids.length > 0 && (
                                  <span className="font-mono text-slate-400">
                                    {ag.device_ids.join(", ")}
                                  </span>
                                )}
                                {ag.error && (
                                  <span className="text-rose-300 truncate max-w-xs">{ag.error}</span>
                                )}
                              </div>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  )}

                  {/* Built-In Trap Receiver + Telemetry & Ring Buffers */}
                  <div className="noc-card p-4 space-y-5">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <h2 className="text-sm font-semibold text-white">
                          Trap Receiver, Telemetry & In-Memory Buffers
                        </h2>
                        <p className="text-xs text-slate-400 mt-0.5">
                          Changes apply live without restarting and persist to{" "}
                          <code className="font-mono text-slate-300">config/settings.local.yaml</code>.
                        </p>
                      </div>
                      <button
                        type="button"
                        disabled={savingRuntime || !runtimeDirty}
                        onClick={handleSaveRuntime}
                        className="inline-flex items-center gap-1.5 rounded-lg bg-sky-600 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-sky-500 disabled:opacity-50 transition"
                      >
                        {savingRuntime ? (
                          <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        ) : (
                          <Save className="w-3.5 h-3.5" />
                        )}
                        Apply Runtime Settings
                      </button>
                    </div>

                    {/* Built-in Trap Receiver */}
                    {effectiveMode !== "agent" && (
                      <div className="rounded-xl border border-noc-border bg-noc-inset p-3.5 space-y-3">
                        <div className="flex flex-wrap items-center justify-between gap-3">
                          <div className="flex items-center gap-2.5">
                            <Radio className="w-4 h-4 text-amber-400 shrink-0" />
                            <div>
                              <div className="text-xs font-semibold text-white">
                                Built-in SNMP Trap & Inform Receiver
                              </div>
                              <div className="text-[11px] text-slate-400">
                                Captures local SNMPv2c/v3 traps and confirms INFORM PDUs in Trap
                                Studio.
                              </div>
                            </div>
                          </div>
                          <label className="inline-flex items-center gap-2 text-xs text-slate-200 cursor-pointer">
                            <input
                              type="checkbox"
                              checked={trapEnabled}
                              onChange={(e) => setTrapEnabled(e.target.checked)}
                              className="h-4 w-4 rounded border-noc-borderStrong bg-noc-surface text-sky-500"
                            />
                            <span>{trapEnabled ? "Enabled" : "Disabled"}</span>
                          </label>
                        </div>

                        <div className="flex flex-wrap items-center gap-3 pt-1">
                          <label
                            htmlFor="settings-trap-port"
                            className="text-xs text-slate-400"
                          >
                            UDP Listen Port
                          </label>
                          <input
                            id="settings-trap-port"
                            type="number"
                            min={1}
                            max={65535}
                            value={trapPort}
                            disabled={!trapEnabled}
                            onChange={(e) => setTrapPort(Number(e.target.value))}
                            className="w-28 rounded-lg border border-noc-border bg-noc-surface px-2.5 py-1.5 font-mono text-xs text-white disabled:opacity-50"
                          />
                          <span className="text-[11px] text-slate-500">
                            Default: 1160 (standalone) or 162 (Docker hub)
                          </span>
                        </div>
                      </div>
                    )}

                    {/* Telemetry Interval & Buffers */}
                    <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                      <div className="rounded-xl border border-noc-border bg-noc-inset p-3.5 space-y-2">
                        <label
                          htmlFor="settings-telemetry-interval"
                          className="block text-xs font-semibold text-white"
                        >
                          Telemetry Tick Interval (sec)
                        </label>
                        <input
                          id="settings-telemetry-interval"
                          type="number"
                          step={0.25}
                          min={0.25}
                          max={60}
                          value={telemetryInterval}
                          onChange={(e) => setTelemetryInterval(Number(e.target.value))}
                          className="w-full rounded-lg border border-noc-border bg-noc-surface px-2.5 py-1.5 font-mono text-xs text-white"
                        />
                        <p className="text-[11px] text-slate-500">
                          Controls dynamic counter/gauge generator ticks (0.25s – 60s).
                        </p>
                      </div>

                      <div className="rounded-xl border border-noc-border bg-noc-inset p-3.5 space-y-2">
                        <div className="flex items-center justify-between gap-2">
                          <label
                            htmlFor="settings-max-poll-log"
                            className="text-xs font-semibold text-white"
                          >
                            Poll Log Buffer
                          </label>
                          <span className="font-mono text-[10px] text-slate-400 tabular-nums">
                            {snapshot.runtime.poll_log_count} / {snapshot.runtime.max_poll_log_size}
                          </span>
                        </div>
                        <input
                          id="settings-max-poll-log"
                          type="number"
                          min={50}
                          max={10000}
                          step={50}
                          value={maxPollLog}
                          onChange={(e) => setMaxPollLog(Number(e.target.value))}
                          className="w-full rounded-lg border border-noc-border bg-noc-surface px-2.5 py-1.5 font-mono text-xs text-white"
                        />
                        <button
                          type="button"
                          disabled={clearingBuffer === "polls"}
                          onClick={() => handleClearBuffer("polls")}
                          className="inline-flex items-center gap-1 text-[11px] text-slate-400 hover:text-rose-300 transition"
                        >
                          <Trash2 className="w-3 h-3" />
                          Clear poll buffer now
                        </button>
                      </div>

                      <div className="rounded-xl border border-noc-border bg-noc-inset p-3.5 space-y-2">
                        <div className="flex items-center justify-between gap-2">
                          <label
                            htmlFor="settings-max-trap-log"
                            className="text-xs font-semibold text-white"
                          >
                            Trap Log Buffer
                          </label>
                          <span className="font-mono text-[10px] text-slate-400 tabular-nums">
                            {snapshot.runtime.trap_log_count} / {snapshot.runtime.max_trap_log_size}
                          </span>
                        </div>
                        <input
                          id="settings-max-trap-log"
                          type="number"
                          min={50}
                          max={10000}
                          step={50}
                          value={maxTrapLog}
                          onChange={(e) => setMaxTrapLog(Number(e.target.value))}
                          className="w-full rounded-lg border border-noc-border bg-noc-surface px-2.5 py-1.5 font-mono text-xs text-white"
                        />
                        <button
                          type="button"
                          disabled={clearingBuffer === "traps"}
                          onClick={() => handleClearBuffer("traps")}
                          className="inline-flex items-center gap-1 text-[11px] text-slate-400 hover:text-rose-300 transition"
                        >
                          <Trash2 className="w-3 h-3" />
                          Clear trap buffer now
                        </button>
                      </div>
                    </div>
                  </div>
                </div>
              )}

              {/* ============================================================
                  2. LOGGING & DIAGNOSTICS
              ============================================================ */}
              {section === "logging" && snapshot && (
                <div className="space-y-4">
                  <div className="noc-card p-4 space-y-4">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <h2 className="text-sm font-semibold text-white">
                          Live Log Verbosity & PySNMP Protocol Tracing
                        </h2>
                        <p className="text-xs text-slate-400 mt-0.5">
                          Adjust log verbosity or enable deep PySNMP USM/BER traces on the fly while
                          troubleshooting a live NMS connection.
                        </p>
                      </div>
                      <button
                        type="button"
                        disabled={savingLogging || !loggingDirty}
                        onClick={handleSaveLogging}
                        className="inline-flex items-center gap-1.5 rounded-lg bg-sky-600 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-sky-500 disabled:opacity-50 transition"
                      >
                        {savingLogging ? (
                          <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        ) : (
                          <Save className="w-3.5 h-3.5" />
                        )}
                        Apply Logging Settings
                      </button>
                    </div>

                    {/* Log Level Selector */}
                    <div className="space-y-2">
                      <div className="text-xs font-medium text-slate-300">Application Log Level</div>
                      <div className="inline-flex flex-wrap rounded-lg border border-noc-border bg-noc-inset p-1 gap-1">
                        {LOG_LEVELS.map((lvl) => (
                          <button
                            key={lvl}
                            type="button"
                            onClick={() => setLogLevel(lvl)}
                            className={`rounded-md px-3 py-1.5 font-mono text-xs font-semibold transition ${
                              logLevel === lvl
                                ? "bg-sky-600 text-white"
                                : "text-slate-400 hover:bg-noc-elevated hover:text-slate-200"
                            }`}
                          >
                            {lvl}
                          </button>
                        ))}
                      </div>
                    </div>

                    {/* PySNMP Protocol Debug Flags */}
                    <div className="space-y-2.5">
                      <div className="flex items-center justify-between gap-2">
                        <div>
                          <div className="text-xs font-medium text-slate-300">
                            PySNMP Protocol Debug Flags
                          </div>
                          <div className="text-[11px] text-slate-500">
                            Tip: Enable <code className="font-mono text-slate-300">secmod</code> +{" "}
                            <code className="font-mono text-slate-300">msgproc</code> with{" "}
                            <code className="font-mono text-slate-300">DEBUG</code> level to diagnose
                            SNMPv3 USM auth/priv failures.
                          </div>
                        </div>
                        {pysnmpFlags.length > 0 && (
                          <button
                            type="button"
                            onClick={() => setPysnmpFlags([])}
                            className="text-[11px] text-slate-400 hover:text-rose-300 transition"
                          >
                            Disable All
                          </button>
                        )}
                      </div>

                      <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-2">
                        {snapshot.logging.available_pysnmp_flags.map((flag) => {
                          const selected = pysnmpFlags.includes(flag);
                          return (
                            <button
                              key={flag}
                              type="button"
                              onClick={() => togglePysnmpFlag(flag)}
                              title={PYSNMP_FLAG_DESCRIPTIONS[flag] || flag}
                              className={`flex flex-col items-start rounded-lg border px-2.5 py-2 text-left transition ${
                                selected
                                  ? flag === "all"
                                    ? "border-amber-500/50 bg-amber-500/15 text-amber-200"
                                    : "border-sky-500/50 bg-sky-500/15 text-sky-200"
                                  : "border-noc-border bg-noc-inset text-slate-300 hover:border-noc-borderStrong"
                              }`}
                            >
                              <div className="flex w-full items-center justify-between gap-1">
                                <span className="font-mono text-xs font-semibold">{flag}</span>
                                {selected && <Check className="w-3 h-3 shrink-0" />}
                              </div>
                              <span className="mt-0.5 text-[10px] text-slate-400 line-clamp-2">
                                {PYSNMP_FLAG_DESCRIPTIONS[flag] || "PySNMP trace category"}
                              </span>
                            </button>
                          );
                        })}
                      </div>
                    </div>

                    {isHubMode && (
                      <label className="flex items-center gap-2 rounded-lg border border-noc-border bg-noc-inset px-3 py-2 text-xs text-slate-300 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={applyToAgents}
                          onChange={(e) => setApplyToAgents(e.target.checked)}
                          className="h-4 w-4 rounded border-noc-borderStrong bg-noc-surface text-sky-500"
                        />
                        <span>Fan out logging & PySNMP debug changes to all federated Docker agents</span>
                      </label>
                    )}

                    {agentLogResults.length > 0 && (
                      <div className="rounded-lg border border-noc-border bg-noc-inset p-3 space-y-1.5 text-xs">
                        <div className="font-medium text-slate-300">Agent Sync Results</div>
                        {agentLogResults.map((r) => (
                          <div
                            key={r.url}
                            className="flex items-center justify-between gap-2 text-[11px]"
                          >
                            <span className="font-mono text-slate-300">{r.url}</span>
                            {r.ok ? (
                              <span className="text-emerald-400">Updated</span>
                            ) : (
                              <span className="text-rose-300">{r.error || "Failed"}</span>
                            )}
                          </div>
                        ))}
                      </div>
                    )}
                  </div>

                  {/* Rotating Log Files Card */}
                  <div className="noc-card p-4 space-y-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <h2 className="text-sm font-semibold text-white">Rotating Log Files</h2>
                        <p className="text-xs text-slate-400 mt-0.5">
                          Directory:{" "}
                          <code className="font-mono text-slate-300">
                            {snapshot.logging.log_dir}
                          </code>{" "}
                          · Rotation: {formatBytes(snapshot.logging.log_max_bytes)} ×{" "}
                          {snapshot.logging.log_backup_count} backups
                        </p>
                      </div>
                      <button
                        type="button"
                        onClick={onOpenMonitor}
                        className="inline-flex items-center gap-1.5 rounded-lg border border-noc-border bg-noc-inset px-2.5 py-1.5 text-xs text-slate-300 hover:border-sky-500/40 hover:text-sky-300 transition"
                      >
                        <Activity className="w-3.5 h-3.5" />
                        Open Live Traffic Viewer
                        <ExternalLink className="w-3 h-3" />
                      </button>
                    </div>

                    {!snapshot.logging.log_to_file ? (
                      <div className="rounded-lg border border-noc-border bg-noc-inset p-3 text-xs text-slate-400">
                        File logging is currently disabled (<code className="font-mono">SIM_LOG_TO_FILE=false</code>).
                      </div>
                    ) : (
                      <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                        <div className="rounded-xl border border-noc-border bg-noc-inset p-3.5 flex items-center justify-between gap-3">
                          <div className="min-w-0">
                            <div className="text-xs font-semibold text-white">
                              snmp_traffic.log
                            </div>
                            <div className="text-[11px] text-slate-400 truncate">
                              {snapshot.logging.snmp_traffic_log || "Focused NMS polls, traps & auth errors"}
                            </div>
                          </div>
                          <button
                            type="button"
                            disabled={downloadingLog === "snmp_traffic"}
                            onClick={() => handleDownloadLog("snmp_traffic")}
                            className="inline-flex items-center gap-1.5 rounded-lg border border-noc-borderStrong bg-noc-surface px-2.5 py-1.5 text-xs font-medium text-slate-200 hover:border-sky-500/50 hover:text-sky-300 shrink-0 transition"
                          >
                            {downloadingLog === "snmp_traffic" ? (
                              <Loader2 className="w-3.5 h-3.5 animate-spin" />
                            ) : (
                              <Download className="w-3.5 h-3.5" />
                            )}
                            Download
                          </button>
                        </div>

                        <div className="rounded-xl border border-noc-border bg-noc-inset p-3.5 flex items-center justify-between gap-3">
                          <div className="min-w-0">
                            <div className="text-xs font-semibold text-white">simulator.log</div>
                            <div className="text-[11px] text-slate-400 truncate">
                              {snapshot.logging.simulator_log || "Full application, API & PySNMP debug log"}
                            </div>
                          </div>
                          <button
                            type="button"
                            disabled={downloadingLog === "simulator"}
                            onClick={() => handleDownloadLog("simulator")}
                            className="inline-flex items-center gap-1.5 rounded-lg border border-noc-borderStrong bg-noc-surface px-2.5 py-1.5 text-xs font-medium text-slate-200 hover:border-sky-500/50 hover:text-sky-300 shrink-0 transition"
                          >
                            {downloadingLog === "simulator" ? (
                              <Loader2 className="w-3.5 h-3.5 animate-spin" />
                            ) : (
                              <Download className="w-3.5 h-3.5" />
                            )}
                            Download
                          </button>
                        </div>
                      </div>
                    )}
                  </div>
                </div>
              )}

              {/* ============================================================
                  3. LAB CONFIG & STATE
              ============================================================ */}
              {section === "config" && snapshot && (
                <div className="space-y-4">
                  {/* Local Overrides Table */}
                  <div className="noc-card p-4 space-y-3">
                    <div>
                      <h2 className="text-sm font-semibold text-white">
                        Configuration & Local Override Files
                      </h2>
                      <p className="text-xs text-slate-400 mt-0.5">
                        UI and API edits are written to gitignored{" "}
                        <code className="font-mono text-slate-300">*.local.yaml</code> files under{" "}
                        <code className="font-mono text-slate-300">
                          {snapshot.persistence.config_dir}
                        </code>{" "}
                        without modifying tracked seed configs.
                      </p>
                    </div>

                    <div className="overflow-x-auto rounded-xl border border-noc-border bg-noc-inset">
                      <table className="w-full text-left text-xs">
                        <thead className="border-b border-noc-border text-[10px] uppercase tracking-wider text-slate-500">
                          <tr>
                            <th className="px-3 py-2">File</th>
                            <th className="px-3 py-2">Purpose</th>
                            <th className="px-3 py-2">Status</th>
                            <th className="px-3 py-2 text-right">Size</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-noc-border/60">
                          {snapshot.persistence.files.map((f) => (
                            <tr key={f.name} className="hover:bg-noc-elevated/40">
                              <td className="px-3 py-2 font-mono text-slate-200">{f.name}</td>
                              <td className="px-3 py-2 text-slate-400">{f.label}</td>
                              <td className="px-3 py-2">
                                {f.exists ? (
                                  <span
                                    className={`inline-flex items-center rounded-full border px-2 py-0.5 text-[10px] font-medium ${
                                      f.is_override
                                        ? "border-amber-500/40 bg-amber-500/15 text-amber-300"
                                        : "border-slate-600/50 bg-slate-800/70 text-slate-300"
                                    }`}
                                  >
                                    {f.is_override ? "Active Override" : "Seed Default"}
                                  </span>
                                ) : (
                                  <span className="text-[11px] text-slate-500">
                                    Using seed default
                                  </span>
                                )}
                              </td>
                              <td className="px-3 py-2 text-right font-mono text-slate-400 tabular-nums">
                                {f.exists ? formatBytes(f.size_bytes) : "—"}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>

                    <div className="flex flex-wrap items-center gap-4 text-[11px] text-slate-500">
                      <span>
                        <FileCode2 className="w-3.5 h-3.5 inline mr-1" />
                        Profiles dir:{" "}
                        <code className="font-mono text-slate-400">
                          {snapshot.persistence.profiles_dir}
                        </code>
                      </span>
                    </div>
                  </div>

                  {/* Export / Import Lab Snapshot */}
                  <div className="noc-card p-4 space-y-4">
                    <div>
                      <h2 className="text-sm font-semibold text-white">
                        Export & Import Lab Snapshot
                      </h2>
                      <p className="text-xs text-slate-400 mt-0.5">
                        Save or restore a complete lab bundle (devices, SNMPv2c/v3 credentials,
                        custom OIDs, threshold rules, trap targets, and runtime settings).
                      </p>
                    </div>

                    <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                      <div className="rounded-xl border border-noc-border bg-noc-inset p-3.5 flex flex-col justify-between gap-3">
                        <div className="space-y-1">
                          <div className="text-xs font-semibold text-white">
                            Export Current Lab Config
                          </div>
                          <p className="text-[11px] text-slate-400">
                            Downloads a portable JSON file for versioned backups or sharing test
                            labs across workstations.
                          </p>
                        </div>
                        <button
                          type="button"
                          disabled={exporting}
                          onClick={handleExportLab}
                          className="inline-flex w-fit items-center gap-1.5 rounded-lg bg-sky-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-sky-500 disabled:opacity-50 transition"
                        >
                          {exporting ? (
                            <Loader2 className="w-3.5 h-3.5 animate-spin" />
                          ) : (
                            <Download className="w-3.5 h-3.5" />
                          )}
                          Export JSON Snapshot
                        </button>
                      </div>

                      <div className="rounded-xl border border-noc-border bg-noc-inset p-3.5 space-y-3">
                        <div className="space-y-1">
                          <div className="text-xs font-semibold text-white">
                            Import Lab Snapshot
                          </div>
                          <p className="text-[11px] text-slate-400">
                            {isHubMode
                              ? "In Docker Hub mode, trap destinations and hub settings can be imported."
                              : "Select an exported JSON file to preview and restore into this simulator."}
                          </p>
                        </div>

                        <input
                          ref={fileInputRef}
                          type="file"
                          accept=".json,application/json"
                          onChange={handlePickImportFile}
                          className="hidden"
                        />
                        <button
                          type="button"
                          onClick={() => fileInputRef.current?.click()}
                          className="inline-flex items-center gap-1.5 rounded-lg border border-noc-borderStrong bg-noc-surface px-3 py-1.5 text-xs font-medium text-slate-200 hover:border-sky-500/50 hover:text-sky-300 transition"
                        >
                          <Upload className="w-3.5 h-3.5" />
                          Choose JSON File...
                        </button>

                        {importBundle && (
                          <div className="rounded-lg border border-sky-500/30 bg-sky-500/10 p-2.5 space-y-2 text-[11px]">
                            <div className="font-semibold text-sky-200 truncate">
                              Ready: {importFileName}
                            </div>
                            <div className="text-slate-300 space-y-0.5">
                              {!isHubMode && Array.isArray(importBundle.devices) && (
                                <div>Devices: {importBundle.devices.length}</div>
                              )}
                              {Array.isArray(importBundle.trap_destinations) && (
                                <div>Trap destinations: {importBundle.trap_destinations.length}</div>
                              )}
                              {importBundle.device_state && !isHubMode && (
                                <div>
                                  Custom OID/threshold state:{" "}
                                  {Object.keys(importBundle.device_state).length} device(s)
                                </div>
                              )}
                              {importBundle.settings && <div>Includes runtime & log settings</div>}
                            </div>
                            <label className="flex items-center gap-2 text-slate-300 cursor-pointer pt-1">
                              <input
                                type="checkbox"
                                checked={importReplace}
                                onChange={(e) => setImportReplace(e.target.checked)}
                                className="h-3.5 w-3.5 rounded"
                              />
                              <span>Replace existing entries (unchecked = merge)</span>
                            </label>
                            <div className="flex items-center gap-2 pt-1">
                              <button
                                type="button"
                                disabled={importing}
                                onClick={handleApplyImport}
                                className="inline-flex items-center gap-1 rounded-lg bg-sky-600 px-2.5 py-1 text-xs font-semibold text-white hover:bg-sky-500 disabled:opacity-50"
                              >
                                {importing && <Loader2 className="w-3 h-3 animate-spin" />}
                                Apply Snapshot
                              </button>
                              <button
                                type="button"
                                onClick={() => {
                                  setImportBundle(null);
                                  setImportFileName("");
                                }}
                                className="text-slate-400 hover:text-slate-200 px-2 py-1"
                              >
                                Cancel
                              </button>
                            </div>
                          </div>
                        )}
                      </div>
                    </div>
                  </div>

                  {/* Factory Reset */}
                  <div className="noc-card border-rose-500/25 p-4 space-y-3">
                    <div>
                      <h2 className="text-sm font-semibold text-white">Reset Local Overrides</h2>
                      <p className="text-xs text-slate-400 mt-0.5">
                        Remove gitignored override files and immediately reload the tracked seed
                        configuration.
                      </p>
                    </div>

                    <div className="flex flex-wrap gap-2">
                      {!isHubMode && (
                        <button
                          type="button"
                          disabled={resettingScope !== null || !snapshot.persistence.has_local_devices}
                          onClick={() =>
                            handleResetScope(
                              "devices",
                              "Reset Devices Config",
                              "Deletes config/devices.local.yaml and reloads devices from the seed config/devices.yaml."
                            )
                          }
                          className="inline-flex items-center gap-1.5 rounded-lg border border-noc-borderStrong bg-noc-inset px-3 py-1.5 text-xs font-medium text-slate-200 hover:border-amber-500/50 hover:text-amber-200 disabled:opacity-40 transition"
                        >
                          <RotateCcw className="w-3.5 h-3.5" />
                          Reset Devices
                        </button>
                      )}

                      <button
                        type="button"
                        disabled={resettingScope !== null || !snapshot.persistence.has_local_traps}
                        onClick={() =>
                          handleResetScope(
                            "traps",
                            "Reset Trap Targets",
                            "Deletes config/trap_destinations.local.yaml and reloads seed trap targets."
                          )
                        }
                        className="inline-flex items-center gap-1.5 rounded-lg border border-noc-borderStrong bg-noc-inset px-3 py-1.5 text-xs font-medium text-slate-200 hover:border-amber-500/50 hover:text-amber-200 disabled:opacity-40 transition"
                      >
                        <RotateCcw className="w-3.5 h-3.5" />
                        Reset Trap Targets
                      </button>

                      {!isHubMode && (
                        <button
                          type="button"
                          disabled={resettingScope !== null || !snapshot.persistence.has_device_state}
                          onClick={() =>
                            handleResetScope(
                              "device_state",
                              "Reset Custom OIDs & Thresholds",
                              "Deletes config/device_state.yaml so all devices revert to their base YAML profile OIDs and threshold rules."
                            )
                          }
                          className="inline-flex items-center gap-1.5 rounded-lg border border-noc-borderStrong bg-noc-inset px-3 py-1.5 text-xs font-medium text-slate-200 hover:border-amber-500/50 hover:text-amber-200 disabled:opacity-40 transition"
                        >
                          <RotateCcw className="w-3.5 h-3.5" />
                          Reset Device State
                        </button>
                      )}

                      <button
                        type="button"
                        disabled={resettingScope !== null || !snapshot.persistence.has_local_settings}
                        onClick={() =>
                          handleResetScope(
                            "settings",
                            "Reset Runtime & Log Settings",
                            "Deletes config/settings.local.yaml and restores environment defaults for trap receiver, telemetry interval, log level, and buffers."
                          )
                        }
                        className="inline-flex items-center gap-1.5 rounded-lg border border-noc-borderStrong bg-noc-inset px-3 py-1.5 text-xs font-medium text-slate-200 hover:border-amber-500/50 hover:text-amber-200 disabled:opacity-40 transition"
                      >
                        <RotateCcw className="w-3.5 h-3.5" />
                        Reset Runtime Settings
                      </button>

                      <button
                        type="button"
                        disabled={resettingScope !== null}
                        onClick={() =>
                          handleResetScope(
                            "all",
                            "Full Factory Reset",
                            "Removes all local override files (devices, trap targets, custom OIDs/thresholds, and runtime settings) and reloads tracked seed defaults."
                          )
                        }
                        className="inline-flex items-center gap-1.5 rounded-lg border border-rose-500/40 bg-rose-500/15 px-3 py-1.5 text-xs font-semibold text-rose-200 hover:bg-rose-500/25 disabled:opacity-40 transition"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                        Full Factory Reset
                      </button>
                    </div>
                  </div>
                </div>
              )}

              {/* ============================================================
                  4. SECURITY & CONTROL PLANE
              ============================================================ */}
              {section === "security" && snapshot && (
                <div className="space-y-4">
                  {snapshot.security.exposed_without_auth && (
                    <div className="rounded-xl border border-amber-500/45 bg-amber-950/20 p-4 space-y-3">
                      <div className="flex items-start gap-2.5">
                        <ShieldAlert className="w-5 h-5 text-amber-400 shrink-0 mt-0.5" />
                        <div className="space-y-1">
                          <div className="text-xs font-semibold text-amber-200">
                            Control plane is listening on {snapshot.security.bind_host} without an
                            Admin Token
                          </div>
                          <p className="text-xs text-amber-100/80 leading-relaxed">
                            Anyone who can reach HTTP port {snapshot.runtime.http_port} can edit
                            devices, read SNMPv3 credentials, or inject traps. Set{" "}
                            <code className="font-mono text-amber-200">SIM_ADMIN_TOKEN</code> in{" "}
                            <code className="font-mono text-amber-200">.env</code> or bind to{" "}
                            <code className="font-mono text-amber-200">127.0.0.1</code> before
                            exposing beyond localhost.
                          </p>
                        </div>
                      </div>

                      <div className="relative rounded-lg border border-amber-500/30 bg-noc-bg/80 p-3 font-mono text-[11px] text-slate-200">
                        <pre className="overflow-x-auto whitespace-pre-wrap">{envHardeningSnippet}</pre>
                        <button
                          type="button"
                          onClick={async () => {
                            await copyToClipboard(envHardeningSnippet);
                            setCopiedHardening(true);
                            setTimeout(() => setCopiedHardening(false), 1800);
                          }}
                          className="absolute right-2 top-2 inline-flex items-center gap-1 rounded-md border border-noc-border bg-noc-surface px-2 py-1 text-[10px] text-slate-300 hover:text-white"
                        >
                          {copiedHardening ? (
                            <>
                              <Check className="w-3 h-3 text-emerald-400" /> Copied
                            </>
                          ) : (
                            <>
                              <Copy className="w-3 h-3" /> Copy
                            </>
                          )}
                        </button>
                      </div>
                    </div>
                  )}

                  <div className="noc-card p-4 space-y-4">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <h2 className="text-sm font-semibold text-white">
                          Control-Plane Security Posture
                        </h2>
                        <p className="text-xs text-slate-400 mt-0.5">
                          Security boundaries are environment-managed (read-only here) so a browser
                          session cannot weaken authentication or CORS.
                        </p>
                      </div>
                      {authRequired && authenticated && (
                        <button
                          type="button"
                          onClick={onSignOut}
                          className="inline-flex items-center gap-1.5 rounded-lg border border-rose-500/40 bg-rose-500/15 px-3 py-1.5 text-xs font-semibold text-rose-200 hover:bg-rose-500/25 transition"
                        >
                          <LogOut className="w-3.5 h-3.5" />
                          Lock Dashboard
                        </button>
                      )}
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                      <div className="rounded-xl border border-noc-border bg-noc-inset p-3.5 space-y-1">
                        <div className="text-[10px] uppercase tracking-wider text-slate-500">
                          Admin Token (SIM_ADMIN_TOKEN)
                        </div>
                        <div className="flex items-center gap-1.5 text-xs font-semibold">
                          <Lock
                            className={`w-3.5 h-3.5 ${
                              snapshot.security.auth_enabled ? "text-emerald-400" : "text-amber-400"
                            }`}
                          />
                          <span
                            className={
                              snapshot.security.auth_enabled ? "text-emerald-300" : "text-amber-300"
                            }
                          >
                            {snapshot.security.auth_enabled ? "Protected" : "Disabled (Open Lab)"}
                          </span>
                        </div>
                      </div>

                      <div className="rounded-xl border border-noc-border bg-noc-inset p-3.5 space-y-1">
                        <div className="text-[10px] uppercase tracking-wider text-slate-500">
                          Hub ↔ Agent Token
                        </div>
                        <div className="text-xs font-semibold text-slate-200">
                          {snapshot.security.agent_token_configured
                            ? "Configured"
                            : "Unset (Internal Network)"}
                        </div>
                      </div>

                      <div className="rounded-xl border border-noc-border bg-noc-inset p-3.5 space-y-1">
                        <div className="text-[10px] uppercase tracking-wider text-slate-500">
                          HTTP Bind Host
                        </div>
                        <div className="font-mono text-xs font-semibold text-slate-200">
                          {snapshot.security.bind_host}:{snapshot.runtime.http_port}
                        </div>
                      </div>
                    </div>

                    <div className="space-y-2">
                      <div className="text-xs font-medium text-slate-300">
                        Allowed CORS Origins (<code className="font-mono">SIM_CORS_ORIGINS</code>)
                      </div>
                      <div className="flex flex-wrap gap-1.5">
                        {snapshot.security.cors_origins.map((origin) => (
                          <span
                            key={origin}
                            className="rounded-lg border border-noc-border bg-noc-inset px-2.5 py-1 font-mono text-[11px] text-slate-300"
                          >
                            {origin}
                          </span>
                        ))}
                      </div>
                    </div>
                  </div>
                </div>
              )}

              {/* ============================================================
                  5. INTERFACE & PREFERENCES
              ============================================================ */}
              {section === "preferences" && (
                <div className="space-y-4">
                  {/* Color Scheme Picker */}
                  <div className="noc-card p-4 space-y-3">
                    <div>
                      <h2 className="text-sm font-semibold text-white">Color Scheme</h2>
                      <p className="text-xs text-slate-400 mt-0.5">
                        Stored locally in your browser. Syncs immediately with the TopNav theme menu
                        and Command Palette (<kbd className="font-mono">Ctrl+K</kbd>).
                      </p>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5">
                      {COLOR_SCHEMES.map((scheme) => {
                        const selected = scheme.id === colorScheme;
                        return (
                          <button
                            key={scheme.id}
                            type="button"
                            onClick={() => onSelectColorScheme(scheme.id)}
                            className={`flex items-center justify-between gap-3 rounded-xl border p-3 text-left transition ${
                              selected
                                ? "border-sky-500/50 bg-sky-500/15"
                                : "border-noc-border bg-noc-inset hover:border-noc-borderStrong"
                            }`}
                          >
                            <div className="flex items-center gap-2.5 min-w-0">
                              <span
                                aria-hidden="true"
                                className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-noc-borderStrong p-1"
                                style={{ backgroundColor: scheme.swatches[0] }}
                              >
                                <span
                                  className="flex h-full w-full items-center justify-center rounded"
                                  style={{ backgroundColor: scheme.swatches[1] }}
                                >
                                  <span
                                    className="h-2.5 w-2.5 rounded-full"
                                    style={{ backgroundColor: scheme.swatches[2] }}
                                  />
                                </span>
                              </span>
                              <div className="min-w-0">
                                <div className="text-xs font-semibold text-white truncate">
                                  {scheme.name}
                                </div>
                                <div className="text-[11px] text-slate-400 truncate">
                                  {scheme.description}
                                </div>
                              </div>
                            </div>
                            {selected && <Check className="w-4 h-4 text-sky-400 shrink-0" />}
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  {/* Operator UI Preferences */}
                  <div className="noc-card p-4 space-y-4">
                    <div className="flex items-center gap-2">
                      <Sliders className="w-4 h-4 text-sky-400" />
                      <h2 className="text-sm font-semibold text-white">Operator Workflow</h2>
                    </div>

                    <div className="divide-y divide-noc-border">
                      {/* OID Auto-Refresh */}
                      <div className="flex flex-wrap items-center justify-between gap-3 py-3 first:pt-0">
                        <div>
                          <div className="text-xs font-semibold text-white">
                            Device OID Auto-Refresh Cadence
                          </div>
                          <div className="text-[11px] text-slate-400">
                            How often the open Device Workspace polls live OID values while viewing
                            Controls or OID Browser.
                          </div>
                        </div>
                        <select
                          aria-label="OID auto-refresh interval"
                          value={oidRefreshMs}
                          onChange={(e) =>
                            onChangeOidRefreshMs(Number(e.target.value) as OidRefreshIntervalMs)
                          }
                          className="rounded-lg border border-noc-border bg-noc-inset px-3 py-1.5 text-xs text-white"
                        >
                          {OID_REFRESH_OPTIONS.map((opt) => (
                            <option key={opt.value} value={opt.value}>
                              {opt.label}
                            </option>
                          ))}
                        </select>
                      </div>

                      {/* Clear Poll Error Badge */}
                      <div className="flex flex-wrap items-center justify-between gap-3 py-3">
                        <div>
                          <div className="text-xs font-semibold text-white">
                            Auto-Acknowledge Traffic Error Badge
                          </div>
                          <div className="text-[11px] text-slate-400">
                            Automatically clear the unread error badge on Traffic when you open the
                            Live Traffic Monitor.
                          </div>
                        </div>
                        <label className="inline-flex items-center gap-2 text-xs text-slate-200 cursor-pointer">
                          <input
                            type="checkbox"
                            checked={clearBadgeOnView}
                            onChange={(e) => onToggleClearBadgeOnView(e.target.checked)}
                            className="h-4 w-4 rounded border-noc-borderStrong bg-noc-surface text-sky-500"
                          />
                          <span>{clearBadgeOnView ? "Enabled" : "Manual"}</span>
                        </label>
                      </div>

                      {/* Sidebar Rail Default */}
                      <div className="flex flex-wrap items-center justify-between gap-3 py-3">
                        <div>
                          <div className="text-xs font-semibold text-white">
                            Compact Device Sidebar Rail
                          </div>
                          <div className="text-[11px] text-slate-400">
                            Keep the left device switcher collapsed to icons by default for wider
                            workspace tables.
                          </div>
                        </div>
                        <label className="inline-flex items-center gap-2 text-xs text-slate-200 cursor-pointer">
                          <input
                            type="checkbox"
                            checked={railCollapsed}
                            onChange={() => onToggleRailCollapsed()}
                            className="h-4 w-4 rounded border-noc-borderStrong bg-noc-surface text-sky-500"
                          />
                          <span>{railCollapsed ? "Collapsed" : "Expanded"}</span>
                        </label>
                      </div>

                      {/* Quick Start Guide */}
                      <div className="flex flex-wrap items-center justify-between gap-3 pt-3">
                        <div>
                          <div className="text-xs font-semibold text-white">Quick Start Guide</div>
                          <div className="text-[11px] text-slate-400">
                            {quickStartDismissed
                              ? "Onboarding banner is currently dismissed on Fleet Overview."
                              : "Onboarding banner is visible on Fleet Overview."}
                          </div>
                        </div>
                        <div className="flex items-center gap-2">
                          {quickStartDismissed && (
                            <button
                              type="button"
                              onClick={onResetQuickStart}
                              className="rounded-lg border border-noc-border bg-noc-inset px-2.5 py-1.5 text-xs text-slate-300 hover:border-noc-borderStrong hover:text-white transition"
                            >
                              Restore Banner
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={onOpenQuickStart}
                            className="inline-flex items-center gap-1.5 rounded-lg border border-noc-borderStrong bg-noc-inset px-2.5 py-1.5 text-xs font-medium text-sky-300 hover:border-sky-500/50 transition"
                          >
                            <HelpCircle className="w-3.5 h-3.5" />
                            Open Guide
                          </button>
                        </div>
                      </div>
                    </div>
                  </div>
                </div>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
};
