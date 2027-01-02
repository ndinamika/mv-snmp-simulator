import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Plus } from "lucide-react";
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
import { TopNav, type TopSection } from "./components/TopNav";
import { DeviceRail } from "./components/DeviceRail";
import { FleetOverview } from "./components/FleetOverview";
import { DeviceWorkspace, type DeviceTab } from "./components/DeviceWorkspace";
import {
  AddDeviceModal,
  AuthUnlockModal,
  EditDeviceModal,
  QuickStartModal,
} from "./components/DeviceModals";
import { CommandPalette } from "./components/CommandPalette";
import { TrapStudio } from "./components/TrapStudio";
import { PollMonitor } from "./components/PollMonitor";
import { ProfileEditor } from "./components/ProfileEditor";
import { SettingsPage } from "./components/SettingsPage";
import {
  inferToastVariant,
  ToastStack,
  type ToastItem,
  type ToastVariant,
} from "./components/ToastStack";
import { ConfirmDialog, type ConfirmDialogOptions } from "./components/ConfirmDialog";
import { resolveDisplayHost } from "./utils/snmpCli";
import { isRealSnmpError, makePollEventId } from "./utils/pollEvents";
import {
  buildHashRoute,
  endpointsConflict,
  parseHashRoute,
  type Page,
  type RouteState,
} from "./utils/routing";
import {
  applyColorScheme,
  COLOR_SCHEMES,
  getStoredColorScheme,
  type ColorSchemeId,
} from "./utils/themes";
import {
  getStoredOidRefreshMs,
  setStoredOidRefreshMs,
  type OidRefreshIntervalMs,
} from "./utils/preferences";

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
  const [railCollapsed, setRailCollapsed] = useState<boolean>(() => {
    try {
      return localStorage.getItem("netsim.railCollapsed") === "true";
    } catch {
      return false;
    }
  });
  const [mobileRailOpen, setMobileRailOpen] = useState(false);
  const [commandPaletteOpen, setCommandPaletteOpen] = useState(false);
  const [quickStartOpen, setQuickStartOpen] = useState(false);
  const [quickStartDismissed, setQuickStartDismissed] = useState<boolean>(() => {
    try {
      return localStorage.getItem("netsim.quickStartDismissed") === "true";
    } catch {
      return false;
    }
  });
  const [clearBadgeOnView, setClearBadgeOnView] = useState<boolean>(() => {
    try {
      const saved = localStorage.getItem("netsim.clearPollBadgeOnView");
      return saved === null ? true : saved === "true";
    } catch {
      return true;
    }
  });
  const [seenErrorIds, setSeenErrorIds] = useState<Set<string>>(() => new Set());
  const [colorScheme, setColorScheme] = useState<ColorSchemeId>(getStoredColorScheme);
  const [oidRefreshMs, setOidRefreshMs] = useState<OidRefreshIntervalMs>(getStoredOidRefreshMs);

  useEffect(() => {
    applyColorScheme(colorScheme);
  }, [colorScheme]);

  // Admin auth & runtime mode
  const [simMode, setSimMode] = useState<string>("standalone");
  const [switchingMode, setSwitchingMode] = useState(false);
  const [authRequired, setAuthRequired] = useState(false);
  const [authenticated, setAuthenticated] = useState(true);
  const [authError, setAuthError] = useState<string | null>(null);
  const [authEpoch, setAuthEpoch] = useState(0);

  // Fleet & backend data
  const [devices, setDevices] = useState<DeviceSummary[]>([]);
  const [loadingDevices, setLoadingDevices] = useState(true);
  const [profiles, setProfiles] = useState<ProfileSummary[]>([]);
  const [wsStatus, setWsStatus] = useState<WsStatus>("connecting");
  const wsHandleRef = useRef<WsConnectionHandle | null>(null);
  const [bulkBusy, setBulkBusy] = useState<string | null>(null);

  // Toasts & confirmations
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const [confirmState, setConfirmState] = useState<{
    options: ConfirmDialogOptions;
    action: () => Promise<void>;
  } | null>(null);
  const [confirmBusy, setConfirmBusy] = useState(false);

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

  // Modals
  const [showAddModal, setShowAddModal] = useState(false);
  const [creatingDevice, setCreatingDevice] = useState(false);
  const [showEditModal, setShowEditModal] = useState(false);
  const [savingEditDevice, setSavingEditDevice] = useState(false);

  const dismissToast = useCallback((id: string) => {
    setToasts((prev) => prev.filter((t) => t.id !== id));
  }, []);

  const notify = useCallback((message: string, variant?: ToastVariant) => {
    const id = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    const resolvedVariant = variant ?? inferToastVariant(message);
    setToasts((prev) => [...prev.slice(-3), { id, message, variant: resolvedVariant }]);
    setTimeout(
      () => {
        setToasts((prev) => prev.filter((t) => t.id !== id));
      },
      resolvedVariant === "error" ? 5000 : 3500
    );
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

  const toggleRailCollapsed = () => {
    setRailCollapsed((prev) => {
      const next = !prev;
      try {
        localStorage.setItem("netsim.railCollapsed", String(next));
      } catch {
        // ignore storage errors
      }
      return next;
    });
  };

  const dismissQuickStart = useCallback(() => {
    setQuickStartDismissed(true);
    try {
      localStorage.setItem("netsim.quickStartDismissed", "true");
    } catch {
      // ignore storage errors
    }
  }, []);

  const resetQuickStart = useCallback(() => {
    setQuickStartDismissed(false);
    try {
      localStorage.removeItem("netsim.quickStartDismissed");
    } catch {
      // ignore storage errors
    }
    notify("Restored Quick Start banner on Fleet Overview", "info");
  }, [notify]);

  const handleChangeOidRefreshMs = useCallback(
    (ms: OidRefreshIntervalMs) => {
      setOidRefreshMs(ms);
      setStoredOidRefreshMs(ms);
      notify(
        ms === 0 ? "Disabled automatic OID refresh" : `Set OID auto-refresh to every ${ms / 1000}s`,
        "info"
      );
    },
    [notify]
  );

  const toggleClearBadgeOnView = useCallback((next: boolean) => {
    setClearBadgeOnView(next);
    try {
      localStorage.setItem("netsim.clearPollBadgeOnView", String(next));
    } catch {
      // ignore storage errors
    }
  }, []);

  const markPollErrorsSeen = useCallback(() => {
    setSeenErrorIds((prev) => {
      const next = new Set(prev);
      for (const p of pollLogs) {
        if (p.status === "error") {
          next.add(makePollEventId(p));
        }
      }
      return next;
    });
  }, [pollLogs]);

  const handleSelectColorScheme = useCallback(
    (scheme: ColorSchemeId) => {
      setColorScheme(scheme);
      const option = COLOR_SCHEMES.find((s) => s.id === scheme);
      if (option) {
        notify(`Switched color scheme to ${option.name}`, "info");
      }
    },
    [notify]
  );

  // Global Ctrl+K / Cmd+K shortcut for Command Palette
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setCommandPaletteOpen((open) => !open);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  // Hash navigation
  const navigate = useCallback((next: Partial<RouteState> & { page: Page }) => {
    const resolvedDeviceId =
      next.page === "device"
        ? next.deviceId ?? selectedDeviceIdRef.current ?? null
        : selectedDeviceIdRef.current;
    const target: RouteState = {
      page: next.page,
      deviceId: next.page === "device" ? resolvedDeviceId : null,
      deviceTab: next.deviceTab ?? "controls",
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
    setMobileRailOpen(false);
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

  // Main data load + WebSocket stream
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
          const ev = msg.data as PollEvent;
          setPollLogs((prev) => [ev, ...prev].slice(0, 200));
          if (ev.device_id) {
            setDevices((prev) =>
              prev.map((d) =>
                d.id === ev.device_id ? { ...d, poll_count: d.poll_count + 1 } : d
              )
            );
          }
        } else if (msg.type === "trap" && msg.data) {
          const entry = msg.data as TrapLogEntry;
          setTrapLogs((prev) => [entry, ...prev].slice(0, 200));
          if (entry.direction === "outbound" && entry.device_id) {
            setDevices((prev) =>
              prev.map((d) =>
                d.id === entry.device_id ? { ...d, trap_count: d.trap_count + 1 } : d
              )
            );
          }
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

  // Keep Fleet Overview counters fresh when switching back to dashboard
  useEffect(() => {
    if (!authenticated || page !== "dashboard") return;
    refreshDevices().catch(() => {});
    refreshLogs().catch(() => {});
  }, [authenticated, page, refreshDevices, refreshLogs]);

  // Auto-acknowledge poll error badge when viewing Live Traffic (if enabled)
  useEffect(() => {
    if (page !== "monitor" || !clearBadgeOnView) return;
    setSeenErrorIds((prev) => {
      let changed = false;
      const next = new Set(prev);
      for (const p of pollLogs) {
        if (p.status === "error") {
          const id = makePollEventId(p);
          if (!next.has(id)) {
            next.add(id);
            changed = true;
          }
        }
      }
      return changed ? next : prev;
    });
  }, [page, clearBadgeOnView, pollLogs]);

  // Fallback REST polling if WebSocket is unavailable (e.g. behind a non-WS reverse proxy)
  useEffect(() => {
    if (!authenticated || wsStatus === "connected") return;
    const id = window.setInterval(() => {
      if (document.hidden) return;
      refreshDevices().catch(() => {});
      refreshLogs().catch(() => {});
    }, 5000);
    return () => window.clearInterval(id);
  }, [authenticated, wsStatus, refreshDevices, refreshLogs]);

  // Periodically refresh open device OIDs while telemetry is live
  useEffect(() => {
    if (!authenticated || page !== "device" || !selectedDeviceId || oidRefreshMs <= 0) return;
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
    }, oidRefreshMs);
    return () => window.clearInterval(id);
  }, [authenticated, page, selectedDeviceId, deviceTab, oidRefreshMs]);

  const handleUnlock = async (token: string) => {
    setAuthError(null);
    setAdminToken(token);
    try {
      const st = await api.authStatus();
      if (st.authenticated) {
        setAuthenticated(true);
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

  const findConflictHolder = useCallback(
    (target: DeviceSummary): DeviceSummary | null =>
      devices.find(
        (other) => other.id !== target.id && other.running && endpointsConflict(target, other)
      ) || null,
    [devices]
  );

  const isSinglePort161Mode = useMemo(
    () =>
      devices.length > 0 &&
      devices.every((d) => d.port === 161) &&
      (devices.length === 1 ||
        devices.some((a, i) => devices.some((b, j) => i < j && endpointsConflict(a, b)))),
    [devices]
  );

  const hasSharedPorts = useMemo(
    () => devices.some((a, i) => devices.some((b, j) => i < j && endpointsConflict(a, b))),
    [devices]
  );

  const handleSwitchPortMode = async (mode: "single_161" | "multi_port", basePort?: number) => {
    setSwitchingMode(true);
    try {
      const updated = await api.setPortMode({
        mode,
        active_device_id:
          mode === "single_161" ? selectedDeviceIdRef.current || undefined : undefined,
        ...(mode === "multi_port" && basePort ? { base_port: basePort } : {}),
      });
      setDevices(updated);
      if (selectedDeviceIdRef.current) {
        await refreshDeviceDetail(selectedDeviceIdRef.current);
      }
      if (mode === "single_161") {
        const active = updated.find((d) => d.running);
        notify(
          active
            ? `Switched to Port 161 (${active.name} active)`
            : "Switched to Standard Port 161 mode",
          "success"
        );
      } else {
        notify(
          `Switched to Multi-Port mode (${basePort ?? 1161}+) — all agents online`,
          "success"
        );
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
      notify(
        failed === 0
          ? `Started ${ok} SNMP agent${ok === 1 ? "" : "s"}`
          : `Started ${ok}, failed ${failed} agent(s)`,
        failed === 0 ? "success" : "warning"
      );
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
          notify(
            `Stopped ${running.length} SNMP agent${running.length === 1 ? "" : "s"}`,
            "warning"
          );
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
        description: `Clears active fault scenarios across ${faulted.length} device${
          faulted.length === 1 ? "" : "s"
        } and emits recovery traps.`,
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
          notify(
            `Recovered ${totalFaults} fault scenario${totalFaults === 1 ? "" : "s"}`,
            "success"
          );
          await refreshDevices();
          if (selectedDeviceIdRef.current) {
            await refreshDeviceDetail(selectedDeviceIdRef.current);
          }
        } finally {
          setBulkBusy(null);
        }
      }
    );
  };

  const handleCreateDevice = async (data: {
    id: string;
    name: string;
    profile: string;
    port: number;
  }) => {
    setCreatingDevice(true);
    try {
      const targetPort = Number(data.port);
      const portBusy = devices.some(
        (d) => d.running && d.port === targetPort && (d.bind_ip === "0.0.0.0" || !d.bind_ip)
      );
      const created = await api.createDevice({
        id: data.id.trim(),
        name: data.name.trim() || data.id.trim(),
        profile: data.profile,
        port: targetPort,
        auto_start: !portBusy,
      });
      setShowAddModal(false);
      notify(
        portBusy
          ? `Created ${created.name} (stopped on shared :${created.port} — click Activate to switch)`
          : `Created & started ${created.name} on UDP :${created.port}`,
        "success"
      );
      await refreshDevices();
      navigate({ page: "device", deviceId: created.id, deviceTab: "controls" });
    } catch (err) {
      notify(`Create failed: ${(err as Error).message}`, "error");
    } finally {
      setCreatingDevice(false);
    }
  };

  const handleUpdateDevice = async (data: {
    name: string;
    bind_ip: string;
    display_ip: string;
    port: number;
    auto_start: boolean;
  }) => {
    if (!deviceDetail) return;
    setSavingEditDevice(true);
    try {
      const payload =
        simMode === "hub"
          ? { name: data.name.trim(), display_ip: data.display_ip.trim(), auto_start: data.auto_start }
          : {
              name: data.name.trim(),
              bind_ip: data.bind_ip.trim(),
              display_ip: data.display_ip.trim(),
              port: Number(data.port),
              auto_start: data.auto_start,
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

  const runningCount = devices.filter((d) => d.running).length;
  const faultCount = devices.reduce((acc, d) => acc + d.active_scenarios.length, 0);

  const unseenPollErrors = useMemo(
    () => pollLogs.filter((p) => p.status === "error" && !seenErrorIds.has(makePollEventId(p))),
    [pollLogs, seenErrorIds]
  );
  const unseenRealErrorCount = useMemo(
    () => unseenPollErrors.filter(isRealSnmpError).length,
    [unseenPollErrors]
  );
  const pollErrorCount = unseenPollErrors.length;
  const pollErrorTone: "rose" | "amber" = unseenRealErrorCount > 0 ? "rose" : "amber";
  const pollErrorTooltip = useMemo(() => {
    if (pollErrorCount === 0) return undefined;
    const authOrChaos = pollErrorCount - unseenRealErrorCount;
    if (unseenRealErrorCount > 0 && authOrChaos > 0) {
      return `${unseenRealErrorCount} SNMP error(s), ${authOrChaos} auth/chaos event(s)`;
    }
    if (unseenRealErrorCount > 0) {
      return `${unseenRealErrorCount} unseen SNMP error(s)`;
    }
    return `${authOrChaos} unseen auth/access or chaos test event(s)`;
  }, [pollErrorCount, unseenRealErrorCount]);

  const totalPolls = useMemo(() => {
    const deviceSum = devices.reduce((acc, d) => acc + d.poll_count, 0);
    return Math.max(deviceSum, pollLogs.length);
  }, [devices, pollLogs.length]);

  const totalTraps = useMemo(() => {
    const deviceSum = devices.reduce((acc, d) => acc + d.trap_count, 0);
    const outboundLogged = trapLogs.filter((t) => t.direction === "outbound").length;
    return Math.max(deviceSum, outboundLogged);
  }, [devices, trapLogs]);

  const isDevicesSection = page === "dashboard" || page === "device";
  const topSection: TopSection = isDevicesSection ? "devices" : page;

  const handleSelectTopSection = (section: TopSection) => {
    if (section === "devices") {
      if (isDevicesSection) {
        navigate({ page: "dashboard" });
      } else {
        navigate({
          page: selectedDeviceId ? "device" : "dashboard",
          deviceId: selectedDeviceId,
          deviceTab,
        });
      }
    } else {
      navigate({ page: section });
    }
  };

  const nextAvailablePort = useMemo(() => {
    if (isSinglePort161Mode) return 161;
    return devices.reduce((m, d) => Math.max(m, d.port), 1160) + 1;
  }, [devices, isSinglePort161Mode]);

  const sampleEndpoint = useMemo(() => {
    const dev = liveDeviceDetail ?? devices.find((d) => d.running) ?? devices[0];
    return dev ? `${resolveDisplayHost(dev)}:${dev.port}` : "127.0.0.1:1161";
  }, [liveDeviceDetail, devices]);

  return (
    <div className="min-h-screen flex flex-col bg-noc-bg text-slate-100">
      <TopNav
        activeSection={topSection}
        onSelectSection={handleSelectTopSection}
        wsStatus={wsStatus}
        onReconnectWs={() => wsHandleRef.current?.reconnect()}
        simMode={simMode}
        deviceCount={devices.length}
        runningCount={runningCount}
        faultCount={faultCount}
        pollErrorCount={pollErrorCount}
        pollErrorTone={pollErrorTone}
        pollErrorTooltip={pollErrorTooltip}
        isSinglePort161Mode={isSinglePort161Mode}
        switchingMode={switchingMode}
        onSwitchPortMode={handleSwitchPortMode}
        authRequired={authRequired}
        authenticated={authenticated}
        onSignOut={handleSignOut}
        onOpenCommandPalette={() => setCommandPaletteOpen(true)}
        onOpenQuickStart={() => setQuickStartOpen(true)}
        colorScheme={colorScheme}
        onSelectColorScheme={handleSelectColorScheme}
        showMobileDeviceDrawerToggle={isDevicesSection}
        onOpenMobileDeviceDrawer={() => setMobileRailOpen(true)}
      />

      <div className="flex flex-1 min-h-0">
        {isDevicesSection && (
          <DeviceRail
            devices={devices}
            loading={loadingDevices}
            view={page === "dashboard" ? "fleet" : "device"}
            selectedDeviceId={selectedDeviceId}
            simMode={simMode}
            collapsed={railCollapsed}
            mobileOpen={mobileRailOpen}
            onToggleCollapse={toggleRailCollapsed}
            onCloseMobile={() => setMobileRailOpen(false)}
            onSelectFleet={() => navigate({ page: "dashboard" })}
            onSelectDevice={(id) => navigate({ page: "device", deviceId: id, deviceTab })}
            onAddDevice={() => setShowAddModal(true)}
          />
        )}

        <main className="flex-1 min-w-0 py-3.5 overflow-y-auto">
          <ToastStack toasts={toasts} onDismiss={dismissToast} />

          <ConfirmDialog
            open={confirmState !== null}
            options={confirmState?.options ?? null}
            busy={confirmBusy}
            onConfirm={handleConfirmExecute}
            onCancel={() => !confirmBusy && setConfirmState(null)}
          />

          {/* FLEET OVERVIEW */}
          {page === "dashboard" && (
            <FleetOverview
              devices={devices}
              loading={loadingDevices}
              simMode={simMode}
              hasSharedPorts={hasSharedPorts}
              isSinglePort161Mode={isSinglePort161Mode}
              totalPolls={totalPolls}
              totalTraps={totalTraps}
              pollErrorCount={pollErrorCount}
              pollRealErrorCount={unseenRealErrorCount}
              sampleEndpoint={sampleEndpoint}
              quickStartDismissed={quickStartDismissed}
              onDismissQuickStart={dismissQuickStart}
              onOpenQuickStart={() => setQuickStartOpen(true)}
              bulkBusy={bulkBusy}
              findConflictHolder={findConflictHolder}
              onSelectDevice={(id) => navigate({ page: "device", deviceId: id, deviceTab })}
              onToggleRun={handleToggleRun}
              onAddDevice={() => setShowAddModal(true)}
              onBulkStartAll={handleBulkStartAll}
              onBulkStopAll={handleBulkStopAll}
              onRecoverAllFaults={handleRecoverAllFaults}
              onOpenMonitor={() => navigate({ page: "monitor" })}
              onOpenTraps={() => navigate({ page: "traps" })}
              onNotify={(m) => notify(m, "success")}
            />
          )}

          {/* DEVICE WORKSPACE */}
          {page === "device" && !loadingDevices && devices.length === 0 && (
            <div className="noc-container">
              <div className="max-w-xl mx-auto noc-card p-8 text-center space-y-3">
                <h1 className="text-base font-semibold text-white">
                  No simulated devices configured
                </h1>
                <p className="text-xs text-slate-400">
                  Add a simulated device to begin testing SNMP polling, OIDs, and traps.
                </p>
                {simMode !== "hub" && (
                  <button
                    type="button"
                    onClick={() => setShowAddModal(true)}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-sky-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-sky-500"
                  >
                    <Plus className="w-4 h-4" /> Add Device
                  </button>
                )}
              </div>
            </div>
          )}

          {page === "device" &&
            (loadingDeviceDetail || (loadingDevices && !deviceDetail)) &&
            !deviceDetail && (
              <div className="noc-container space-y-4 animate-pulse">
                <div className="h-28 rounded-xl bg-noc-surface border border-noc-border" />
                <div className="h-10 w-80 rounded-lg bg-noc-surface border border-noc-border" />
                <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
                  <div className="h-56 rounded-xl bg-noc-surface border border-noc-border" />
                  <div className="h-56 rounded-xl bg-noc-surface border border-noc-border" />
                </div>
              </div>
            )}

          {page === "device" && liveDeviceDetail && (
            <DeviceWorkspace
              device={liveDeviceDetail}
              conflictHolder={
                !liveDeviceDetail.running ? findConflictHolder(liveDeviceDetail) : null
              }
              simMode={simMode}
              activeTab={deviceTab}
              oids={deviceOids}
              scenarios={deviceScenarios}
              thresholds={deviceThresholds}
              traps={deviceTraps}
              onSelectTab={(tab) =>
                navigate({ page: "device", deviceId: liveDeviceDetail.id, deviceTab: tab })
              }
              onToggleRun={async () => {
                await handleToggleRun(liveDeviceDetail);
                await refreshDeviceDetail(liveDeviceDetail.id);
              }}
              onResetBaseline={async () => {
                await api.resetDevice(liveDeviceDetail.id);
                notify("Restored all OIDs to baseline values", "success");
                await refreshDeviceDetail(liveDeviceDetail.id);
              }}
              onEdit={() => setShowEditModal(true)}
              onDelete={() => {
                requestConfirm(
                  {
                    title: `Delete "${liveDeviceDetail.name}"?`,
                    description: `Stops the UDP :${liveDeviceDetail.port} agent and permanently removes the device configuration.`,
                    confirmLabel: "Delete Device",
                    variant: "danger",
                  },
                  async () => {
                    await api.deleteDevice(liveDeviceDetail.id);
                    notify(`Deleted ${liveDeviceDetail.name}`, "warning");
                    await refreshDevices();
                  }
                );
              }}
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
              onUnpinAllControls={async (oidsToUnpin) => {
                await Promise.allSettled(
                  oidsToUnpin.map((oid) => api.unpinOid(liveDeviceDetail.id, oid))
                );
                notify(`Unpinned ${oidsToUnpin.length} control(s)`, "info");
                await refreshDeviceDetail(liveDeviceDetail.id);
              }}
              onTriggerScenario={async (scId, opts) => {
                const res = await api.triggerScenario(liveDeviceDetail.id, scId, opts);
                notify(
                  `Injected fault '${scId}' — ${res.traps_sent.length} trap(s) dispatched`,
                  "warning"
                );
                await refreshDeviceDetail(liveDeviceDetail.id);
              }}
              onRecoverScenario={async (scId, emitTrap) => {
                await api.recoverScenario(liveDeviceDetail.id, scId, emitTrap);
                notify(`Recovered scenario '${scId}'`, "success");
                await refreshDeviceDetail(liveDeviceDetail.id);
              }}
              onUpdateChaos={async (payload: DeviceChaosUpdate) => {
                const updated = await api.updateChaos(liveDeviceDetail.id, payload);
                setDeviceDetail(updated);
                notify(
                  updated.chaos?.blackhole
                    ? `Blackhole ENABLED on ${liveDeviceDetail.name}`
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
              onUpsertOid={async (entry) => {
                await api.upsertOid(liveDeviceDetail.id, entry);
                notify(`Saved OID .${entry.oid}`, "success");
                await refreshDeviceDetail(liveDeviceDetail.id);
              }}
              onDeleteOid={async (oid) => {
                requestConfirm(
                  {
                    title: `Delete OID .${oid}?`,
                    description: `Removes .${oid} from ${liveDeviceDetail.name}'s live MIB store.`,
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
              onSelfPoll={async (op, oid, ver) => {
                const res = await api.selfPoll(liveDeviceDetail.id, {
                  operation: op,
                  oid,
                  version: ver,
                });
                refreshDevices().catch(() => {});
                refreshLogs().catch(() => {});
                return res;
              }}
              onSaveCredentials={async (payload) => {
                await api.updateCredentials(liveDeviceDetail.id, payload);
                notify("Credentials saved & SNMP agent reloaded", "success");
                await refreshDeviceDetail(liveDeviceDetail.id);
              }}
              onNotify={notify}
            />
          )}

          {/* TRAPS */}
          {page === "traps" && (
            <div className="noc-container">
              <TrapStudio
                devices={devices}
                activeDeviceId={selectedDeviceId}
                trapLogs={trapLogs}
                onRefreshLogs={() => {
                  refreshLogs().catch(() => {});
                  refreshDevices().catch(() => {});
                }}
                onNotify={notify}
                onRequestConfirm={requestConfirm}
              />
            </div>
          )}

          {/* TRAFFIC */}
          {page === "monitor" && (
            <div className="noc-container">
              <PollMonitor
                devices={devices}
                pollLogs={pollLogs}
                clearBadgeOnView={clearBadgeOnView}
                onToggleClearBadgeOnView={toggleClearBadgeOnView}
                unseenErrorCount={pollErrorCount}
                onMarkErrorsSeen={markPollErrorsSeen}
                onRefresh={() => {
                  refreshLogs().catch(() => {});
                  refreshDevices().catch(() => {});
                  setSeenErrorIds(new Set());
                }}
              />
            </div>
          )}

          {/* PROFILES */}
          {page === "profiles" && (
            <div className="noc-container space-y-4">
              <div>
                <h1 className="text-xl font-bold tracking-tight text-white">YAML Device Profiles</h1>
                <p className="text-xs text-slate-400 mt-0.5">
                  Edit vendor MIB templates, clone profiles, or import real hardware{" "}
                  <code className="font-mono text-slate-300">snmpwalk</code> /{" "}
                  <code className="font-mono text-slate-300">.snmprec</code> captures.
                </p>
              </div>
              <ProfileEditor
                devices={devices}
                onNotify={notify}
                onProfilesChanged={refreshProfiles}
                onRequestConfirm={requestConfirm}
              />
            </div>
          )}

          {/* SETTINGS */}
          {page === "settings" && (
            <SettingsPage
              simMode={simMode}
              deviceCount={devices.length}
              isSinglePort161Mode={isSinglePort161Mode}
              switchingMode={switchingMode}
              onSwitchPortMode={handleSwitchPortMode}
              colorScheme={colorScheme}
              onSelectColorScheme={handleSelectColorScheme}
              clearBadgeOnView={clearBadgeOnView}
              onToggleClearBadgeOnView={toggleClearBadgeOnView}
              oidRefreshMs={oidRefreshMs}
              onChangeOidRefreshMs={handleChangeOidRefreshMs}
              railCollapsed={railCollapsed}
              onToggleRailCollapsed={toggleRailCollapsed}
              quickStartDismissed={quickStartDismissed}
              onResetQuickStart={resetQuickStart}
              onOpenQuickStart={() => setQuickStartOpen(true)}
              onOpenMonitor={() => navigate({ page: "monitor" })}
              authRequired={authRequired}
              authenticated={authenticated}
              onSignOut={handleSignOut}
              onDataChanged={async () => {
                await Promise.all([refreshDevices(), refreshLogs(), refreshProfiles()]);
              }}
              onNotify={notify}
              onRequestConfirm={requestConfirm}
            />
          )}
        </main>
      </div>

      {/* Global Modals */}
      <CommandPalette
        open={commandPaletteOpen}
        devices={devices}
        simMode={simMode}
        faultCount={faultCount}
        colorScheme={colorScheme}
        onClose={() => setCommandPaletteOpen(false)}
        onSelectDevice={(id) => navigate({ page: "device", deviceId: id, deviceTab })}
        onSelectFleet={() => navigate({ page: "dashboard" })}
        onSelectPage={(p) => navigate({ page: p })}
        onSelectColorScheme={handleSelectColorScheme}
        onAddDevice={() => setShowAddModal(true)}
        onRecoverAllFaults={handleRecoverAllFaults}
      />

      <AddDeviceModal
        open={showAddModal}
        busy={creatingDevice}
        profiles={profiles}
        initialPort={nextAvailablePort}
        onClose={() => setShowAddModal(false)}
        onSubmit={handleCreateDevice}
      />

      <EditDeviceModal
        open={showEditModal}
        busy={savingEditDevice}
        device={liveDeviceDetail}
        simMode={simMode}
        onClose={() => setShowEditModal(false)}
        onSubmit={handleUpdateDevice}
      />

      <QuickStartModal
        open={quickStartOpen}
        simMode={simMode}
        isSinglePort161Mode={isSinglePort161Mode}
        switchingMode={switchingMode}
        sampleEndpoint={sampleEndpoint}
        onClose={() => {
          setQuickStartOpen(false);
          dismissQuickStart();
        }}
        onSwitchPortMode={handleSwitchPortMode}
        onOpenTraps={() => navigate({ page: "traps" })}
        onNotify={(msg) => notify(msg, "success")}
      />

      <AuthUnlockModal
        open={authRequired && !authenticated}
        error={authError}
        onUnlock={handleUnlock}
      />
    </div>
  );
}
