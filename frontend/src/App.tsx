import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Activity,
  AlertTriangle,
  ArrowLeft,
  Check,
  CheckCircle2,
  Copy,
  Cpu,
  FileCode2,
  Flame,
  KeyRound,
  LayoutGrid,
  LayoutList,
  ListTree,
  Menu,
  PanelLeftClose,
  PanelLeftOpen,
  Play,
  Plus,
  Radio,
  RefreshCw,
  RotateCcw,
  Search,
  Server,
  Sliders,
  Square,
  Terminal,
  Trash2,
  X,
} from "lucide-react";
import {
  api,
  connectWs,
  type DeviceDetail,
  type DeviceSummary,
  type OidEntry,
  type PollEvent,
  type ProfileSummary,
  type ScenarioDefinition,
  type TrapLogEntry,
  type WsConnectionHandle,
  type WsStatus,
} from "./api/client";
import { DeviceCard, DeviceCardSkeleton } from "./components/DeviceCard";
import { DeviceTable } from "./components/DeviceTable";
import { QuickControls } from "./components/QuickControls";
import { ScenarioPanel } from "./components/ScenarioPanel";
import { OidBrowser } from "./components/OidBrowser";
import { CredentialsPanel } from "./components/CredentialsPanel";
import { TrapStudio } from "./components/TrapStudio";
import { PollMonitor } from "./components/PollMonitor";
import { ProfileEditor } from "./components/ProfileEditor";
import {
  inferToastVariant,
  ToastStack,
  type ToastItem,
  type ToastVariant,
} from "./components/ToastStack";
import { ConfirmDialog, type ConfirmDialogOptions } from "./components/ConfirmDialog";
import { analyzeMetric, buildSnmpWalkCommand, copyToClipboard } from "./utils/snmpCli";

type Page = "dashboard" | "device" | "traps" | "monitor" | "profiles";
type DeviceTab = "controls" | "scenarios" | "oids" | "credentials";
type StatusFilter = "all" | "online" | "stopped" | "faulted";
type ViewMode = "grid" | "table";

const VALID_TABS: DeviceTab[] = ["controls", "scenarios", "oids", "credentials"];

interface RouteState {
  page: Page;
  deviceId: string | null;
  deviceTab: DeviceTab;
}

