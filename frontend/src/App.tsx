import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Activity,
  AlertTriangle,
  Check,
  CheckCircle2,
  Copy,
  FileCode2,
  Flame,
  Info,
  KeyRound,
  LayoutGrid,
  LayoutList,
  ListTree,
  Lock,
  LogOut,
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
  Wrench,
  X,
} from "lucide-react";
import {
  api,
  connectWs,
  onAuthRequired,
  setAdminToken,
  type DeviceChaosUpdate,
  type DeviceDetail,
  type DeviceSummary,
  type OidEntry,
  type PollEvent,
  type ProfileSummary,
  type ScenarioDefinition,
  type ThresholdRule,
  type ThresholdRuleUpsertRequest,
  type TrapLogEntry,
  type TrapTemplate,
  type WsConnectionHandle,
  type WsStatus,
} from "./api/client";
import { DeviceCard, DeviceCardSkeleton } from "./components/DeviceCard";
import { DeviceHeader } from "./components/DeviceHeader";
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
import {
  analyzeMetric,
  buildSnmpWalkCommand,
  copyToClipboard,
  formatCliCopyToast,
  getSnmpCliCopyMeta,
  resolveDisplayHost,
} from "./utils/snmpCli";

type Page = "dashboard" | "device" | "traps" | "monitor" | "profiles";
type DeviceTab = "oids" | "controls" | "scenarios" | "credentials";
type StatusFilter = "all" | "online" | "stopped" | "faulted";
type ViewMode = "grid" | "table";

const VALID_TABS: DeviceTab[] = ["oids", "controls", "scenarios", "credentials"];

function endpointsConflict(a: DeviceSummary, b: DeviceSummary): boolean {
  if (a.port !== b.port) return false;
  const ipA = (a.bind_ip || "0.0.0.0").trim();
  const ipB = (b.bind_ip || "0.0.0.0").trim();
  return ipA === ipB || ipA === "0.0.0.0" || ipB === "0.0.0.0";
}

interface RouteState {
  page: Page;
  deviceId: string | null;
  deviceTab: DeviceTab;
}

function parseHashRoute(hash: string): RouteState {
  const cleaned = hash.replace(/^#\/?/, "").trim();
  if (!cleaned || cleaned === "workbench") {
    return { page: "device", deviceId: null, deviceTab: "oids" };
  }
  if (cleaned === "dashboard" || cleaned === "fleet") {
    return { page: "dashboard", deviceId: null, deviceTab: "oids" };
  }
  const parts = cleaned.split("/").filter(Boolean);
  if (parts[0] === "devices" && parts[1]) {
    const tabCandidate = parts[2] as DeviceTab | undefined;
    const deviceTab =
      tabCandidate && VALID_TABS.includes(tabCandidate) ? tabCandidate : "oids";
    return {
      page: "device",
      deviceId: decodeURIComponent(parts[1]),
      deviceTab,
    };
  }
  if (parts[0] === "traps" || parts[0] === "monitor" || parts[0] === "profiles") {
    return { page: parts[0], deviceId: null, deviceTab: "oids" };
  }
  return { page: "device", deviceId: null, deviceTab: "oids" };
}

function buildHashRoute(route: RouteState): string {
  if (route.page === "device") {
    if (route.deviceId) {
      return `#/devices/${encodeURIComponent(route.deviceId)}/${route.deviceTab}`;
    }
    return "#/workbench";
  }
  if (route.page === "dashboard") return "#/fleet";
  return `#/${route.page}`;
}

export default function App() {
  const initialRoute = useMemo(() => parseHashRoute(window.location.hash), []);
  const [page, setPage] = useState<Page>(initialRoute.page);
  const [selectedDeviceId, setSelectedDeviceId] = useState<string | null>(initialRoute.deviceId);
  const selectedDeviceIdRef = useRef<string | null>(initialRoute.deviceId);
  const [deviceTab, setDeviceTab] = useState<DeviceTab>(initialRoute.deviceTab);

  useEffect(() => {
    selectedDeviceIdRef.current = selectedDeviceId;
  }, [selectedDeviceId]);

  // Shell layout state
  const [sidebarCollapsed, setSidebarCollapsed] = useState<boolean>(() => {
    try {
      return localStorage.getItem("netsim.sidebarCollapsed") === "true";
    } catch {
      return false;
    }
  });
  const [showQuickStart, setShowQuickStart] = useState<boolean>(() => {
    try {
      return localStorage.getItem("netsim.hideQuickStart") !== "true";
    } catch {
      return true;
    }
  });
  const [mobileNavOpen, setMobileNavOpen] = useState(false);

  const dismissQuickStart = () => {
    setShowQuickStart(false);
    try {
      localStorage.setItem("netsim.hideQuickStart", "true");
    } catch {
      // ignore storage errors
    }
  };

  // Admin auth & runtime mode
  const [simMode, setSimMode] = useState<string>("standalone");
  const [switchingMode, setSwitchingMode] = useState(false);
  const [showPortModeInfo, setShowPortModeInfo] = useState(false);
  const [authRequired, setAuthRequired] = useState(false);
  const [authenticated, setAuthenticated] = useState(true);
  const [tokenInput, setTokenInput] = useState("");
  const [authError, setAuthError] = useState<string | null>(null);
  const [authEpoch, setAuthEpoch] = useState(0);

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
  const [deviceThresholds, setDeviceThresholds] = useState<ThresholdRule[]>([]);
  const [deviceTraps, setDeviceTraps] = useState<TrapTemplate[]>([]);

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

  // Edit Device modal
  const [showEditModal, setShowEditModal] = useState(false);
  const [savingEditDevice, setSavingEditDevice] = useState(false);
  const [editDev, setEditDev] = useState({
    name: "",
    bind_ip: "0.0.0.0",
    display_ip: "127.0.0.1",
    port: 1161,
    auto_start: true,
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
    const resolvedDeviceId =
      next.page === "device"
        ? next.deviceId ?? selectedDeviceIdRef.current ?? null
        : selectedDeviceIdRef.current;
    const target: RouteState = {
      page: next.page,
      deviceId: next.page === "device" ? resolvedDeviceId : null,
      deviceTab: next.deviceTab ?? "oids",
    };
    const nextHash = buildHashRoute(target);
    if (window.location.hash !== nextHash) {
      window.location.hash = nextHash;
    }
    setPage(target.page);
    if (next.page === "device") {
      setSelectedDeviceId(resolvedDeviceId);
    }
    if (next.deviceTab) {
      setDeviceTab(next.deviceTab);
    }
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

  // Close Add / Edit modals on Escape
  useEffect(() => {
    if (!showAddModal && !showEditModal) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        if (showAddModal && !creatingDevice) setShowAddModal(false);
        if (showEditModal && !savingEditDevice) setShowEditModal(false);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [showAddModal, creatingDevice, showEditModal, savingEditDevice]);

  const refreshDevices = useCallback(async () => {
    try {
      const list = await api.listDevices();
      setDevices(list);
      setSelectedDeviceId((cur) => {
        if (cur && list.some((d) => d.id === cur)) return cur;
        const running = list.find((d) => d.running && d.reachable !== false);
        const fallback = list.find((d) => d.reachable !== false) ?? list[0];
        return running?.id ?? fallback?.id ?? null;
      });
    } finally {
      setLoadingDevices(false);
    }
  }, []);

  const refreshProfiles = useCallback(async () => {
    setProfiles(await api.listProfiles());
  }, []);

  const refreshDeviceDetail = useCallback(
    async (id: string) => {
      setLoadingDeviceDetail(true);
      try {
        const [det, oids, scens, thresholds, traps] = await Promise.all([
          api.getDevice(id),
          api.listOids(id),
          api.listScenarios(id),
          api.listThresholds(id),
          api.listTrapTemplates(id),
        ]);
        setDeviceDetail(det);
        setDevices((prev) =>
          prev.map((d) =>
            d.id === det.id
              ? {
                  ...d,
                  name: det.name,
                  running: det.running,
                  metrics: det.metrics,
                  poll_count: det.poll_count,
                  trap_count: det.trap_count,
                  active_scenarios: det.active_scenarios,
                  oid_count: det.oid_count,
                  chaos: det.chaos ?? d.chaos,
                }
              : d
          )
        );
        setDeviceOids(oids);
        setDeviceScenarios(scens);
        setDeviceThresholds(thresholds);
        setDeviceTraps(traps);
      } catch (e) {
        notify(`Failed to load device '${id}': ${(e as Error).message}`, "error");
        navigate({ page: "dashboard" });
      } finally {
        setLoadingDeviceDetail(false);
      }
    },
    [notify, navigate]
  );

  const refreshLogs = useCallback(async () => {
    const [polls, traps] = await Promise.all([api.pollLogs(), api.trapLogs()]);
    setPollLogs(polls);
    setTrapLogs(traps);
  }, []);

  // Auth status & health probe on mount
  useEffect(() => {
    onAuthRequired(() => {
      setAuthRequired(true);
      setAuthenticated(false);
    });
    api
      .authStatus()
      .then((st) => {
        setAuthRequired(st.auth_required);
        setAuthenticated(st.authenticated);
      })
      .catch(() => {});
    api
      .health()
      .then((h) => setSimMode(h.mode || "standalone"))
      .catch(() => {});
    return () => onAuthRequired(null);
  }, []);

  // Main data load + WebSocket stream (re-runs on auth unlock)
  useEffect(() => {
    if (!authenticated) return;
    refreshDevices().catch(() => {});
    refreshLogs().catch(() => {});
    refreshProfiles().catch(() => {});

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
          if (selectedDeviceIdRef.current === updated.id) {
            refreshDeviceDetail(updated.id).catch(() => {});
          }
        } else if (msg.type === "device_deleted" && msg.data) {
          const deletedId = (msg.data as { id?: string }).id;
          if (deletedId) {
            setDevices((prev) => prev.filter((d) => d.id !== deletedId));
            if (selectedDeviceIdRef.current === deletedId) {
              setDeviceDetail(null);
              navigate({ page: "dashboard" });
            }
          }
        } else if (msg.type === "poll" && msg.data) {
          setPollLogs((prev) => [msg.data as PollEvent, ...prev].slice(0, 200));
        } else if (msg.type === "trap" && msg.data) {
          setTrapLogs((prev) => [msg.data as TrapLogEntry, ...prev].slice(0, 200));
        }
      },
      {
        onStatusChange: (status) => setWsStatus(status),
        onAuthError: () => {
          setAuthRequired(true);
          setAuthenticated(false);
        },
      }
    );
    wsHandleRef.current = handle;
    return () => {
      handle.close();
      wsHandleRef.current = null;
    };
  }, [
    authenticated,
    authEpoch,
    refreshDevices,
    refreshLogs,
    refreshProfiles,
    refreshDeviceDetail,
    navigate,
  ]);

  useEffect(() => {
    if (authenticated && page === "device" && selectedDeviceId) {
      if (deviceDetail && deviceDetail.id !== selectedDeviceId) {
        setDeviceDetail(null);
      }
      refreshDeviceDetail(selectedDeviceId);
    }
  }, [authenticated, page, selectedDeviceId, refreshDeviceDetail]);

  const handleUnlock = async (e: React.FormEvent) => {
    e.preventDefault();
    setAuthError(null);
    setAdminToken(tokenInput);
    try {
      const st = await api.authStatus();
      if (st.authenticated) {
        setAuthenticated(true);
        setTokenInput("");
        setAuthEpoch((n) => n + 1);
      } else {
        setAdminToken("");
        setAuthError("Invalid admin token.");
      }
    } catch (err) {
      setAdminToken("");
      setAuthError((err as Error).message);
    }
  };

  const handleSignOut = () => {
    setAdminToken("");
    setAuthenticated(false);
    setWsStatus("offline");
  };

  const openDevice = (id: string) => {
    navigate({ page: "device", deviceId: id, deviceTab });
  };

  const selectDeviceTab = (tab: DeviceTab) => {
    if (!selectedDeviceId) return;
    navigate({ page: "device", deviceId: selectedDeviceId, deviceTab: tab });
  };

  const findConflictHolder = useCallback(
    (target: DeviceSummary): DeviceSummary | null => {
      return (
        devices.find(
          (other) =>
            other.id !== target.id &&
            other.running &&
            endpointsConflict(target, other)
        ) || null
      );
    },
    [devices]
  );

  const isSinglePort161Mode = useMemo(
    () =>
      devices.length > 0 &&
      devices.every((d) => d.port === 161) &&
      (devices.length === 1 ||
        devices.some((a, i) =>
          devices.some((b, j) => i < j && endpointsConflict(a, b))
        )),
    [devices]
  );

  const hasSharedPorts = useMemo(
    () =>
      devices.some((a, i) =>
        devices.some((b, j) => i < j && endpointsConflict(a, b))
      ),
    [devices]
  );

  const handleSwitchPortMode = async (mode: "single_161" | "multi_port") => {
    setSwitchingMode(true);
    try {
      const updated = await api.setPortMode({
        mode,
        active_device_id:
          mode === "single_161" ? selectedDeviceIdRef.current || undefined : undefined,
      });
      setDevices(updated);
      if (selectedDeviceIdRef.current) {
        await refreshDeviceDetail(selectedDeviceIdRef.current);
      }
      if (mode === "single_161") {
        const active = updated.find((d) => d.running);
        notify(
          active
            ? `Switched to Standard UDP 161 (${active.name} active)`
            : "Switched to Standard UDP 161 mode",
          "success"
        );
      } else {
        notify("Switched to Multi-Port mode (UDP 1161+) — all agents online", "success");
      }
    } catch (e) {
      notify(`Port mode switch failed: ${(e as Error).message}`, "error");
    } finally {
      setSwitchingMode(false);
    }
  };

  const handleToggleRun = async (dev: DeviceSummary) => {
    try {
      if (dev.running) {
        await api.stopDevice(dev.id);
        notify(`Stopped ${dev.name}`, "warning");
      } else {
        const holder = findConflictHolder(dev);
        await api.startDevice(dev.id, true);
        if (holder) {
          notify(`Switched UDP :${dev.port} from ${holder.name} → ${dev.name}`, "success");
        } else {
          notify(`Started ${dev.name} on UDP :${dev.port}`, "success");
        }
      }
      await refreshDevices();
      if (selectedDeviceIdRef.current === dev.id) {
        await refreshDeviceDetail(dev.id);
      }
    } catch (e) {
      notify(`Error: ${(e as Error).message}`, "error");
    }
  };

  const handleBulkStartAll = async () => {
    const stopped = devices.filter((d) => !d.running && d.reachable !== false);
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
    const running = devices.filter((d) => d.running && d.reachable !== false);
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
    const faulted = devices.filter((d) => d.active_scenarios.length > 0 && d.reachable !== false);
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
      const targetPort = Number(newDev.port);
      const portBusy = devices.some(
        (d) =>
          d.running &&
          d.port === targetPort &&
          (d.bind_ip === "0.0.0.0" || !d.bind_ip)
      );
      const created = await api.createDevice({
        id: newDev.id.trim(),
        name: newDev.name.trim() || newDev.id.trim(),
        profile: newDev.profile,
        port: targetPort,
        auto_start: !portBusy,
      });
      setShowAddModal(false);
      notify(
        portBusy
          ? `Created ${created.name} (stopped on shared UDP :${created.port} — click Activate to switch)`
          : `Created & started ${created.name} on UDP :${created.port}`,
        "success"
      );
      await refreshDevices();
    } catch (err) {
      notify(`Create failed: ${(err as Error).message}`, "error");
    } finally {
      setCreatingDevice(false);
    }
  };

  const handleUpdateDevice = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!deviceDetail) return;
    setSavingEditDevice(true);
    try {
      const payload =
        simMode === "hub"
          ? {
              name: editDev.name.trim(),
              display_ip: editDev.display_ip.trim(),
              auto_start: editDev.auto_start,
            }
          : {
              name: editDev.name.trim(),
              bind_ip: editDev.bind_ip.trim(),
              display_ip: editDev.display_ip.trim(),
              port: Number(editDev.port),
              auto_start: editDev.auto_start,
            };
      const updated = await api.updateDevice(deviceDetail.id, payload);
      setDeviceDetail(updated);
      setShowEditModal(false);
      notify(`Updated ${updated.name} (UDP ${updated.display_ip}:${updated.port})`, "success");
      refreshDevices();
    } catch (err) {
      notify(`Update failed: ${(err as Error).message}`, "error");
    } finally {
      setSavingEditDevice(false);
    }
  };

  const vendorOptions = useMemo(() => {
    const set = new Set<string>(devices.map((d) => d.vendor).filter(Boolean));
    return ["All", ...Array.from(set).sort()];
  }, [devices]);

  const roleOptions = useMemo(() => {
    const set = new Set<string>(devices.map((d) => d.device_type).filter(Boolean));
    return ["All", ...Array.from(set).sort()];
  }, [devices]);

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
      chaos: liveSummary.chaos ?? deviceDetail.chaos,
    };
  }, [deviceDetail, devices]);

  // Periodically refresh open device OIDs while telemetry is live (skipped when tab is hidden)
  useEffect(() => {
    if (!authenticated || page !== "device" || !selectedDeviceId) return;
    if (deviceTab !== "controls" && deviceTab !== "oids") return;
    const id = window.setInterval(() => {
      if (document.hidden) return;
      api
        .listOids(selectedDeviceId)
        .then((list) => {
          if (selectedDeviceIdRef.current === selectedDeviceId) {
            setDeviceOids(list);
          }
        })
        .catch(() => {});
    }, 3000);
    return () => window.clearInterval(id);
  }, [authenticated, page, selectedDeviceId, deviceTab]);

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

  type NavItem = {
    id: Page;
    label: string;
    icon: React.FC<{ className?: string }>;
    badge?: number;
    badgeTone?: "amber" | "rose" | "sky";
  };

  const primaryNavItems: NavItem[] = [
    {
      id: "device",
      label: "Device Workbench",
      icon: Wrench,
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
  ];

  const advancedNavItems: NavItem[] = [
    {
      id: "dashboard",
      label: "Multi-Device Fleet",
      icon: LayoutGrid,
      badge: devices.length > 0 ? devices.length : undefined,
      badgeTone: "sky",
    },
    { id: "profiles", label: "YAML Profiles", icon: FileCode2 },
  ];

  const openAddDeviceModal = () => {
    const maxPort = devices.reduce((m, d) => Math.max(m, d.port), 1160);
    setNewDev({
      id: "",
      name: "",
      profile: profiles[0]?.id || "cisco_router",
      port: isSinglePort161Mode ? 161 : maxPort + 1,
    });
    setShowAddModal(true);
  };

  const renderNavItem = (item: NavItem, compact: boolean) => {
    const Icon = item.icon;
    const active = page === item.id;
    const badgeCls =
      item.badgeTone === "rose"
        ? "bg-rose-500/20 text-rose-300 border-rose-500/35"
        : item.badgeTone === "sky"
        ? "bg-slate-800 text-slate-300 border-noc-border"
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
        {item.badge !== undefined && compact && item.badgeTone !== "sky" && (
          <span
            className={`absolute top-1.5 right-1.5 h-2 w-2 rounded-full ${
              item.badgeTone === "rose" ? "bg-rose-400" : "bg-amber-400"
            }`}
          />
        )}
      </button>
    );
  };

  const renderSidebarContent = (compact: boolean) => (
    <>
      <div
        className={`border-b border-noc-border ${
          compact ? "flex flex-col items-center gap-2.5 p-3" : "p-4 space-y-3"
        }`}
      >
        <div className={`flex items-center w-full ${compact ? "justify-center" : "justify-between"}`}>
          <div className="flex items-center gap-2.5 min-w-0">
            <img
              src="/logo.png"
              alt="MV SNMP Simulator logo"
              className="h-9 w-9 shrink-0 object-contain drop-shadow-[0_0_8px_rgba(56,189,248,0.22)]"
            />
            {!compact && (
              <div className="min-w-0">
                <h1 className="font-bold text-sm tracking-tight text-white truncate">MV SNMP Simulator</h1>
                <p className="text-[11px] text-slate-400 truncate">SNMP Validation Bench</p>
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

        {simMode === "standalone" && devices.length > 0 && (
          compact ? (
            <button
              type="button"
              disabled={switchingMode}
              onClick={() =>
                handleSwitchPortMode(isSinglePort161Mode ? "multi_port" : "single_161")
              }
              title={
                isSinglePort161Mode
                  ? `SNMP Port Mode: Port 161 (1 / ${devices.length} active on shared IP:161). Click to switch to Multi-Port (1161+).`
                  : `SNMP Port Mode: Multi-Port (1161+, all ${devices.length} agents concurrent). Click to switch to Port 161.`
              }
              className={`w-full rounded-lg border px-1.5 py-1 font-mono text-[10px] font-semibold transition disabled:opacity-60 ${
                isSinglePort161Mode
                  ? "border-sky-500/40 bg-sky-500/15 text-sky-300 hover:bg-sky-500/25"
                  : "border-noc-borderStrong bg-noc-inset text-slate-300 hover:border-sky-500/40 hover:text-sky-300"
              }`}
            >
              {isSinglePort161Mode ? ":161" : "1161+"}
            </button>
          ) : (
            <div className="pt-2.5 border-t border-noc-border/70 space-y-1.5">
              <div className="flex items-center justify-between text-[11px] text-slate-400">
                <div className="relative flex items-center gap-1 group/portinfo">
                  <span>SNMP Port Mode</span>
                  <button
                    type="button"
                    onClick={() => setShowPortModeInfo((v) => !v)}
                    onBlur={() => setShowPortModeInfo(false)}
                    aria-label="Why Port 161 restricts active agents"
                    aria-expanded={showPortModeInfo}
                    className="rounded-full p-0.5 text-slate-400 hover:text-sky-300 focus:text-sky-300 transition"
                  >
                    <Info className="w-3.5 h-3.5" />
                  </button>
                  <div
                    role="tooltip"
                    className={`absolute left-0 top-full mt-1.5 z-50 w-60 rounded-lg border border-noc-borderStrong bg-noc-elevated p-2.5 text-[11px] leading-relaxed text-slate-200 shadow-xl transition-opacity duration-150 ${
                      showPortModeInfo
                        ? "opacity-100 pointer-events-auto"
                        : "opacity-0 pointer-events-none group-hover/portinfo:opacity-100 group-focus-within/portinfo:opacity-100"
                    }`}
                  >
                    <p className="font-semibold text-sky-300 mb-1">
                      Why Port 161 limits you to 1 / {devices.length} active
                    </p>
                    <p className="text-slate-300">
                      Port 161 binds every device to UDP :161 on the same host IP. Only one SNMP
                      agent can listen per IP:port at a time. Switch to{" "}
                      <span className="font-medium text-white">Multi-Port</span> (1161+) to run all{" "}
                      {devices.length} agents concurrently.
                    </p>
                  </div>
                </div>
                <span className="font-mono text-sky-300">
                  {isSinglePort161Mode ? "UDP 161" : "UDP 1161+"}
                </span>
              </div>
              <div className="grid grid-cols-2 rounded-lg border border-noc-border bg-noc-inset p-0.5 text-[11px]">
                <button
                  type="button"
                  disabled={switchingMode || isSinglePort161Mode}
                  onClick={() => handleSwitchPortMode("single_161")}
                  title={`Standard UDP 161 — 1 / ${devices.length} active device at a time on a single IP`}
                  className={`rounded-md py-1 font-medium transition ${
                    isSinglePort161Mode
                      ? "bg-sky-600 text-white"
                      : "text-slate-400 hover:text-slate-200 disabled:opacity-60"
                  }`}
                >
                  Port 161
                </button>
                <button
                  type="button"
                  disabled={switchingMode || !isSinglePort161Mode}
                  onClick={() => handleSwitchPortMode("multi_port")}
                  title="Custom UDP 1161+ — run multiple devices concurrently on 1 IP"
                  className={`rounded-md py-1 font-medium transition ${
                    !isSinglePort161Mode
                      ? "bg-sky-600 text-white"
                      : "text-slate-400 hover:text-slate-200 disabled:opacity-60"
                  }`}
                >
                  Multi-Port
                </button>
              </div>
            </div>
          )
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

      <nav className={`p-2.5 flex-1 text-sm space-y-4 ${compact ? "px-2" : "px-3"}`}>
        <div className="space-y-1">
          {!compact && (
            <div className="px-3 pb-1 text-[10px] font-semibold uppercase tracking-wider text-slate-500">
              Validation
            </div>
          )}
          {primaryNavItems.map((item) => renderNavItem(item, compact))}
        </div>

        <div className={`space-y-1 ${compact ? "pt-2 border-t border-noc-border" : ""}`}>
          {!compact && (
            <div className="px-3 pb-1 text-[10px] font-semibold uppercase tracking-wider text-slate-500">
              Optional / Advanced
            </div>
          )}
          {advancedNavItems.map((item) => renderNavItem(item, compact))}
        </div>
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
            {authRequired && authenticated && (
              <button
                type="button"
                onClick={handleSignOut}
                title="Lock Dashboard"
                className="flex h-8 w-8 items-center justify-center rounded-lg border border-noc-border bg-noc-inset text-slate-400 hover:text-white"
              >
                <LogOut className="w-3.5 h-3.5" />
              </button>
            )}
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
            {simMode === "hub" && (
              <div className="flex items-center justify-between text-slate-400">
                <span>Mode</span>
                <span className="font-mono text-slate-200">Docker Hub</span>
              </div>
            )}
            {authRequired && authenticated && (
              <button
                type="button"
                onClick={handleSignOut}
                className="mt-1 w-full flex items-center justify-center gap-1.5 rounded-lg border border-noc-borderStrong bg-noc-inset px-2.5 py-1.5 text-[11px] font-medium text-slate-300 hover:bg-noc-elevated hover:text-white transition"
              >
                <LogOut className="w-3.5 h-3.5" /> Lock Dashboard
              </button>
            )}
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
            <img
              src="/logo.png"
              alt="MV SNMP Simulator logo"
              className="h-6 w-6 shrink-0 object-contain"
            />
            <span className="font-bold text-sm text-white">MV SNMP Simulator</span>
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
      <main className="flex-1 min-w-0 py-4 sm:py-5 overflow-y-auto">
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
          <div className="noc-container space-y-5">
            {/* Top Page Header + Fleet Actions */}
            <div className="flex flex-wrap items-start justify-between gap-4">
              <div>
                <h2 className="text-xl font-bold tracking-tight text-white">
                  Multi-Device Fleet (Optional)
                </h2>
                <p className="text-xs text-slate-400 mt-0.5">
                  Manage all simulated profiles together, add custom instances, or switch between Standard Port 161 (1 active) and Multi-Port mode.
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                {simMode === "standalone" && devices.length > 0 && (
                  <div
                    className="inline-flex rounded-lg border border-noc-borderStrong bg-noc-surface p-0.5 text-xs"
                    title="Choose between standard UDP 161 (1 active device at a time) or concurrent custom ports (1161+)"
                  >
                    <button
                      type="button"
                      disabled={switchingMode || isSinglePort161Mode}
                      onClick={() => handleSwitchPortMode("single_161")}
                      className={`rounded-md px-2.5 py-1.5 font-medium transition ${
                        isSinglePort161Mode
                          ? "bg-sky-600 text-white"
                          : "text-slate-400 hover:text-slate-200 disabled:opacity-60"
                      }`}
                    >
                      Standard Port 161 (1 Active)
                    </button>
                    <button
                      type="button"
                      disabled={switchingMode || !isSinglePort161Mode}
                      onClick={() => handleSwitchPortMode("multi_port")}
                      className={`rounded-md px-2.5 py-1.5 font-medium transition ${
                        !isSinglePort161Mode
                          ? "bg-sky-600 text-white"
                          : "text-slate-400 hover:text-slate-200 disabled:opacity-60"
                      }`}
                    >
                      Multi-Port (1161+)
                    </button>
                  </div>
                )}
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
                {stoppedCount > 0 && !hasSharedPorts && (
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
                {simMode === "hub" ? (
                  <span className="rounded-lg border border-noc-border bg-noc-surface px-3 py-2 text-xs text-slate-400">
                    Docker Hub Mode · Manage via docker-compose.yml
                  </span>
                ) : (
                  <button
                    type="button"
                    onClick={openAddDeviceModal}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-sky-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-sky-500 shadow-sm transition"
                  >
                    <Plus className="w-4 h-4" /> Add Device
                  </button>
                )}
              </div>
            </div>

            {/* KPI Summary Strip */}
            {hasSharedPorts && (
              <div className="flex items-start gap-2.5 rounded-xl border border-sky-500/30 bg-sky-500/10 px-4 py-3 text-xs text-sky-200">
                <Info className="w-4 h-4 text-sky-400 shrink-0 mt-0.5" />
                <div className="leading-relaxed">
                  <span className="font-semibold text-white">
                    Single-IP Shared Port Mode (1 Active Device at a Time):
                  </span>{" "}
                  Only one SNMP agent can listen on the same IP and UDP port simultaneously. Click{" "}
                  <span className="font-semibold text-sky-300">Activate</span> on any stopped device
                  to automatically stop the current agent and switch the port over. Trigger a
                  rescan/rediscovery in your NMS after switching devices on the same IP.
                </div>
              </div>
            )}

            <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
              <div className="rounded-xl bg-noc-surface p-3.5">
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
                {isSinglePort161Mode && (
                  <p className="mt-1.5 text-[11px] leading-snug text-sky-300/85">
                    Port 161 single-active mode: 1 agent per IP at a time.
                  </p>
                )}
              </div>

              <div
                className={`rounded-xl p-3.5 ${
                  faultCount > 0
                    ? "border border-amber-500/40 bg-amber-950/15"
                    : "bg-noc-surface"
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
                className="text-left rounded-xl bg-noc-surface p-3.5 hover:bg-noc-elevated transition"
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
                className="text-left rounded-xl bg-noc-surface p-3.5 hover:bg-noc-elevated transition"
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
            <div className="rounded-xl bg-noc-surface p-3.5 space-y-3">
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
                            ? "bg-sky-600 text-white"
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
                    {simMode !== "hub" && (
                      <button
                        type="button"
                        onClick={openAddDeviceModal}
                        className="inline-flex items-center gap-1.5 rounded-lg bg-sky-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-sky-500"
                      >
                        <Plus className="w-4 h-4" /> Add Simulated Device
                      </button>
                    )}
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
                    portConflictHolder={!d.running ? findConflictHolder(d) : null}
                  />
                ))}
              </div>
            )}
          </div>
        )}

        {/* DEVICE WORKBENCH (PRIMARY HOME) */}
        {page === "device" && !loadingDevices && devices.length === 0 && (
          <div className="noc-container">
            <div className="max-w-3xl mx-auto rounded-xl border border-noc-border bg-noc-surface p-8 text-center space-y-3">
              <h2 className="text-base font-semibold text-white">No simulated devices configured</h2>
              <p className="text-xs text-slate-400">
                Add a simulated device to begin testing SNMP polling, OIDs, and traps.
              </p>
              {simMode !== "hub" && (
                <button
                  type="button"
                  onClick={openAddDeviceModal}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-sky-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-sky-500"
                >
                  <Plus className="w-4 h-4" /> Add Device
                </button>
              )}
            </div>
          </div>
        )}

        {page === "device" && (loadingDeviceDetail || (loadingDevices && !deviceDetail)) && !deviceDetail && (
          <div className="noc-container space-y-3.5 animate-pulse">
            <div className="h-11 w-72 rounded-xl bg-noc-surface border border-noc-border" />
            <div className="h-11 w-full rounded-xl bg-noc-surface border border-noc-border" />
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
              <div className="h-56 rounded-xl bg-noc-surface border border-noc-border" />
              <div className="h-56 rounded-xl bg-noc-surface border border-noc-border" />
            </div>
          </div>
        )}

        {page === "device" && liveDeviceDetail && (() => {
          const conflictHolder = !liveDeviceDetail.running
            ? findConflictHolder(liveDeviceDetail)
            : null;
          const displayEndpoint = `${resolveDisplayHost(liveDeviceDetail)}:${liveDeviceDetail.port}`;
          return (
          <div className="noc-container space-y-3.5">
            {/* Merged Device Switcher Header + Isolated Destructive Actions */}
            <DeviceHeader
              device={liveDeviceDetail}
              devices={devices}
              conflictHolder={conflictHolder}
              simMode={simMode}
              onSelectDevice={(targetId) =>
                navigate({
                  page: "device",
                  deviceId: targetId,
                  deviceTab,
                })
              }
              onToggleRun={async () => {
                await handleToggleRun(liveDeviceDetail);
                refreshDeviceDetail(liveDeviceDetail.id);
              }}
              onEdit={() => {
                setEditDev({
                  name: liveDeviceDetail.name,
                  bind_ip: liveDeviceDetail.bind_ip,
                  display_ip: liveDeviceDetail.display_ip,
                  port: liveDeviceDetail.port,
                  auto_start: liveDeviceDetail.auto_start ?? true,
                });
                setShowEditModal(true);
              }}
              onDelete={() => {
                requestConfirm(
                  {
                    title: `Delete "${liveDeviceDetail.name}"?`,
                    description: `This stops the UDP :${liveDeviceDetail.port} SNMP agent and permanently removes the device configuration.`,
                    confirmLabel: "Delete Agent",
                    variant: "danger",
                  },
                  async () => {
                    await api.deleteDevice(liveDeviceDetail.id);
                    notify(`Deleted ${liveDeviceDetail.name}`, "warning");
                    await refreshDevices();
                  }
                );
              }}
            />

            {/* Dismissible Single-IP Beginner Quick Start Guide */}
            {showQuickStart && simMode === "standalone" && (
              <div className="rounded-xl border border-sky-500/30 bg-sky-950/20 px-4 py-3 text-xs space-y-2.5">
                <div className="flex items-start justify-between gap-2">
                  <div className="flex items-center gap-2 font-semibold text-sky-200">
                    <Info className="w-4 h-4 text-sky-400 shrink-0" />
                    <span>Single-IP Quick Start</span>
                    <span className="rounded-full border border-sky-500/30 bg-sky-500/10 px-2 py-0.5 text-[10px] font-medium text-sky-300">
                      Beginner guide
                    </span>
                  </div>
                  <button
                    type="button"
                    onClick={dismissQuickStart}
                    aria-label="Dismiss quick start guide"
                    title="Hide guide"
                    className="rounded p-0.5 text-slate-400 hover:bg-white/5 hover:text-white transition"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-3 gap-2.5 text-[11px] leading-relaxed">
                  <div className="rounded-lg border border-noc-border/80 bg-noc-surface/80 p-2.5 space-y-1.5">
                    <div className="font-semibold text-slate-100">1. Choose device &amp; port</div>
                    <p className="text-slate-400">
                      {isSinglePort161Mode
                        ? "Port 161 mode active — switch devices anytime with the dropdown above."
                        : "Use Port 161 if your NMS expects standard UDP 161 (1 active device at a time on 1 IP)."}
                    </p>
                    {!isSinglePort161Mode && (
                      <button
                        type="button"
                        disabled={switchingMode}
                        onClick={() => handleSwitchPortMode("single_161")}
                        className="rounded-md bg-sky-600/25 border border-sky-500/40 px-2 py-0.5 font-medium text-sky-200 hover:bg-sky-600/40 transition disabled:opacity-50"
                      >
                        Switch to Port 161
                      </button>
                    )}
                  </div>

                  <div className="rounded-lg border border-noc-border/80 bg-noc-surface/80 p-2.5 space-y-1.5">
                    <div className="font-semibold text-slate-100">2. Point your NMS here</div>
                    <p className="text-slate-400">
                      Poll <code className="font-mono text-slate-200">{displayEndpoint}</code> with v2c{" "}
                      <code className="font-mono text-slate-200">public</code> or v3{" "}
                      <code className="font-mono text-slate-200">snmpadmin</code>.
                    </p>
                    <button
                      type="button"
                      onClick={() =>
                        copyDeviceText("qs:ep", displayEndpoint, `Copied endpoint ${displayEndpoint}`)
                      }
                      className="inline-flex items-center gap-1 rounded-md border border-noc-borderStrong bg-noc-inset px-2 py-0.5 font-mono text-slate-200 hover:border-sky-500/40 hover:text-sky-300 transition"
                    >
                      {copiedDeviceKey === "qs:ep" ? (
                        <Check className="w-3 h-3 text-emerald-400" />
                      ) : (
                        <Copy className="w-3 h-3 text-slate-400" />
                      )}
                      Copy {displayEndpoint}
                    </button>
                  </div>

                  <div className="rounded-lg border border-noc-border/80 bg-noc-surface/80 p-2.5 space-y-1.5">
                    <div className="font-semibold text-slate-100">3. Test faults &amp; traps</div>
                    <p className="text-slate-400">
                      Trigger alert/recovery scenarios or send test traps to your NMS receiver (Multi-IP is optional under Fleet).
                    </p>
                    <div className="flex flex-wrap gap-1.5">
                      <button
                        type="button"
                        onClick={() => selectDeviceTab("scenarios")}
                        className="rounded-md border border-amber-500/35 bg-amber-500/15 px-2 py-0.5 font-medium text-amber-200 hover:bg-amber-500/25 transition"
                      >
                        Fault Scenarios
                      </button>
                      <button
                        type="button"
                        onClick={() => navigate({ page: "traps" })}
                        className="rounded-md border border-noc-borderStrong bg-noc-inset px-2 py-0.5 font-medium text-slate-200 hover:border-sky-500/40 hover:text-sky-300 transition"
                      >
                        Trap Studio
                      </button>
                    </div>
                  </div>
                </div>
              </div>
            )}

            {!liveDeviceDetail.running && (
              <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-amber-500/35 bg-amber-500/10 px-4 py-3 text-xs text-amber-200">
                <div className="flex items-center gap-2">
                  <Info className="w-4 h-4 text-amber-400 shrink-0" />
                  <span>
                    {conflictHolder ? (
                      <>
                        <strong className="text-white">{conflictHolder.name}</strong> is currently
                        active on UDP :{liveDeviceDetail.port}. Only one device can listen on the
                        same IP and port at a time.
                      </>
                    ) : (
                      <>
                        This simulated device is stopped and not answering SNMP polls until started.
                      </>
                    )}
                  </span>
                </div>
                <button
                  type="button"
                  onClick={async () => {
                    await handleToggleRun(liveDeviceDetail);
                    refreshDeviceDetail(liveDeviceDetail.id);
                  }}
                  className="rounded-lg border border-amber-400/40 bg-amber-500/20 px-3 py-1 font-semibold text-amber-100 hover:bg-amber-500/30 transition"
                >
                  {conflictHolder
                    ? `Switch UDP :${liveDeviceDetail.port} to ${liveDeviceDetail.name}`
                    : "Start Agent Now"}
                </button>
              </div>
            )}

            {/* Slim 44px Device Telemetry Ribbon (WS-synced) */}
            <div className="h-11 flex items-center gap-2.5 overflow-x-auto rounded-xl bg-noc-surface px-3 text-xs">
              <div className="flex items-center gap-1.5 shrink-0">
                <button
                  type="button"
                  onClick={() =>
                    copyDeviceText(
                      "dev:ep",
                      displayEndpoint,
                      `Copied endpoint ${displayEndpoint}`
                    )
                  }
                  title="Copy UDP endpoint"
                  className="inline-flex items-center gap-1.5 rounded-md border border-noc-border bg-noc-code px-2 py-1 font-mono text-[11px] text-slate-200 hover:border-noc-borderStrong hover:text-white transition whitespace-nowrap"
                >
                  <span>UDP {displayEndpoint}</span>
                  {copiedDeviceKey === "dev:ep" ? (
                    <Check className="w-3 h-3 text-emerald-400" />
                  ) : (
                    <Copy className="w-3 h-3 text-slate-500" />
                  )}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    const meta = getSnmpCliCopyMeta("WALK");
                    const cmd = buildSnmpWalkCommand(liveDeviceDetail);
                    copyDeviceText(
                      "dev:cli",
                      cmd,
                      formatCliCopyToast(`${meta.toast} for ${liveDeviceDetail.name}`, cmd)
                    );
                  }}
                  title={getSnmpCliCopyMeta("WALK").tooltip}
                  className="inline-flex items-center gap-1 rounded-md border border-noc-border bg-noc-inset px-2 py-1 text-[11px] font-medium text-slate-300 hover:border-sky-500/40 hover:text-sky-300 transition whitespace-nowrap"
                >
                  {copiedDeviceKey === "dev:cli" ? (
                    <Check className="w-3 h-3 text-emerald-400" />
                  ) : (
                    <Terminal className="w-3 h-3" />
                  )}
                  {getSnmpCliCopyMeta("WALK").label}
                </button>
              </div>

              <div className="h-5 w-px bg-noc-border shrink-0" aria-hidden="true" />

              <div className="flex items-center gap-3 font-mono tabular-nums text-[11px] text-slate-400 shrink-0 whitespace-nowrap">
                <span className="inline-flex items-center gap-1">
                  <Activity className="w-3.5 h-3.5 text-sky-400" />
                  <strong className="text-slate-200">{liveDeviceDetail.poll_count}</strong> polls
                </span>
                <span className="inline-flex items-center gap-1">
                  <Radio className="w-3.5 h-3.5 text-amber-400" />
                  <strong className="text-slate-200">{liveDeviceDetail.trap_count}</strong> traps
                </span>
                {liveDeviceDetail.active_scenarios.length > 0 && (
                  <span className="inline-flex items-center gap-1 rounded-full border border-amber-500/35 bg-amber-500/15 px-2 py-0.5 font-sans text-[10px] font-semibold text-amber-300">
                    <AlertTriangle className="w-3 h-3" />
                    {liveDeviceDetail.active_scenarios.length} fault
                    {liveDeviceDetail.active_scenarios.length === 1 ? "" : "s"}
                  </span>
                )}
              </div>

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

                return (
                  <React.Fragment key={k}>
                    <div className="h-5 w-px bg-noc-border shrink-0" aria-hidden="true" />
                    <div
                      className="flex items-center gap-1.5 shrink-0 whitespace-nowrap"
                      title={
                        /^\d+\/\d+$/.test(String(m.raw))
                          ? `${m.label}: ${m.display} (counts table status rows independently of scalar metrics)`
                          : `${m.label}: ${m.display}`
                      }
                    >
                      <span className="text-[11px] text-slate-400">{m.label}:</span>
                      {sem.hasStatusDot && (
                        <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${dotColor}`} />
                      )}
                      <span className={`text-xs font-semibold font-mono tabular-nums ${valueColor}`}>
                        {m.display}
                      </span>
                    </div>
                  </React.Fragment>
                );
              })}
            </div>

            {/* Sub-tabs */}
            <div
              role="tablist"
              aria-label="Device studio sections"
              className="flex flex-wrap gap-2 border-b border-noc-border pb-2.5 text-xs"
            >
              {[
                { id: "oids", label: `OIDs & Poll Test (${deviceOids.length})`, icon: ListTree },
                { id: "controls", label: "Quick Controls", icon: Sliders },
                {
                  id: "scenarios",
                  label:
                    deviceScenarios.filter((s) => s.active || s.flapping).length > 0
                      ? `Fault Scenarios & Chaos (${
                          deviceScenarios.filter((s) => s.active || s.flapping).length
                        } active)`
                      : "Fault Scenarios & Chaos",
                  icon: Flame,
                },
                { id: "credentials", label: "SNMP Credentials", icon: KeyRound },
              ].map((t) => {
                const Icon = t.icon;
                return (
                  <button
                    key={t.id}
                    type="button"
                    role="tab"
                    aria-selected={deviceTab === t.id}
                    onClick={() => selectDeviceTab(t.id as DeviceTab)}
                    className={`flex items-center gap-1.5 rounded-lg border px-3.5 py-2 font-semibold transition ${
                      deviceTab === t.id
                        ? "border-sky-400/60 bg-sky-600 text-white"
                        : "border-transparent bg-noc-surface text-slate-400 hover:bg-noc-elevated hover:text-slate-200"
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
                key={liveDeviceDetail.id}
                device={liveDeviceDetail}
                oids={deviceOids}
                onUpdateControl={async (ctrlId, val, emitTrap) => {
                  const updated = await api.updateControl(liveDeviceDetail.id, ctrlId, {
                    value: val,
                    pin: true,
                    emit_trap: emitTrap,
                  });
                  setDeviceDetail(updated);
                  setDevices((prev) =>
                    prev.map((d) =>
                      d.id === updated.id
                        ? {
                            ...d,
                            running: updated.running,
                            metrics: updated.metrics,
                            poll_count: updated.poll_count,
                            trap_count: updated.trap_count,
                            active_scenarios: updated.active_scenarios,
                            oid_count: updated.oid_count,
                            chaos: updated.chaos ?? d.chaos,
                          }
                        : d
                    )
                  );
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
                chaos={liveDeviceDetail.chaos}
                thresholds={deviceThresholds}
                oids={deviceOids}
                traps={deviceTraps}
                onTrigger={async (scId, opts) => {
                  const res = await api.triggerScenario(liveDeviceDetail.id, scId, opts);
                  const modeNote = opts.flap_interval_sec
                    ? ` (flapping every ${opts.flap_interval_sec}s${
                        opts.duration_sec ? ` for ${opts.duration_sec}s` : ""
                      })`
                    : opts.duration_sec
                    ? ` (auto-recover in ${opts.duration_sec}s)`
                    : "";
                  notify(
                    `Injected fault '${scId}'${modeNote} — ${res.traps_sent.length} trap(s) dispatched`,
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
                onUpdateChaos={async (payload: DeviceChaosUpdate) => {
                  const updated = await api.updateChaos(liveDeviceDetail.id, payload);
                  setDeviceDetail(updated);
                  notify(
                    updated.chaos?.blackhole
                      ? `Blackhole ENABLED on ${liveDeviceDetail.name} (silent UDP drop)`
                      : `Updated network chaos on ${liveDeviceDetail.name}`,
                    updated.chaos?.blackhole ? "warning" : "success"
                  );
                }}
                onUpsertThreshold={async (payload: ThresholdRuleUpsertRequest) => {
                  await api.upsertThreshold(liveDeviceDetail.id, payload);
                  notify(`Saved threshold rule '${payload.name}'`, "success");
                  await refreshDeviceDetail(liveDeviceDetail.id);
                }}
                onDeleteThreshold={async (ruleId: string) => {
                  requestConfirm(
                    {
                      title: "Delete threshold rule?",
                      description:
                        "This rule will stop monitoring OID breaches and auto-firing traps.",
                      confirmLabel: "Delete Rule",
                      variant: "danger",
                    },
                    async () => {
                      await api.deleteThreshold(liveDeviceDetail.id, ruleId);
                      notify("Deleted threshold rule", "warning");
                      await refreshDeviceDetail(liveDeviceDetail.id);
                    }
                  );
                }}
              />
            )}

            {deviceTab === "oids" && (
              <OidBrowser
                key={liveDeviceDetail.id}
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
                key={liveDeviceDetail.id}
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
          );
        })()}

        {/* TRAP STUDIO */}
        {page === "traps" && (
          <div className="noc-container">
            <h2 className="text-xl font-bold text-white mb-4">SNMP Trap &amp; Inform Studio</h2>
            <TrapStudio
              devices={devices}
              activeDeviceId={selectedDeviceId}
              trapLogs={trapLogs}
              onRefreshLogs={refreshLogs}
              onNotify={notify}
              onRequestConfirm={requestConfirm}
            />
          </div>
        )}

        {/* LIVE POLL MONITOR */}
        {page === "monitor" && (
          <div className="noc-container">
            <h2 className="text-xl font-bold text-white mb-4">Live SNMP Polling Monitor</h2>
            <PollMonitor devices={devices} pollLogs={pollLogs} onRefresh={refreshLogs} />
          </div>
        )}

        {/* YAML PROFILES */}
        {page === "profiles" && (
          <div className="noc-container scroll-mt-4">
            <h2 className="text-xl font-bold text-white mb-3">YAML Device Profiles</h2>
            <ProfileEditor
              devices={devices}
              onNotify={notify}
              onProfilesChanged={refreshProfiles}
              onRequestConfirm={requestConfirm}
            />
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

      {/* Edit Device Modal */}
      {showEditModal && deviceDetail && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 backdrop-blur-[2px] p-4"
          onClick={() => !savingEditDevice && setShowEditModal(false)}
        >
          <form
            role="dialog"
            aria-modal="true"
            aria-labelledby="edit-device-title"
            onClick={(e) => e.stopPropagation()}
            onSubmit={handleUpdateDevice}
            className="animate-fade-scale-in w-full max-w-md rounded-xl border border-noc-borderStrong bg-noc-surface p-5 shadow-2xl space-y-4"
          >
            <div className="flex items-center justify-between">
              <h3 id="edit-device-title" className="text-base font-bold text-white">
                Edit Device ({deviceDetail.id})
              </h3>
              <button
                type="button"
                disabled={savingEditDevice}
                onClick={() => setShowEditModal(false)}
                aria-label="Close modal"
                className="rounded-md p-1 text-slate-400 hover:bg-white/5 hover:text-white transition"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="space-y-3 text-xs">
              <div>
                <label className="text-slate-300 font-medium">Display Name</label>
                <input
                  required
                  autoFocus
                  value={editDev.name}
                  onChange={(e) => setEditDev({ ...editDev, name: e.target.value })}
                  className="mt-1 w-full rounded-lg border border-noc-borderStrong bg-noc-inset px-3 py-2 text-slate-100"
                />
              </div>
              <div className="grid grid-cols-2 gap-2.5">
                <div>
                  <label className="text-slate-300 font-medium">
                    Bind IP{" "}
                    {simMode === "hub" && (
                      <span className="text-[10px] text-slate-500">(Docker)</span>
                    )}
                  </label>
                  <input
                    required
                    disabled={simMode === "hub"}
                    value={editDev.bind_ip}
                    onChange={(e) => setEditDev({ ...editDev, bind_ip: e.target.value })}
                    className="mt-1 w-full rounded-lg border border-noc-borderStrong bg-noc-inset px-3 py-2 font-mono text-slate-100 disabled:opacity-50"
                  />
                </div>
                <div>
                  <label className="text-slate-300 font-medium">Display IP</label>
                  <input
                    required
                    value={editDev.display_ip}
                    onChange={(e) => setEditDev({ ...editDev, display_ip: e.target.value })}
                    className="mt-1 w-full rounded-lg border border-noc-borderStrong bg-noc-inset px-3 py-2 font-mono text-slate-100"
                  />
                </div>
              </div>
              <div>
                <label className="text-slate-300 font-medium">
                  UDP Listening Port{" "}
                  {simMode === "hub" && (
                    <span className="text-[10px] text-slate-500">(Container-managed)</span>
                  )}
                </label>
                <input
                  type="number"
                  min={1}
                  max={65535}
                  required
                  disabled={simMode === "hub"}
                  value={editDev.port}
                  onChange={(e) => setEditDev({ ...editDev, port: Number(e.target.value) })}
                  className="mt-1 w-full rounded-lg border border-noc-borderStrong bg-noc-inset px-3 py-2 font-mono text-slate-100 disabled:opacity-50"
                />
              </div>
              <label className="flex items-center gap-2 text-slate-300 pt-1 cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={editDev.auto_start}
                  onChange={(e) => setEditDev({ ...editDev, auto_start: e.target.checked })}
                  className="rounded border-slate-600 bg-slate-800 text-sky-500"
                />
                Auto-start SNMP agent on server startup
              </label>
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                disabled={savingEditDevice}
                onClick={() => setShowEditModal(false)}
                className="rounded-lg border border-noc-borderStrong bg-noc-inset px-3.5 py-2 text-xs font-medium text-slate-300 hover:bg-noc-elevated hover:text-white transition"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={savingEditDevice}
                className="rounded-lg bg-sky-600 px-4 py-2 text-xs font-semibold text-white hover:bg-sky-500 transition disabled:opacity-50"
              >
                {savingEditDevice ? "Saving..." : "Save Changes"}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Admin Token Unlock Modal */}
      {authRequired && !authenticated && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 backdrop-blur-sm p-4">
          <form
            role="dialog"
            aria-modal="true"
            aria-labelledby="auth-modal-title"
            onSubmit={handleUnlock}
            className="animate-fade-scale-in w-full max-w-sm rounded-xl border border-noc-borderStrong bg-noc-surface p-6 space-y-4 shadow-2xl"
          >
            <div className="flex items-center gap-2.5">
              <div className="h-9 w-9 shrink-0 rounded-lg bg-sky-500/20 border border-sky-500/40 flex items-center justify-center">
                <Lock className="w-4 h-4 text-sky-400" />
              </div>
              <div>
                <h3 id="auth-modal-title" className="text-base font-bold text-white">
                  Admin Authentication Required
                </h3>
                <p className="text-xs text-slate-400">
                  Enter your SIM_ADMIN_TOKEN to unlock the dashboard.
                </p>
              </div>
            </div>
            {authError && (
              <div className="rounded-lg border border-rose-500/40 bg-rose-950/30 px-3 py-2 text-xs text-rose-300">
                {authError}
              </div>
            )}
            <div>
              <label className="text-xs text-slate-400">Admin API Token</label>
              <input
                type="password"
                required
                autoFocus
                value={tokenInput}
                onChange={(e) => setTokenInput(e.target.value)}
                placeholder="Paste SIM_ADMIN_TOKEN..."
                className="mt-1 w-full rounded-lg border border-noc-borderStrong bg-noc-inset px-3 py-2 font-mono text-xs text-slate-100"
              />
            </div>
            <button
              type="submit"
              className="w-full rounded-lg bg-sky-600 px-4 py-2 text-xs font-semibold text-white hover:bg-sky-500 transition"
            >
              Unlock Control Plane
            </button>
          </form>
        </div>
      )}
    </div>
  );
}