function parseHashRoute(hash: string): RouteState {
  const cleaned = hash.replace(/^#\/?/, "").trim();
  if (!cleaned || cleaned === "dashboard") {
    return { page: "dashboard", deviceId: null, deviceTab: "controls" };
  }
  const parts = cleaned.split("/").filter(Boolean);
  if (parts[0] === "devices" && parts[1]) {
    const tabCandidate = parts[2] as DeviceTab | undefined;
    const deviceTab =
      tabCandidate && VALID_TABS.includes(tabCandidate) ? tabCandidate : "controls";
    return {
      page: "device",
      deviceId: decodeURIComponent(parts[1]),
      deviceTab,
    };
  }
  if (parts[0] === "traps" || parts[0] === "monitor" || parts[0] === "profiles") {
    return { page: parts[0], deviceId: null, deviceTab: "controls" };
  }
  return { page: "dashboard", deviceId: null, deviceTab: "controls" };
}

function buildHashRoute(route: RouteState): string {
  if (route.page === "device" && route.deviceId) {
    return `#/devices/${encodeURIComponent(route.deviceId)}/${route.deviceTab}`;
  }
  if (route.page === "dashboard") return "#/dashboard";
  return `#/${route.page}`;
}

export default function App() {
  const initialRoute = useMemo(() => parseHashRoute(window.location.hash), []);
  const [page, setPage] = useState<Page>(initialRoute.page);
  const [selectedDeviceId, setSelectedDeviceId] = useState<string | null>(initialRoute.deviceId);
  const [deviceTab, setDeviceTab] = useState<DeviceTab>(initialRoute.deviceTab);

  // Shell layout state
  const [sidebarCollapsed, setSidebarCollapsed] = useState<boolean>(() => {
    try {
      return localStorage.getItem("netsim.sidebarCollapsed") === "true";
    } catch {
      return false;
    }
  });
  const [mobileNavOpen, setMobileNavOpen] = useState(false);

  // Fleet & backend data
  const [devices, setDevices] = useState<DeviceSummary[]>([]);
  const [loadingDevices, setLoadingDevices] = useState(true);
  const [profiles, setProfiles] = useState<ProfileSummary[]>([]);
  const [wsStatus, setWsStatus] = useState<WsStatus>("connecting");
  const wsHandleRef = useRef<WsConnectionHandle | null>(null);

  // Toast stack
  const [toasts, setToasts] = useState<ToastItem[]>([]);

  // Confirmation dialog state
  const [confirmState, setConfirmState] = useState<{
    options: ConfirmDialogOptions;
    action: () => Promise<void>;
  } | null>(null);
  const [confirmBusy, setConfirmBusy] = useState(false);

  // Dashboard filters & view mode
  const [searchQuery, setSearchQuery] = useState("");
  const [statusFilter, setStatusFilter] = useState<StatusFilter>("all");
  const [vendorFilter, setVendorFilter] = useState("All");
  const [roleFilter, setRoleFilter] = useState("All");
  const [viewMode, setViewMode] = useState<ViewMode>(() => {
    try {
      return localStorage.getItem("netsim.viewMode") === "table" ? "table" : "grid";
    } catch {
      return "grid";
    }
  });
  const [bulkBusy, setBulkBusy] = useState<string | null>(null);

  // Selected device detail state
  const [deviceDetail, setDeviceDetail] = useState<DeviceDetail | null>(null);
  const [loadingDeviceDetail, setLoadingDeviceDetail] = useState(false);
  const [deviceOids, setDeviceOids] = useState<OidEntry[]>([]);
  const [deviceScenarios, setDeviceScenarios] = useState<ScenarioDefinition[]>([]);

  // Live logs
  const [pollLogs, setPollLogs] = useState<PollEvent[]>([]);
  const [trapLogs, setTrapLogs] = useState<TrapLogEntry[]>([]);

  // Add Device modal
  const [showAddModal, setShowAddModal] = useState(false);
  const [creatingDevice, setCreatingDevice] = useState(false);
  const [newDev, setNewDev] = useState({
    id: "",
    name: "",
    profile: "cisco_router",
    port: 1167,
  });

  const dismissToast = useCallback((id: string) => {
    setToasts((prev) => prev.filter((t) => t.id !== id));
  }, []);

  const notify = useCallback((message: string, variant?: ToastVariant) => {
    const id = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    const resolvedVariant = variant ?? inferToastVariant(message);
    setToasts((prev) => [...prev.slice(-3), { id, message, variant: resolvedVariant }]);
    setTimeout(() => {
      setToasts((prev) => prev.filter((t) => t.id !== id));
    }, resolvedVariant === "error" ? 5000 : 3500);
  }, []);

  const requestConfirm = useCallback(
    (options: ConfirmDialogOptions, action: () => Promise<void>) => {
      setConfirmState({ options, action });
    },
    []
  );

  const handleConfirmExecute = async () => {
    if (!confirmState) return;
    setConfirmBusy(true);
    try {
      await confirmState.action();
      setConfirmState(null);
    } catch (e) {
      notify(`Error: ${(e as Error).message}`, "error");
      setConfirmState(null);
    } finally {
      setConfirmBusy(false);
    }
  };

  // Persist shell preferences
  const toggleSidebarCollapsed = () => {
    setSidebarCollapsed((prev) => {
      const next = !prev;
      try {
        localStorage.setItem("netsim.sidebarCollapsed", String(next));
      } catch {
        // ignore storage errors
      }
      return next;
    });
  };

  const changeViewMode = (mode: ViewMode) => {
    setViewMode(mode);
    try {
      localStorage.setItem("netsim.viewMode", mode);
    } catch {
      // ignore storage errors
    }
  };

  // URL hash navigation helper
  const navigate = useCallback((next: Partial<RouteState> & { page: Page }) => {
    const target: RouteState = {
      page: next.page,
      deviceId: next.page === "device" ? next.deviceId ?? null : null,
      deviceTab: next.deviceTab ?? "controls",
    };
    const nextHash = buildHashRoute(target);
    if (window.location.hash !== nextHash) {
      window.location.hash = nextHash;
    }
    setPage(target.page);
    setSelectedDeviceId(target.deviceId);
    setDeviceTab(target.deviceTab);
    setMobileNavOpen(false);
  }, []);

  useEffect(() => {
    const onHashChange = () => {
      const parsed = parseHashRoute(window.location.hash);
      setPage(parsed.page);
      setSelectedDeviceId(parsed.deviceId);
      setDeviceTab(parsed.deviceTab);
    };
    window.addEventListener("hashchange", onHashChange);
    return () => window.removeEventListener("hashchange", onHashChange);
  }, []);

  // Close Add Device modal on Escape
  useEffect(() => {
    if (!showAddModal) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !creatingDevice) {
        setShowAddModal(false);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [showAddModal, creatingDevice]);

  const refreshDevices = useCallback(async () => {
    try {
      const list = await api.listDevices();
      setDevices(list);
    } finally {
      setLoadingDevices(false);
    }
  }, []);

  const refreshDeviceDetail = useCallback(async (id: string) => {
    setLoadingDeviceDetail(true);
    try {
      const [det, oids, scens] = await Promise.all([
        api.getDevice(id),
        api.listOids(id),
        api.listScenarios(id),
      ]);
      setDeviceDetail(det);
      setDeviceOids(oids);
      setDeviceScenarios(scens);
    } catch (e) {
      notify(`Failed to load device '${id}': ${(e as Error).message}`, "error");
      navigate({ page: "dashboard" });
    } finally {
      setLoadingDeviceDetail(false);
    }
  }, [notify, navigate]);

  const refreshLogs = useCallback(async () => {
    const [polls, traps] = await Promise.all([api.pollLogs(), api.trapLogs()]);
    setPollLogs(polls);
    setTrapLogs(traps);
  }, []);

  useEffect(() => {
    refreshDevices();
    refreshLogs();
    api.listProfiles().then(setProfiles).catch(() => {});

    const handle = connectWs(
      (msg) => {
        if (msg.type === "telemetry" && Array.isArray(msg.data)) {
          setDevices(msg.data as DeviceSummary[]);
          setLoadingDevices(false);
        } else if (msg.type === "device_updated" && msg.data) {
          const updated = msg.data as DeviceSummary;
          setDevices((prev) =>
            prev.some((d) => d.id === updated.id)
              ? prev.map((d) => (d.id === updated.id ? updated : d))
              : [...prev, updated]
          );
        } else if (msg.type === "poll" && msg.data) {
          setPollLogs((prev) => [msg.data as PollEvent, ...prev].slice(0, 200));
        } else if (msg.type === "trap" && msg.data) {
          setTrapLogs((prev) => [msg.data as TrapLogEntry, ...prev].slice(0, 200));
        }
      },
      (status) => setWsStatus(status)
    );
    wsHandleRef.current = handle;
    return () => {
      handle.close();
      wsHandleRef.current = null;
    };
  }, [refreshDevices, refreshLogs]);

  useEffect(() => {
    if (page === "device" && selectedDeviceId) {
      if (deviceDetail && deviceDetail.id !== selectedDeviceId) {
        setDeviceDetail(null);
      }
      refreshDeviceDetail(selectedDeviceId);
    }
  }, [page, selectedDeviceId, refreshDeviceDetail]);

  const openDevice = (id: string) => {
    navigate({ page: "device", deviceId: id, deviceTab: "controls" });
  };

  const selectDeviceTab = (tab: DeviceTab) => {
    if (!selectedDeviceId) return;
    navigate({ page: "device", deviceId: selectedDeviceId, deviceTab: tab });
  };

  const handleToggleRun = async (dev: DeviceSummary) => {
    try {
      if (dev.running) {
        await api.stopDevice(dev.id);
        notify(`Stopped ${dev.name}`, "warning");
      } else {
        await api.startDevice(dev.id);
        notify(`Started ${dev.name} on UDP :${dev.port}`, "success");
      }
      refreshDevices();
    } catch (e) {
      notify(`Error: ${(e as Error).message}`, "error");
    }
  };

  const handleBulkStartAll = async () => {
    const stopped = devices.filter((d) => !d.running);
    if (stopped.length === 0) return;
    setBulkBusy("start");
    try {
      const results = await Promise.allSettled(stopped.map((d) => api.startDevice(d.id)));
      const ok = results.filter((r) => r.status === "fulfilled").length;
      const failed = results.length - ok;
      if (failed === 0) {
        notify(`Started ${ok} SNMP agent${ok === 1 ? "" : "s"}`, "success");
      } else {
        notify(`Started ${ok}, failed ${failed} agent(s)`, "warning");
      }
      await refreshDevices();
    } finally {
      setBulkBusy(null);
    }
  };

  const handleBulkStopAll = () => {
    const running = devices.filter((d) => d.running);
    if (running.length === 0) return;
    requestConfirm(
      {
        title: `Stop all ${running.length} running SNMP agent${running.length === 1 ? "" : "s"}?`,
        description:
          "All simulated UDP listeners will stop responding to NMS polls until started again.",
        confirmLabel: "Stop All Agents",
        variant: "warning",
      },
      async () => {
        setBulkBusy("stop");
        try {
          await Promise.allSettled(running.map((d) => api.stopDevice(d.id)));
          notify(`Stopped ${running.length} SNMP agent${running.length === 1 ? "" : "s"}`, "warning");
          await refreshDevices();
        } finally {
          setBulkBusy(null);
        }
      }
    );
  };

  const handleRecoverAllFaults = () => {
    const faulted = devices.filter((d) => d.active_scenarios.length > 0);
    if (faulted.length === 0) return;
    const totalFaults = faulted.reduce((sum, d) => sum + d.active_scenarios.length, 0);
    requestConfirm(
      {
        title: `Recover all ${totalFaults} active fault${totalFaults === 1 ? "" : "s"}?`,
        description: `This will clear active fault scenarios across ${faulted.length} device${
          faulted.length === 1 ? "" : "s"
        } and emit recovery traps to enabled destinations.`,
        confirmLabel: "Recover All Faults",
        variant: "default",
      },
      async () => {
        setBulkBusy("recover");
        try {
          const ops: Promise<unknown>[] = [];
          for (const d of faulted) {
            for (const scId of d.active_scenarios) {
              ops.push(api.recoverScenario(d.id, scId, true));
            }
          }
          await Promise.allSettled(ops);
          notify(`Recovered ${totalFaults} fault scenario${totalFaults === 1 ? "" : "s"}`, "success");
          await refreshDevices();
        } finally {
          setBulkBusy(null);
        }
      }
    );
  };

  const handleCreateDevice = async (e: React.FormEvent) => {
    e.preventDefault();
    setCreatingDevice(true);
    try {
      const created = await api.createDevice({
        id: newDev.id.trim(),
        name: newDev.name.trim() || newDev.id.trim(),
        profile: newDev.profile,
        port: Number(newDev.port),
        auto_start: true,
      });
      setShowAddModal(false);
      notify(`Created & started ${created.name} on UDP :${created.port}`, "success");
      refreshDevices();
    } catch (err) {
      notify(`Create failed: ${(err as Error).message}`, "error");
    } finally {
      setCreatingDevice(false);
    }
  };

  // Dynamic vendors & roles derived from loaded fleet
  const vendorOptions = useMemo(() => {
    const set = new Set<string>(devices.map((d) => d.vendor));
    return ["All", ...Array.from(set).sort()];
  }, [devices]);

  const roleOptions = useMemo(() => {
    const set = new Set<string>(devices.map((d) => d.device_type));
    return ["All", ...Array.from(set).sort()];
  }, [devices]);

  // Reset vendor/role filter if an option disappears
  useEffect(() => {
    if (vendorFilter !== "All" && !vendorOptions.includes(vendorFilter)) {
      setVendorFilter("All");
    }
    if (roleFilter !== "All" && !roleOptions.includes(roleFilter)) {
      setRoleFilter("All");
    }
  }, [vendorOptions, roleOptions, vendorFilter, roleFilter]);

  const filteredDevices = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return devices.filter((d) => {
      if (statusFilter === "online" && !d.running) return false;
      if (statusFilter === "stopped" && d.running) return false;
      if (statusFilter === "faulted" && d.active_scenarios.length === 0) return false;
      if (vendorFilter !== "All" && d.vendor !== vendorFilter) return false;
      if (roleFilter !== "All" && d.device_type !== roleFilter) return false;
      if (q) {
        const hay = `${d.name} ${d.id} ${d.vendor} ${d.device_type} ${d.platform} ${d.display_ip}:${d.port}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [devices, searchQuery, statusFilter, vendorFilter, roleFilter]);

  const hasActiveFilters =
    searchQuery.trim() !== "" ||
    statusFilter !== "all" ||
    vendorFilter !== "All" ||
    roleFilter !== "All";

  const clearFilters = () => {
    setSearchQuery("");
    setStatusFilter("all");
    setVendorFilter("All");
    setRoleFilter("All");
  };

  // Fleet aggregates
  const runningCount = devices.filter((d) => d.running).length;
  const stoppedCount = devices.length - runningCount;
  const faultedDevicesCount = devices.filter((d) => d.active_scenarios.length > 0).length;
  const faultCount = devices.reduce((acc, d) => acc + d.active_scenarios.length, 0);
  const totalPolls = devices.reduce((acc, d) => acc + d.poll_count, 0);
  const totalTraps = devices.reduce((acc, d) => acc + d.trap_count, 0);
  const pollErrorCount = pollLogs.filter((p) => p.status === "error").length;

  const onlinePct = devices.length > 0 ? Math.round((runningCount / devices.length) * 100) : 0;

  // Keep open Device Studio synced with live WebSocket telemetry updates
  const liveDeviceDetail = useMemo<DeviceDetail | null>(() => {
    if (!deviceDetail) return null;
    const liveSummary = devices.find((d) => d.id === deviceDetail.id);
    if (!liveSummary) return deviceDetail;
    return {
      ...deviceDetail,
      running: liveSummary.running,
      metrics: liveSummary.metrics,
      poll_count: liveSummary.poll_count,
      trap_count: liveSummary.trap_count,
      active_scenarios: liveSummary.active_scenarios,
      oid_count: liveSummary.oid_count,
    };
  }, [deviceDetail, devices]);

  const [copiedDeviceKey, setCopiedDeviceKey] = useState<string | null>(null);
  const copyDeviceText = async (key: string, text: string, label: string) => {
    const ok = await copyToClipboard(text);
    if (ok) {
      setCopiedDeviceKey(key);
      notify(label, "success");
      setTimeout(() => setCopiedDeviceKey((cur) => (cur === key ? null : cur)), 1500);
    }
  };

  const wsBadge = {
    connected: { dot: "bg-emerald-400 animate-pulse", text: "Connected", cls: "text-emerald-300" },
    connecting: { dot: "bg-sky-400 animate-pulse", text: "Connecting", cls: "text-sky-300" },
    reconnecting: { dot: "bg-amber-400 animate-pulse", text: "Reconnecting", cls: "text-amber-300" },
    offline: { dot: "bg-rose-500", text: "Offline", cls: "text-rose-300" },
  }[wsStatus];

  const navItems: {
    id: Page;
    label: string;
    icon: React.FC<{ className?: string }>;
    badge?: number;
    badgeTone?: "amber" | "rose" | "sky";
  }[] = [
    {
      id: "dashboard",
      label: "Device Fleet",
      icon: LayoutGrid,
      badge: faultCount > 0 ? faultCount : undefined,
      badgeTone: "amber",
    },
    { id: "traps", label: "Trap Studio", icon: Radio },
    {
      id: "monitor",
      label: "Live Poll Monitor",
      icon: Activity,
      badge: pollErrorCount > 0 ? pollErrorCount : undefined,
      badgeTone: "rose",
    },
    { id: "profiles", label: "YAML Profiles", icon: FileCode2 },
  ];

  const openAddDeviceModal = () => {
    const maxPort = devices.reduce((m, d) => Math.max(m, d.port), 1160);
    setNewDev({
      id: "",
      name: "",
      profile: profiles[0]?.id || "cisco_router",
      port: maxPort + 1,
    });
    setShowAddModal(true);
  };

  const renderSidebarContent = (compact: boolean) => (
    <>
      <div
        className={`border-b border-noc-border flex items-center ${
          compact ? "justify-center p-3" : "justify-between p-4"
        }`}
      >
        <div className="flex items-center gap-2.5 min-w-0">
          <div className="h-9 w-9 shrink-0 rounded-lg bg-sky-500/15 border border-sky-500/35 flex items-center justify-center">
            <Cpu className="w-5 h-5 text-sky-400" />
          </div>
          {!compact && (
            <div className="min-w-0">
              <h1 className="font-bold text-sm tracking-tight text-white truncate">NetSim SNMP</h1>
              <p className="text-[11px] text-slate-400 truncate">Multi-Vendor Simulator</p>
            </div>
          )}
        </div>
        {!compact && (
          <button
            type="button"
            onClick={toggleSidebarCollapsed}
            title="Collapse sidebar"
            aria-label="Collapse sidebar"
            className="hidden lg:flex rounded-lg p-1.5 text-slate-400 hover:bg-noc-elevated hover:text-slate-200 transition"
          >
            <PanelLeftClose className="w-4 h-4" />
          </button>
        )}
      </div>

      {compact && (
        <div className="hidden lg:flex justify-center pt-2">
          <button
            type="button"
            onClick={toggleSidebarCollapsed}
            title="Expand sidebar"
            aria-label="Expand sidebar"
            className="rounded-lg p-1.5 text-slate-400 hover:bg-noc-elevated hover:text-slate-200 transition"
          >
            <PanelLeftOpen className="w-4 h-4" />
          </button>
        </div>
      )}

      <nav className={`p-2.5 space-y-1 flex-1 text-sm ${compact ? "px-2" : "px-3"}`}>
        {navItems.map((item) => {
          const Icon = item.icon;
          const active = page === item.id || (page === "device" && item.id === "dashboard");
          const badgeCls =
            item.badgeTone === "rose"
              ? "bg-rose-500/20 text-rose-300 border-rose-500/35"
              : "bg-amber-500/20 text-amber-300 border-amber-500/35";

          return (
            <button
              key={item.id}
              type="button"
              onClick={() => navigate({ page: item.id })}
              title={compact ? item.label : undefined}
              className={`relative w-full flex items-center rounded-lg font-medium transition ${
                compact ? "justify-center p-2.5" : "justify-between px-3 py-2"
              } ${
                active
                  ? "bg-sky-500/15 text-sky-300 border border-sky-500/30"
                  : "text-slate-400 hover:bg-noc-elevated/80 hover:text-slate-200 border border-transparent"
              }`}
            >
              <span className="flex items-center gap-2.5 min-w-0">
                <Icon className="w-4 h-4 shrink-0" />
                {!compact && <span className="truncate">{item.label}</span>}
              </span>
              {item.badge !== undefined && !compact && (
                <span
                  className={`rounded-full border px-1.5 py-0.2 font-mono text-[10px] font-semibold tabular-nums ${badgeCls}`}
                >
                  {item.badge}
                </span>
              )}
              {item.badge !== undefined && compact && (
                <span
                  className={`absolute top-1.5 right-1.5 h-2 w-2 rounded-full ${
                    item.badgeTone === "rose" ? "bg-rose-400" : "bg-amber-400"
                  }`}
                />
              )}
            </button>
          );
        })}
      </nav>

      {/* Footer status panel */}
      <div className={`border-t border-noc-border text-xs ${compact ? "p-2.5" : "p-3.5 space-y-2"}`}>
        {compact ? (
          <div className="flex flex-col items-center gap-2">
            <button
              type="button"
              onClick={() => wsHandleRef.current?.reconnect()}
              title={`WebSocket: ${wsBadge.text}${wsStatus !== "connected" ? " (click to reconnect)" : ""}`}
              className="flex h-8 w-8 items-center justify-center rounded-lg bg-noc-inset border border-noc-border hover:border-noc-borderStrong transition"
            >
              <span className={`h-2.5 w-2.5 rounded-full ${wsBadge.dot}`} />
            </button>
            <span className="font-mono text-[10px] text-slate-400 tabular-nums" title="Agents Online">
              {runningCount}/{devices.length}
            </span>
          </div>
        ) : (
          <>
            <div className="flex items-center justify-between">
              <span className="text-slate-400">Live Stream</span>
              <div className="flex items-center gap-1.5">
                <span className={`inline-flex items-center gap-1.5 font-medium ${wsBadge.cls}`}>
                  <span className={`h-2 w-2 rounded-full ${wsBadge.dot}`} />
                  {wsBadge.text}
                </span>
                {wsStatus !== "connected" && (
                  <button
                    type="button"
                    onClick={() => wsHandleRef.current?.reconnect()}
                    title="Reconnect WebSocket now"
                    className="rounded p-1 text-slate-400 hover:bg-noc-elevated hover:text-sky-300 transition"
                  >
                    <RefreshCw
                      className={`w-3 h-3 ${wsStatus === "reconnecting" ? "animate-spin" : ""}`}
                    />
                  </button>
                )}
              </div>
            </div>
            <div className="flex items-center justify-between text-slate-400">
              <span>Agents Online</span>
              <span className="font-mono tabular-nums text-slate-200">
                {runningCount} / {devices.length}
              </span>
            </div>
            <div className="flex items-center justify-between text-slate-400">
              <span>Active Faults</span>
              <span
                className={`font-mono tabular-nums font-medium ${
                  faultCount > 0 ? "text-amber-400" : "text-emerald-400"
                }`}
              >
                {faultCount}
              </span>
            </div>
          </>
        )}
      </div>
    </>
  );

  return (
    <div className="min-h-screen flex flex-col lg:flex-row bg-noc-bg text-slate-100">
      {/* Mobile / Tablet Top Header */}
      <header className="lg:hidden sticky top-0 z-30 flex items-center justify-between border-b border-noc-border bg-noc-sidebar/95 backdrop-blur px-4 py-3">
        <div className="flex items-center gap-2.5">
          <button
            type="button"
            onClick={() => setMobileNavOpen(true)}
            aria-label="Open navigation menu"
            className="rounded-lg border border-noc-border bg-noc-inset p-1.5 text-slate-300 hover:text-white"
          >
            <Menu className="w-4 h-4" />
          </button>
          <div className="flex items-center gap-2">
            <Cpu className="w-4 h-4 text-sky-400" />
            <span className="font-bold text-sm text-white">NetSim SNMP</span>
          </div>
        </div>
        <button
          type="button"
          onClick={() => wsStatus !== "connected" && wsHandleRef.current?.reconnect()}
          className={`inline-flex items-center gap-1.5 rounded-full border border-noc-border bg-noc-inset px-2.5 py-1 text-[11px] font-medium ${wsBadge.cls}`}
        >
          <span className={`h-2 w-2 rounded-full ${wsBadge.dot}`} />
          {wsBadge.text}
        </button>
      </header>

      {/* Mobile Slide-Over Drawer */}
      {mobileNavOpen && (
        <div
          className="lg:hidden fixed inset-0 z-40 flex bg-black/65 backdrop-blur-[2px]"
          onClick={() => setMobileNavOpen(false)}
        >
          <aside
            onClick={(e) => e.stopPropagation()}
            className="w-64 max-w-[80vw] bg-noc-sidebar border-r border-noc-border flex flex-col h-full shadow-2xl"
          >
            <div className="flex justify-end p-2 pb-0">
              <button
                type="button"
                onClick={() => setMobileNavOpen(false)}
                aria-label="Close navigation menu"
                className="rounded-lg p-1.5 text-slate-400 hover:bg-noc-elevated hover:text-white"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            {renderSidebarContent(false)}
          </aside>
        </div>
      )}

      {/* Desktop Sidebar */}
      <aside
        className={`hidden lg:flex shrink-0 border-r border-noc-border bg-noc-sidebar flex-col sticky top-0 h-screen transition-[width] duration-150 ${
          sidebarCollapsed ? "w-[68px]" : "w-60"
        }`}
      >
        {renderSidebarContent(sidebarCollapsed)}
      </aside>

      {/* Main Content */}
      <main className="flex-1 min-w-0 p-4 sm:p-6 overflow-y-auto">
        <ToastStack toasts={toasts} onDismiss={dismissToast} />

        <ConfirmDialog
          open={confirmState !== null}
          options={confirmState?.options ?? null}
          busy={confirmBusy}
          onConfirm={handleConfirmExecute}
          onCancel={() => !confirmBusy && setConfirmState(null)}
        />

        {/* FLEET DASHBOARD */}
        {page === "dashboard" && (
          <div className="space-y-5 max-w-7xl mx-auto">
            {/* Top Page Header + Fleet Actions */}
            <div className="flex flex-wrap items-start justify-between gap-4">
              <div>
                <h2 className="text-xl font-bold tracking-tight text-white">
                  Simulated Network Fleet
                </h2>
                <p className="text-xs text-slate-400 mt-0.5">
                  Select a device to tune live gauges, inject fault scenarios, inspect OIDs, or run real SNMPv2c/v3 polls.
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                {faultCount > 0 && (
                  <button
                    type="button"
                    disabled={bulkBusy !== null}
                    onClick={handleRecoverAllFaults}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-amber-500/40 bg-amber-500/15 px-3 py-2 text-xs font-semibold text-amber-200 hover:bg-amber-500/25 transition disabled:opacity-50"
                  >
                    <RotateCcw className="w-3.5 h-3.5" />
                    Recover All ({faultCount})
                  </button>
                )}
                {stoppedCount > 0 && (
                  <button
                    type="button"
                    disabled={bulkBusy !== null}
                    onClick={handleBulkStartAll}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-500/35 bg-emerald-500/10 px-3 py-2 text-xs font-semibold text-emerald-300 hover:bg-emerald-500/20 transition disabled:opacity-50"
                  >
                    <Play className="w-3.5 h-3.5 fill-current" />
                    Start All
                  </button>
                )}
                {runningCount > 0 && (
                  <button
                    type="button"
                    disabled={bulkBusy !== null}
                    onClick={handleBulkStopAll}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-noc-borderStrong bg-noc-surface px-3 py-2 text-xs font-medium text-slate-300 hover:border-rose-500/40 hover:bg-rose-500/10 hover:text-rose-300 transition disabled:opacity-50"
                  >
                    <Square className="w-3 h-3 fill-current" />
                    Stop All
                  </button>
                )}
                <button
                  type="button"
                  onClick={openAddDeviceModal}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-sky-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-sky-500 shadow-sm transition"
                >
                  <Plus className="w-4 h-4" /> Add Device
                </button>
              </div>
            </div>

            {/* KPI Summary Strip */}
            <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
              <div className="rounded-xl border border-noc-border bg-noc-surface p-3.5">
                <div className="flex items-center justify-between text-[11px] font-medium text-slate-400">
                  <span>Agents Online</span>
                  <Server className="w-3.5 h-3.5 text-emerald-400" />
                </div>
                <div className="mt-1.5 flex items-baseline justify-between">
                  <span className="text-xl font-bold font-mono tabular-nums text-white">
                    {runningCount}
                    <span className="text-sm font-normal text-slate-500"> / {devices.length}</span>
                  </span>
                  <span className="text-[11px] font-mono tabular-nums text-emerald-400">
                    {onlinePct}%
                  </span>
                </div>
                <div className="mt-2 h-1 w-full rounded-full bg-slate-800 overflow-hidden">
                  <div
                    className="h-full rounded-full bg-emerald-400 transition-all duration-300"
                    style={{ width: `${onlinePct}%` }}
                  />
                </div>
              </div>

              <div
                className={`rounded-xl border p-3.5 ${
                  faultCount > 0
                    ? "border-amber-500/40 bg-amber-950/15"
                    : "border-noc-border bg-noc-surface"
                }`}
              >
                <div className="flex items-center justify-between text-[11px] font-medium text-slate-400">
                  <span>Active Faults</span>
                  {faultCount > 0 ? (
                    <AlertTriangle className="w-3.5 h-3.5 text-amber-400" />
                  ) : (
                    <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400" />
                  )}
                </div>
                <div className="mt-1.5 flex items-baseline justify-between">
                  <span
                    className={`text-xl font-bold font-mono tabular-nums ${
                      faultCount > 0 ? "text-amber-300" : "text-emerald-300"
                    }`}
                  >
                    {faultCount}
                  </span>
                  <span className="text-[11px] text-slate-400">
                    {faultCount > 0
                      ? `${faultedDevicesCount} device${faultedDevicesCount === 1 ? "" : "s"}`
                      : "All healthy"}
                  </span>
                </div>
              </div>

              <button
                type="button"
                onClick={() => navigate({ page: "monitor" })}
                className="text-left rounded-xl border border-noc-border bg-noc-surface p-3.5 hover:border-sky-500/40 transition"
              >
                <div className="flex items-center justify-between text-[11px] font-medium text-slate-400">
                  <span>SNMP Polls Served</span>
                  <Activity className="w-3.5 h-3.5 text-sky-400" />
                </div>
                <div className="mt-1.5 flex items-baseline justify-between">
                  <span className="text-xl font-bold font-mono tabular-nums text-white">
                    {totalPolls.toLocaleString()}
                  </span>
                  {pollErrorCount > 0 ? (
                    <span className="text-[11px] font-mono text-rose-400">
                      {pollErrorCount} err
                    </span>
                  ) : (
                    <span className="text-[11px] text-sky-400/80">Open monitor →</span>
                  )}
                </div>
              </button>

              <button
                type="button"
                onClick={() => navigate({ page: "traps" })}
                className="text-left rounded-xl border border-noc-border bg-noc-surface p-3.5 hover:border-amber-500/40 transition"
              >
                <div className="flex items-center justify-between text-[11px] font-medium text-slate-400">
                  <span>Traps Dispatched</span>
                  <Radio className="w-3.5 h-3.5 text-amber-400" />
                </div>
                <div className="mt-1.5 flex items-baseline justify-between">
                  <span className="text-xl font-bold font-mono tabular-nums text-white">
                    {totalTraps.toLocaleString()}
                  </span>
                  <span className="text-[11px] text-amber-300/80">Trap studio →</span>
                </div>
              </button>
            </div>

            {/* Search, Status & Dynamic Filters + View Toggle */}
            <div className="rounded-xl border border-noc-border bg-noc-surface p-3.5 space-y-3">
              <div className="flex flex-wrap items-center gap-3">
                <div className="relative flex-1 min-w-[220px]">
                  <Search className="w-4 h-4 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    placeholder="Search devices by name, ID, IP:port, platform..."
                    className="w-full rounded-lg border border-noc-borderStrong bg-noc-inset pl-9 pr-8 py-1.5 text-xs text-slate-100 placeholder:text-slate-500 focus:border-sky-500"
                  />
                  {searchQuery && (
                    <button
                      type="button"
                      onClick={() => setSearchQuery("")}
                      aria-label="Clear search"
                      className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-500 hover:text-slate-200"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>

                {/* Status quick filter */}
                <div className="flex items-center rounded-lg border border-noc-border bg-noc-inset p-0.5 text-xs">
                  {(
                    [
                      { id: "all", label: "All", count: devices.length },
                      { id: "online", label: "Online", count: runningCount },
                      { id: "stopped", label: "Stopped", count: stoppedCount },
                      { id: "faulted", label: "Faulted", count: faultedDevicesCount },
                    ] as const
                  ).map((st) => (
                    <button
                      key={st.id}
                      type="button"
                      onClick={() => setStatusFilter(st.id)}
                      className={`inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 font-medium transition ${
                        statusFilter === st.id
                          ? st.id === "faulted"
                            ? "bg-amber-600 text-white"
                            : "bg-sky-600 text-white"
                          : "text-slate-400 hover:text-slate-200"
                      }`}
                    >
                      <span>{st.label}</span>
                      <span className="font-mono text-[10px] opacity-80 tabular-nums">
                        {st.count}
                      </span>
                    </button>
                  ))}
                </div>

                {/* Grid / Table view switcher */}
                <div
                  className="flex items-center rounded-lg border border-noc-border bg-noc-inset p-0.5"
                  role="group"
                  aria-label="Fleet layout view"
                >
                  <button
                    type="button"
                    onClick={() => changeViewMode("grid")}
                    title="Card Grid View"
                    className={`rounded-md p-1.5 transition ${
                      viewMode === "grid"
                        ? "bg-noc-elevated text-sky-300"
                        : "text-slate-400 hover:text-slate-200"
                    }`}
                  >
                    <LayoutGrid className="w-3.5 h-3.5" />
                  </button>
                  <button
                    type="button"
                    onClick={() => changeViewMode("table")}
                    title="Compact Table View"
                    className={`rounded-md p-1.5 transition ${
                      viewMode === "table"
                        ? "bg-noc-elevated text-sky-300"
                        : "text-slate-400 hover:text-slate-200"
                    }`}
                  >
                    <LayoutList className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>

              {/* Dynamic Vendor & Role Pills */}
              <div className="flex flex-wrap items-center justify-between gap-3 pt-1 border-t border-noc-border/60 text-xs">
                <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="text-[11px] font-medium text-slate-500">Vendor:</span>
                    {vendorOptions.map((v) => (
                      <button
                        key={v}
                        type="button"
                        onClick={() => setVendorFilter(v)}
                        className={`rounded-md px-2.5 py-1 text-[11px] font-medium transition ${
                          vendorFilter === v
                            ? "bg-sky-600 text-white"
                            : "bg-noc-inset border border-noc-border text-slate-400 hover:text-slate-200"
                        }`}
                      >
                        {v}
                      </button>
                    ))}
                  </div>

                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="text-[11px] font-medium text-slate-500">Role:</span>
                    {roleOptions.map((r) => (
                      <button
                        key={r}
                        type="button"
                        onClick={() => setRoleFilter(r)}
                        className={`rounded-md px-2.5 py-1 text-[11px] font-medium transition ${
                          roleFilter === r
                            ? "bg-indigo-600 text-white"
                            : "bg-noc-inset border border-noc-border text-slate-400 hover:text-slate-200"
                        }`}
                      >
                        {r}
                      </button>
                    ))}
                  </div>
                </div>

                {hasActiveFilters && (
                  <button
                    type="button"
                    onClick={clearFilters}
                    className="text-[11px] font-medium text-sky-400 hover:text-sky-300 hover:underline"
                  >
                    Reset filters ({filteredDevices.length}/{devices.length})
                  </button>
                )}
              </div>
            </div>

            {/* Device Grid / Table / Loading / Empty State */}
            {loadingDevices ? (
              <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
                {Array.from({ length: 6 }).map((_, idx) => (
                  <DeviceCardSkeleton key={idx} />
                ))}
              </div>
            ) : filteredDevices.length === 0 ? (
              <div className="rounded-xl border border-dashed border-noc-borderStrong bg-noc-surface/60 px-6 py-12 text-center space-y-3">
                <div className="mx-auto flex h-11 w-11 items-center justify-center rounded-xl border border-noc-border bg-noc-inset text-slate-400">
                  <Server className="w-5 h-5" />
                </div>
                {devices.length === 0 ? (
                  <>
                    <h3 className="text-sm font-semibold text-slate-100">
                      No simulated devices configured
                    </h3>
                    <p className="text-xs text-slate-400 max-w-md mx-auto">
                      Spin up a Cisco, F5, or Check Point SNMP agent to start testing NMS polling and traps.
                    </p>
                    <button
                      type="button"
                      onClick={openAddDeviceModal}
                      className="inline-flex items-center gap-1.5 rounded-lg bg-sky-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-sky-500"
                    >
                      <Plus className="w-4 h-4" /> Add Simulated Device
                    </button>
                  </>
                ) : (
                  <>
                    <h3 className="text-sm font-semibold text-slate-100">
                      No devices match your filters
                    </h3>
                    <p className="text-xs text-slate-400">
                      Try clearing your search query or switching status, vendor, or role filters.
                    </p>
                    <button
                      type="button"
                      onClick={clearFilters}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-noc-borderStrong bg-noc-inset px-3.5 py-1.5 text-xs font-medium text-sky-300 hover:bg-noc-elevated"
                    >
                      Reset All Filters
                    </button>
                  </>
                )}
              </div>
            ) : viewMode === "table" ? (
              <DeviceTable
                devices={filteredDevices}
                onSelect={openDevice}
                onToggleRun={handleToggleRun}
                onNotify={(m) => notify(m, "success")}
              />
            ) : (
              <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
                {filteredDevices.map((d) => (
                  <DeviceCard
                    key={d.id}
                    device={d}
                    onSelect={openDevice}
                    onToggleRun={handleToggleRun}
                    onNotify={(m) => notify(m, "success")}
                  />
                ))}
              </div>
            )}
          </div>
        )}

        {/* DEVICE MANIPULATION STUDIO */}
        {page === "device" && loadingDeviceDetail && !deviceDetail && (
          <div className="max-w-7xl mx-auto space-y-4 animate-pulse">
            <div className="h-12 w-72 rounded-xl bg-noc-surface border border-noc-border" />
            <div className="h-10 w-full rounded-xl bg-noc-surface border border-noc-border" />
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
              <div className="h-56 rounded-xl bg-noc-surface border border-noc-border" />
              <div className="h-56 rounded-xl bg-noc-surface border border-noc-border" />
            </div>
          </div>
        )}

        {page === "device" && liveDeviceDetail && (
          <div className="space-y-5 max-w-7xl mx-auto">
            {/* Device Studio Header + Quick Device Switcher */}
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-3 min-w-0">
                <button
                  type="button"
                  onClick={() => navigate({ page: "dashboard" })}
                  title="Back to Fleet"
                  className="rounded-lg border border-noc-borderStrong bg-noc-surface p-2 text-slate-300 hover:bg-noc-elevated hover:text-white transition shrink-0"
                >
                  <ArrowLeft className="w-4 h-4" />
                </button>
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <h2 className="text-xl font-bold text-white truncate">
                      {liveDeviceDetail.name}
                    </h2>
                    <span
                      className={`inline-flex items-center gap-1.5 rounded-full border px-2 py-0.5 text-[10px] font-semibold ${
                        liveDeviceDetail.running
                          ? "border-emerald-500/35 bg-emerald-500/15 text-emerald-300"
                          : "border-slate-700 bg-slate-800 text-slate-400"
                      }`}
                    >
                      <span
                        className={`h-1.5 w-1.5 rounded-full ${
                          liveDeviceDetail.running ? "bg-emerald-400" : "bg-slate-500"
                        }`}
                      />
                      {liveDeviceDetail.running ? "Online" : "Stopped"}
                    </span>
                    <span className="rounded bg-sky-500/15 border border-sky-500/30 px-2 py-0.5 text-xs text-sky-300">
                      {liveDeviceDetail.vendor} · {liveDeviceDetail.device_type}
                    </span>
                  </div>
                  <p className="text-xs text-slate-400 mt-0.5 truncate">
                    {liveDeviceDetail.platform}
                  </p>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                {devices.length > 1 && (
                  <select
                    aria-label="Quick switch device"
                    value={liveDeviceDetail.id}
                    onChange={(e) =>
                      navigate({
                        page: "device",
                        deviceId: e.target.value,
                        deviceTab,
                      })
                    }
                    className="rounded-lg border border-noc-borderStrong bg-noc-surface px-2.5 py-1.5 text-xs text-slate-200 max-w-[260px] focus:border-sky-500"
                  >
                    {devices.map((d) => (
                      <option key={d.id} value={d.id}>
                        {d.running ? "● " : "○ "}
                        {d.name}
                        {d.active_scenarios.length > 0
                          ? ` (${d.active_scenarios.length} fault)`
                          : ""}
                      </option>
                    ))}
                  </select>
                )}

                <button
                  type="button"
                  onClick={async () => {
                    await handleToggleRun(liveDeviceDetail);
                    refreshDeviceDetail(liveDeviceDetail.id);
                  }}
                  className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold transition ${
                    liveDeviceDetail.running
                      ? "bg-rose-600/85 hover:bg-rose-600 text-white"
                      : "bg-emerald-600 hover:bg-emerald-500 text-white"
                  }`}
                >
                  {liveDeviceDetail.running ? (
                    <>
                      <Square className="w-3 h-3 fill-current" /> Stop Agent
                    </>
                  ) : (
                    <>
                      <Play className="w-3 h-3 fill-current" /> Start Agent
                    </>
                  )}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    requestConfirm(
                      {
                        title: `Delete "${liveDeviceDetail.name}"?`,
                        description: `This stops the UDP :${liveDeviceDetail.port} SNMP agent and permanently removes the device configuration.`,
                        confirmLabel: "Delete Device",
                        variant: "danger",
                      },
                      async () => {
                        await api.deleteDevice(liveDeviceDetail.id);
                        notify(`Deleted ${liveDeviceDetail.name}`, "warning");
                        navigate({ page: "dashboard" });
                        refreshDevices();
                      }
                    );
                  }}
                  className="rounded-lg border border-noc-borderStrong bg-noc-surface p-2 text-slate-400 hover:border-rose-500/40 hover:bg-rose-500/10 hover:text-rose-400 transition"
                  title="Delete Device"
                >
                  <Trash2 className="w-4 h-4" />
                </button>
              </div>
            </div>

            {/* Live Device Telemetry Strip (WS-synced) */}
            <div className="rounded-xl border border-noc-border bg-noc-surface p-3.5 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() =>
                      copyDeviceText(
                        "dev:ep",
                        `${liveDeviceDetail.display_ip}:${liveDeviceDetail.port}`,
                        `Copied endpoint ${liveDeviceDetail.display_ip}:${liveDeviceDetail.port}`
                      )
                    }
                    title="Copy UDP endpoint"
                    className="inline-flex items-center gap-1.5 rounded-md border border-noc-border bg-noc-code px-2.5 py-1 font-mono text-sky-300 hover:border-sky-500/40 transition"
                  >
                    <span>
                      UDP {liveDeviceDetail.display_ip}:{liveDeviceDetail.port}
                    </span>
                    {copiedDeviceKey === "dev:ep" ? (
                      <Check className="w-3 h-3 text-emerald-400" />
                    ) : (
                      <Copy className="w-3 h-3 text-slate-500" />
                    )}
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      copyDeviceText(
                        "dev:cli",
                        buildSnmpWalkCommand(liveDeviceDetail),
                        `Copied snmpwalk command for ${liveDeviceDetail.name}`
                      )
                    }
                    title="Copy snmpwalk CLI test command"
                    className="inline-flex items-center gap-1.5 rounded-md border border-noc-border bg-noc-inset px-2.5 py-1 text-[11px] font-medium text-slate-300 hover:border-sky-500/40 hover:text-sky-300 transition"
                  >
                    {copiedDeviceKey === "dev:cli" ? (
                      <Check className="w-3 h-3 text-emerald-400" />
                    ) : (
                      <Terminal className="w-3 h-3" />
                    )}
                    Copy snmpwalk
                  </button>
                </div>

                <div className="flex flex-wrap items-center gap-4 font-mono tabular-nums text-[11px] text-slate-400">
                  <span className="inline-flex items-center gap-1.5">
                    <Activity className="w-3.5 h-3.5 text-sky-400" />
                    <strong className="text-slate-200">{liveDeviceDetail.poll_count}</strong> polls
                  </span>
                  <span className="inline-flex items-center gap-1.5">
                    <Radio className="w-3.5 h-3.5 text-amber-400" />
                    <strong className="text-slate-200">{liveDeviceDetail.trap_count}</strong> traps
                  </span>
                  {liveDeviceDetail.active_scenarios.length > 0 ? (
                    <span className="inline-flex items-center gap-1 rounded-full border border-rose-500/35 bg-rose-500/15 px-2 py-0.5 font-sans font-semibold text-rose-300">
                      <AlertTriangle className="w-3 h-3" />
                      {liveDeviceDetail.active_scenarios.length} active fault
                      {liveDeviceDetail.active_scenarios.length === 1 ? "" : "s"}
                    </span>
                  ) : (
                    <span className="font-sans font-medium text-emerald-400">Healthy</span>
                  )}
                </div>
              </div>

              <div className="grid grid-cols-2 lg:grid-cols-4 gap-2.5">
                {Object.entries(liveDeviceDetail.metrics).map(([k, m]) => {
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
                      className="rounded-lg border border-noc-border/80 bg-noc-inset px-3 py-2"
                    >
                      <div className="text-[10px] font-medium uppercase tracking-wider text-slate-500 truncate">
                        {m.label}
                      </div>
                      <div className="mt-0.5 flex items-center gap-1.5 min-w-0">
                        {sem.hasStatusDot && (
                          <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${dotColor}`} />
                        )}
                        <span
                          className={`text-sm font-semibold font-mono tabular-nums truncate ${valueColor}`}
                        >
                          {m.display}
                        </span>
                      </div>
                      {sem.percent !== null && (
                        <div className="mt-1.5 h-1 w-full rounded-full bg-slate-800 overflow-hidden">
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

            {/* Sub-tabs */}
            <div role="tablist" aria-label="Device studio sections" className="flex flex-wrap gap-2 border-b border-noc-border pb-2.5 text-xs">
              {[
                { id: "controls", label: "Quick Controls", icon: Sliders },
                {
                  id: "scenarios",
                  label: `Fault Scenarios (${deviceScenarios.filter((s) => s.active).length} active)`,
                  icon: Flame,
                },
                { id: "oids", label: `OID Browser & Poll Test (${deviceOids.length})`, icon: ListTree },
                { id: "credentials", label: "SNMP v2c / v3 Creds", icon: KeyRound },
              ].map((t) => {
                const Icon = t.icon;
                return (
                  <button
                    key={t.id}
                    type="button"
                    role="tab"
                    aria-selected={deviceTab === t.id}
                    onClick={() => selectDeviceTab(t.id as DeviceTab)}
                    className={`flex items-center gap-1.5 rounded-lg px-3.5 py-2 font-semibold transition ${
                      deviceTab === t.id
                        ? "bg-sky-600 text-white"
                        : "bg-noc-surface border border-noc-border text-slate-400 hover:text-slate-200"
                    }`}
                  >
                    <Icon className="w-3.5 h-3.5" />
                    {t.label}
                  </button>
                );
              })}
            </div>

            {deviceTab === "controls" && (
              <QuickControls
                device={liveDeviceDetail}
                oids={deviceOids}
                onUpdateControl={async (ctrlId, val, emitTrap) => {
                  const updated = await api.updateControl(liveDeviceDetail.id, ctrlId, {
                    value: val,
                    pin: true,
                    emit_trap: emitTrap,
                  });
                  setDeviceDetail(updated);
                  setDeviceOids(await api.listOids(liveDeviceDetail.id));
                  notify(`Updated ${ctrlId} → ${String(val)}`, "success");
                }}
                onUnpinOid={async (oid) => {
                  await api.unpinOid(liveDeviceDetail.id, oid);
                  notify(`Unpinned .${oid} (resumed live telemetry)`, "info");
                  await refreshDeviceDetail(liveDeviceDetail.id);
                }}
              />
            )}

            {deviceTab === "scenarios" && (
              <ScenarioPanel
                scenarios={deviceScenarios}
                onTrigger={async (scId, emitTrap) => {
                  const res = await api.triggerScenario(liveDeviceDetail.id, scId, emitTrap);
                  notify(
                    `Injected fault '${scId}' (${res.traps_sent.length} trap(s) dispatched)`,
                    "warning"
                  );
                  await refreshDeviceDetail(liveDeviceDetail.id);
                }}
                onRecover={async (scId, emitTrap) => {
                  await api.recoverScenario(liveDeviceDetail.id, scId, emitTrap);
                  notify(`Recovered scenario '${scId}'`, "success");
                  await refreshDeviceDetail(liveDeviceDetail.id);
                }}
                onResetAll={async () => {
                  await api.resetDevice(liveDeviceDetail.id);
                  notify("Restored all OIDs to baseline values", "success");
                  await refreshDeviceDetail(liveDeviceDetail.id);
                }}
              />
            )}

            {deviceTab === "oids" && (
              <OidBrowser
                device={liveDeviceDetail}
                oids={deviceOids}
                onNotify={notify}
                onUpsert={async (entry) => {
                  await api.upsertOid(liveDeviceDetail.id, entry);
                  notify(`Saved OID .${entry.oid}`, "success");
                  await refreshDeviceDetail(liveDeviceDetail.id);
                }}
                onUnpin={async (oid) => {
                  await api.unpinOid(liveDeviceDetail.id, oid);
                  notify(`Unpinned .${oid} (resumed live telemetry)`, "info");
                  await refreshDeviceDetail(liveDeviceDetail.id);
                }}
                onDelete={async (oid) => {
                  requestConfirm(
                    {
                      title: `Delete OID .${oid}?`,
                      description: `This removes .${oid} from ${liveDeviceDetail.name}'s live MIB store. Polls for this OID will return NoSuchObject until recreated or reset.`,
                      confirmLabel: "Delete OID",
                      variant: "danger",
                    },
                    async () => {
                      await api.deleteOid(liveDeviceDetail.id, oid);
                      notify(`Deleted OID .${oid}`, "warning");
                      await refreshDeviceDetail(liveDeviceDetail.id);
                    }
                  );
                }}
                onSelfPoll={(op, oid, ver) =>
                  api.selfPoll(liveDeviceDetail.id, { operation: op, oid, version: ver })
                }
              />
            )}

            {deviceTab === "credentials" && (
              <CredentialsPanel
                device={liveDeviceDetail}
                onNotify={notify}
                onSave={async (payload) => {
                  await api.updateCredentials(liveDeviceDetail.id, payload);
                  notify("Credentials saved & SNMP agent reloaded", "success");
                  await refreshDeviceDetail(liveDeviceDetail.id);
                }}
              />
            )}
          </div>
        )}

        {/* TRAP STUDIO */}
        {page === "traps" && (
          <div className="max-w-7xl mx-auto">
            <h2 className="text-xl font-bold text-white mb-4">SNMP Trap & Inform Studio</h2>
            <TrapStudio
              devices={devices}
              trapLogs={trapLogs}
              onRefreshLogs={refreshLogs}
              onNotify={notify}
              onRequestConfirm={requestConfirm}
            />
          </div>
        )}

        {/* LIVE POLL MONITOR */}
        {page === "monitor" && (
          <div className="max-w-7xl mx-auto">
            <h2 className="text-xl font-bold text-white mb-4">Live SNMP Polling Monitor</h2>
            <PollMonitor devices={devices} pollLogs={pollLogs} onRefresh={refreshLogs} />
          </div>
        )}

        {/* YAML PROFILES */}
        {page === "profiles" && (
          <div className="max-w-7xl mx-auto">
            <h2 className="text-xl font-bold text-white mb-4">YAML Device Profiles</h2>
            <ProfileEditor onNotify={notify} onRequestConfirm={requestConfirm} />
          </div>
        )}
      </main>

      {/* Add Device Modal */}
      {showAddModal && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 backdrop-blur-[2px] p-4"
          onClick={() => !creatingDevice && setShowAddModal(false)}
        >
          <form
            role="dialog"
            aria-modal="true"
            aria-labelledby="add-device-title"
            onClick={(e) => e.stopPropagation()}
            onSubmit={handleCreateDevice}
            className="animate-fade-scale-in w-full max-w-md rounded-xl border border-noc-borderStrong bg-noc-surface p-5 shadow-2xl space-y-4"
          >
            <div className="flex items-center justify-between">
              <div>
                <h3 id="add-device-title" className="text-base font-bold text-white">
                  Add Simulated Device
                </h3>
                <p className="text-[11px] text-slate-400 mt-0.5">
                  Spawns a live UDP SNMP agent using a vendor YAML profile.
                </p>
              </div>
              <button
                type="button"
                disabled={creatingDevice}
                onClick={() => setShowAddModal(false)}
                aria-label="Close modal"
                className="rounded-md p-1 text-slate-400 hover:bg-white/5 hover:text-white transition"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="space-y-3 text-xs">
              <div>
                <label className="text-slate-300 font-medium">Device ID (unique slug)</label>
                <input
                  required
                  autoFocus
                  value={newDev.id}
                  onChange={(e) => setNewDev({ ...newDev, id: e.target.value })}
                  placeholder="e.g. f5-lb-02"
                  className="mt-1 w-full rounded-lg border border-noc-borderStrong bg-noc-inset px-3 py-2 font-mono text-slate-100 placeholder:text-slate-500"
                />
              </div>
              <div>
                <label className="text-slate-300 font-medium">Display Name</label>
                <input
                  required
                  value={newDev.name}
                  onChange={(e) => setNewDev({ ...newDev, name: e.target.value })}
                  placeholder="e.g. F5 BIG-IP DR 02"
                  className="mt-1 w-full rounded-lg border border-noc-borderStrong bg-noc-inset px-3 py-2 text-slate-100 placeholder:text-slate-500"
                />
              </div>
              <div>
                <label className="text-slate-300 font-medium">Vendor Profile Template</label>
                <select
                  value={newDev.profile}
                  onChange={(e) => setNewDev({ ...newDev, profile: e.target.value })}
                  className="mt-1 w-full rounded-lg border border-noc-borderStrong bg-noc-inset px-3 py-2 text-slate-100"
                >
                  {profiles.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.vendor} — {p.device_type} ({p.id})
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="text-slate-300 font-medium">UDP Listening Port</label>
                <input
                  type="number"
                  min={1}
                  max={65535}
                  required
                  value={newDev.port}
                  onChange={(e) => setNewDev({ ...newDev, port: Number(e.target.value) })}
                  className="mt-1 w-full rounded-lg border border-noc-borderStrong bg-noc-inset px-3 py-2 font-mono text-slate-100"
                />
              </div>
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                disabled={creatingDevice}
                onClick={() => setShowAddModal(false)}
                className="rounded-lg border border-noc-borderStrong bg-noc-inset px-3.5 py-2 text-xs font-medium text-slate-300 hover:bg-noc-elevated hover:text-white transition"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={creatingDevice}
                className="rounded-lg bg-sky-600 px-4 py-2 text-xs font-semibold text-white hover:bg-sky-500 transition disabled:opacity-50"
              >
                {creatingDevice ? "Starting Agent..." : "Create & Start Agent"}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
