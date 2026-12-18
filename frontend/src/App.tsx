import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Activity,
  AlertCircle,
  ArrowLeft,
  FileCode2,
  Flame,
  KeyRound,
  LayoutGrid,
  ListTree,
  Menu,
  Plus,
  Radio,
  RefreshCw,
  Sliders,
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
} from "./api/client";
import { DeviceCard } from "./components/DeviceCard";
import { QuickControls } from "./components/QuickControls";
import { ScenarioPanel } from "./components/ScenarioPanel";
import { OidBrowser } from "./components/OidBrowser";
import { CredentialsPanel } from "./components/CredentialsPanel";
import { TrapStudio } from "./components/TrapStudio";
import { PollMonitor } from "./components/PollMonitor";
import { ProfileEditor } from "./components/ProfileEditor";

type Page = "dashboard" | "device" | "traps" | "monitor" | "profiles";
type DeviceTab = "controls" | "scenarios" | "oids" | "credentials";
type WsState = "connecting" | "connected" | "reconnecting";

const DEVICE_TABS: DeviceTab[] = ["controls", "scenarios", "oids", "credentials"];

interface RouteState {
  page: Page;
  deviceId: string | null;
  deviceTab: DeviceTab;
}

function parseHash(): RouteState {
  const raw = window.location.hash.replace(/^#\/?/, "");
  const parts = raw.split("/").filter(Boolean);
  if (parts[0] === "traps") return { page: "traps", deviceId: null, deviceTab: "controls" };
  if (parts[0] === "monitor") return { page: "monitor", deviceId: null, deviceTab: "controls" };
  if (parts[0] === "profiles") return { page: "profiles", deviceId: null, deviceTab: "controls" };
  if (parts[0] === "devices" && parts[1]) {
    let decodedId: string;
    try {
      decodedId = decodeURIComponent(parts[1]);
    } catch {
      return { page: "dashboard", deviceId: null, deviceTab: "controls" };
    }
    if (!decodedId.trim()) {
      return { page: "dashboard", deviceId: null, deviceTab: "controls" };
    }
    const tab = DEVICE_TABS.includes(parts[2] as DeviceTab)
      ? (parts[2] as DeviceTab)
      : "controls";
    return { page: "device", deviceId: decodedId, deviceTab: tab };
  }
  return { page: "dashboard", deviceId: null, deviceTab: "controls" };
}

function buildHash(page: Page, deviceId: string | null, tab: DeviceTab): string {
  if (page === "device" && deviceId) {
    return `#/devices/${encodeURIComponent(deviceId)}/${tab}`;
  }
  if (page === "dashboard") return "#/";
  return `#/${page}`;
}

function BrandMark() {
  return (
    <div className="flex items-center gap-3">
      <div
        className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-sky-400/30 bg-sky-400/10"
        aria-hidden="true"
      >
        <svg viewBox="0 0 24 24" className="h-5 w-5" fill="none">
          <path
            d="M4.5 17V7l7.5 10V7"
            stroke="#f1f5f9"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
          <circle cx="17.5" cy="7.5" r="1.8" fill="#38bdf8" />
          <path d="M17.5 12v5" stroke="#38bdf8" strokeWidth="2" strokeLinecap="round" />
        </svg>
      </div>
      <div className="min-w-0">
        <div className="text-sm font-semibold tracking-tight text-slate-100">NetSim SNMP</div>
        <div className="text-xs text-slate-400 truncate">Cisco · F5 · Check Point</div>
      </div>
    </div>
  );
}

export default function App() {
  const initialRoute = useMemo(() => parseHash(), []);
  const [page, setPage] = useState<Page>(initialRoute.page);
  const [selectedDeviceId, setSelectedDeviceId] = useState<string | null>(initialRoute.deviceId);
  const [deviceTab, setDeviceTab] = useState<DeviceTab>(initialRoute.deviceTab);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  const [devices, setDevices] = useState<DeviceSummary[]>([]);
  const [profiles, setProfiles] = useState<ProfileSummary[]>([]);
  const [loadingDevices, setLoadingDevices] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [wsState, setWsState] = useState<WsState>("connecting");
  const [toast, setToast] = useState<string | null>(null);

  // Filters on dashboard
  const [vendorFilter, setVendorFilter] = useState("All");
  const [roleFilter, setRoleFilter] = useState("All");

  // Selected device detail state
  const [deviceDetail, setDeviceDetail] = useState<DeviceDetail | null>(null);
  const [loadingDevice, setLoadingDevice] = useState(false);
  const [deviceError, setDeviceError] = useState<string | null>(null);
  const [deviceOids, setDeviceOids] = useState<OidEntry[]>([]);
  const [deviceScenarios, setDeviceScenarios] = useState<ScenarioDefinition[]>([]);
  const [confirmDeleteDevice, setConfirmDeleteDevice] = useState(false);

  // Live logs
  const [pollLogs, setPollLogs] = useState<PollEvent[]>([]);
  const [trapLogs, setTrapLogs] = useState<TrapLogEntry[]>([]);

  // Add Device modal
  const [showAddModal, setShowAddModal] = useState(false);
  const [addError, setAddError] = useState<string | null>(null);
  const [creatingDevice, setCreatingDevice] = useState(false);
  const [newDev, setNewDev] = useState({
    id: "",
    name: "",
    profile: "cisco_router",
    port: 1167,
  });

  const toastTimerRef = useRef<number | null>(null);
  const modalInputRef = useRef<HTMLInputElement | null>(null);
  const mainRef = useRef<HTMLElement | null>(null);
  const activePageRef = useRef<Page>(initialRoute.page);
  const activeDeviceIdRef = useRef<string | null>(initialRoute.deviceId);
  const deviceDetailSeqRef = useRef(0);

  activePageRef.current = page;
  activeDeviceIdRef.current = selectedDeviceId;

  const notify = useCallback((msg: string) => {
    setToast(msg);
    if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
    toastTimerRef.current = window.setTimeout(() => {
      setToast((cur) => (cur === msg ? null : cur));
    }, 3800);
  }, []);

  const navigate = useCallback((nextPage: Page, deviceId: string | null = null, tab: DeviceTab = "controls") => {
    activePageRef.current = nextPage;
    activeDeviceIdRef.current = deviceId;
    setPage(nextPage);
    setSelectedDeviceId(deviceId);
    setDeviceTab(tab);
    setMobileMenuOpen(false);
    setConfirmDeleteDevice(false);
    const nextHash = buildHash(nextPage, deviceId, tab);
    if (window.location.hash !== nextHash) {
      window.location.hash = nextHash;
    }
  }, []);

  useEffect(() => {
    const onHashChange = () => {
      if (window.location.hash === "#main-content") return;
      const next = parseHash();
      activePageRef.current = next.page;
      activeDeviceIdRef.current = next.deviceId;
      setPage(next.page);
      setSelectedDeviceId(next.deviceId);
      setDeviceTab(next.deviceTab);
      setConfirmDeleteDevice(false);
    };
    window.addEventListener("hashchange", onHashChange);
    return () => window.removeEventListener("hashchange", onHashChange);
  }, []);

  const refreshDevices = useCallback(async () => {
    try {
      setLoadError(null);
      const list = await api.listDevices();
      setDevices(list);
    } catch (e) {
      setLoadError((e as Error).message || "Unable to reach simulator backend.");
    } finally {
      setLoadingDevices(false);
    }
  }, []);

  const refreshDeviceDetail = useCallback(async (id: string) => {
    if (activePageRef.current !== "device" || activeDeviceIdRef.current !== id) {
      return;
    }
    const reqSeq = ++deviceDetailSeqRef.current;
    setLoadingDevice(true);
    setDeviceError(null);
    try {
      const [det, oids, scens] = await Promise.all([
        api.getDevice(id),
        api.listOids(id),
        api.listScenarios(id),
      ]);
      if (
        deviceDetailSeqRef.current !== reqSeq ||
        activePageRef.current !== "device" ||
        activeDeviceIdRef.current !== id
      ) {
        return;
      }
      setDeviceDetail(det);
      setDeviceOids(oids);
      setDeviceScenarios(scens);
    } catch (e) {
      if (
        deviceDetailSeqRef.current !== reqSeq ||
        activePageRef.current !== "device" ||
        activeDeviceIdRef.current !== id
      ) {
        return;
      }
      setDeviceError((e as Error).message || "Failed to load device details.");
    } finally {
      if (deviceDetailSeqRef.current === reqSeq) {
        setLoadingDevice(false);
      }
    }
  }, []);

  const refreshLogs = useCallback(async () => {
    try {
      const [polls, traps] = await Promise.all([api.pollLogs(), api.trapLogs()]);
      setPollLogs(polls);
      setTrapLogs(traps);
    } catch {
      // Handled gracefully by individual views if backend is offline
    }
  }, []);

  // Initial load + auto-reconnecting WebSocket
  useEffect(() => {
    refreshDevices();
    refreshLogs();
    api
      .listProfiles()
      .then(setProfiles)
      .catch(() => {});

    let disposed = false;
    let retryMs = 1000;
    let reconnectTimer: number | null = null;
    let activeWs: WebSocket | null = null;

    const openSocket = () => {
      if (disposed) return;
      setWsState((cur) => (cur === "connected" ? "connected" : "connecting"));
      const ws = connectWs((msg) => {
        if (msg.type === "telemetry" && Array.isArray(msg.data)) {
          setDevices(msg.data as DeviceSummary[]);
          setLoadingDevices(false);
          setLoadError(null);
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
      });
      activeWs = ws;

      ws.onopen = () => {
        if (disposed) return;
        retryMs = 1000;
        setWsState("connected");
      };
      ws.onclose = () => {
        if (disposed) return;
        setWsState("reconnecting");
        reconnectTimer = window.setTimeout(() => {
          retryMs = Math.min(retryMs * 1.8, 10000);
          openSocket();
        }, retryMs);
      };
    };

    openSocket();
    return () => {
      disposed = true;
      if (reconnectTimer) window.clearTimeout(reconnectTimer);
      activeWs?.close();
    };
  }, [refreshDevices, refreshLogs]);

  // Clear stale device detail immediately when switching devices or leaving device page
  useEffect(() => {
    if (page === "device" && selectedDeviceId) {
      if (deviceDetail && deviceDetail.id !== selectedDeviceId) {
        setDeviceDetail(null);
        setDeviceOids([]);
        setDeviceScenarios([]);
      }
      refreshDeviceDetail(selectedDeviceId);
    } else {
      deviceDetailSeqRef.current += 1;
      setLoadingDevice(false);
    }
  }, [page, selectedDeviceId, refreshDeviceDetail]);

  // Modal Escape key and initial focus
  useEffect(() => {
    if (!showAddModal) return;
    modalInputRef.current?.focus();
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setShowAddModal(false);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [showAddModal]);

  // Close mobile drawer on Escape
  useEffect(() => {
    if (!mobileMenuOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setMobileMenuOpen(false);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [mobileMenuOpen]);

  const openDevice = (id: string) => {
    navigate("device", id, "controls");
  };

  const handleToggleRun = async (dev: DeviceSummary) => {
    try {
      if (dev.running) {
        await api.stopDevice(dev.id);
        notify(`Stopped ${dev.name}`);
      } else {
        await api.startDevice(dev.id);
        notify(`Started ${dev.name} on UDP :${dev.port}`);
      }
      await refreshDevices();
    } catch (e) {
      notify(`Error: ${(e as Error).message}`);
    }
  };

  const handleCreateDevice = async (e: React.FormEvent) => {
    e.preventDefault();
    setAddError(null);
    const slug = newDev.id.trim();
    if (!slug) {
      setAddError("Enter a unique device ID slug.");
      return;
    }
    setCreatingDevice(true);
    try {
      const created = await api.createDevice({
        id: slug,
        name: newDev.name.trim() || slug,
        profile: newDev.profile,
        port: Number(newDev.port),
        auto_start: true,
      });
      setShowAddModal(false);
      notify(`Created and started ${created.name} on UDP :${created.port}`);
      await refreshDevices();
    } catch (err) {
      setAddError((err as Error).message || "Failed to create device.");
    } finally {
      setCreatingDevice(false);
    }
  };

  const openAddDeviceModal = () => {
    const maxPort = devices.reduce((m, d) => Math.max(m, d.port), 1160);
    setNewDev({
      id: "",
      name: "",
      profile: profiles[0]?.id || "cisco_router",
      port: maxPort + 1,
    });
    setAddError(null);
    setShowAddModal(true);
  };

  const filteredDevices = devices.filter((d) => {
    if (vendorFilter !== "All" && d.vendor !== vendorFilter) return false;
    if (roleFilter !== "All" && d.device_type !== roleFilter) return false;
    return true;
  });

  const runningCount = devices.filter((d) => d.running).length;
  const faultCount = devices.reduce((acc, d) => acc + d.active_scenarios.length, 0);

  const portRangeLabel = useMemo(() => {
    if (devices.length === 0) return "No ports allocated";
    const ports = devices.map((d) => d.port).sort((a, b) => a - b);
    return ports.length === 1
      ? `UDP ${ports[0]}`
      : `UDP ${ports[0]}–${ports[ports.length - 1]}`;
  }, [devices]);

  const navItems: { id: Page; label: string; icon: React.ComponentType<{ className?: string }> }[] = [
    { id: "dashboard", label: "Device fleet", icon: LayoutGrid },
    { id: "traps", label: "Trap studio", icon: Radio },
    { id: "monitor", label: "Poll monitor", icon: Activity },
    { id: "profiles", label: "YAML profiles", icon: FileCode2 },
  ];

  const renderSidebarContent = () => (
    <>
      <div className="px-4 py-4 border-b border-[var(--border-subtle)] flex items-center justify-between gap-2">
        <BrandMark />
        <button
          type="button"
          onClick={() => setMobileMenuOpen(false)}
          aria-label="Close navigation menu"
          className="btn-icon lg:hidden"
        >
          <X className="w-5 h-5" />
        </button>
      </div>

      <nav aria-label="Primary navigation" className="p-3 space-y-1 flex-1">
        {navItems.map((item) => {
          const Icon = item.icon;
          const active =
            page === item.id || (page === "device" && item.id === "dashboard");
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => navigate(item.id)}
              aria-current={active ? "page" : undefined}
              className={`w-full flex items-center gap-3 rounded-lg px-3 min-h-[44px] lg:min-h-[40px] text-sm font-medium transition-colors duration-150 ${
                active
                  ? "bg-sky-400/12 text-sky-300 border border-sky-400/30"
                  : "text-slate-300 hover:bg-noc-hover hover:text-white border border-transparent"
              }`}
            >
              <Icon className="w-4 h-4 shrink-0" />
              <span>{item.label}</span>
            </button>
          );
        })}
      </nav>

      <div className="p-4 border-t border-[var(--border-subtle)] text-[13px] space-y-2.5">
        <div className="flex items-center justify-between text-slate-400">
          <span>Telemetry stream</span>
          <span className="flex items-center gap-2 text-slate-200 font-medium">
            <span
              className={`h-2 w-2 rounded-full ${
                wsState === "connected"
                  ? "bg-emerald-400"
                  : wsState === "connecting"
                  ? "bg-amber-400"
                  : "bg-rose-400"
              }`}
              aria-hidden="true"
            />
            {wsState === "connected"
              ? "Connected"
              : wsState === "connecting"
              ? "Connecting"
              : "Reconnecting"}
          </span>
        </div>
        <div className="flex items-center justify-between text-slate-400">
          <span>Agents online</span>
          <span className="font-mono tabular-nums text-slate-100">
            {runningCount} / {devices.length}
          </span>
        </div>
        <div className="flex items-center justify-between text-slate-400">
          <span>Active faults</span>
          <span
            className={`font-mono tabular-nums font-medium ${
              faultCount > 0 ? "text-amber-300" : "text-emerald-300"
            }`}
          >
            {faultCount}
          </span>
        </div>
      </div>
    </>
  );

  return (
    <div className="min-h-screen lg:h-screen lg:overflow-hidden flex flex-col lg:flex-row bg-noc-canvas text-slate-100">
      <a
        href="#main-content"
        className="skip-link"
        onClick={(e) => {
          e.preventDefault();
          const main = mainRef.current;
          if (main) {
            main.focus();
            main.scrollIntoView({ block: "start" });
          }
        }}
      >
        Skip to content
      </a>

      {/* Mobile Header (< 1024px) */}
      <header className="lg:hidden sticky top-0 z-30 flex h-14 items-center justify-between border-b border-[var(--border-subtle)] bg-noc-rail px-4">
        <BrandMark />
        <div className="flex items-center gap-2">
          <span className="inline-flex items-center gap-1.5 rounded-md border border-[var(--border-subtle)] bg-noc-surface px-2.5 py-1 text-xs font-mono tabular-nums text-slate-300">
            <span
              className={`h-2 w-2 rounded-full ${
                wsState === "connected" ? "bg-emerald-400" : "bg-amber-400"
              }`}
              aria-hidden="true"
            />
            {runningCount}/{devices.length}
          </span>
          <button
            type="button"
            onClick={() => setMobileMenuOpen(true)}
            aria-expanded={mobileMenuOpen}
            aria-controls="mobile-nav-drawer"
            aria-label="Open navigation menu"
            className="btn-icon border border-[var(--border-strong)] bg-noc-surface text-slate-200"
          >
            <Menu className="w-5 h-5" />
          </button>
        </div>
      </header>

      {/* Mobile Slide-Over Drawer */}
      {mobileMenuOpen && (
        <div className="fixed inset-0 z-40 lg:hidden" role="dialog" aria-modal="true" aria-label="Navigation">
          <div
            className="fixed inset-0 bg-black/70"
            onClick={() => setMobileMenuOpen(false)}
            aria-hidden="true"
          />
          <aside
            id="mobile-nav-drawer"
            className="fixed inset-y-0 left-0 z-50 flex w-72 max-w-[85vw] flex-col border-r border-[var(--border-subtle)] bg-noc-rail"
          >
            {renderSidebarContent()}
          </aside>
        </div>
      )}

      {/* Desktop Fixed Rail Sidebar */}
      <aside className="hidden lg:flex w-64 shrink-0 border-r border-[var(--border-subtle)] bg-noc-rail flex-col">
        {renderSidebarContent()}
      </aside>

      {/* Main Content */}
      <main
        id="main-content"
        ref={mainRef}
        tabIndex={-1}
        className="flex-1 min-w-0 px-4 py-5 sm:px-6 sm:py-6 lg:px-8 lg:py-7 overflow-y-auto"
      >
        {toast && (
          <div
            role="status"
            aria-live="polite"
            className="fixed bottom-4 right-4 left-4 sm:left-auto z-50 max-w-md rounded-lg border border-sky-400/40 bg-noc-surface px-4 py-3 text-sm font-medium text-sky-100 shadow-lg"
          >
            {toast}
          </div>
        )}

        {/* FLEET DASHBOARD */}
        {page === "dashboard" && (
          <div className="space-y-6 max-w-7xl mx-auto">
            <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
              <div>
                <h1 className="text-2xl font-semibold tracking-tight text-slate-50">
                  Simulated network fleet
                </h1>
                <p className="text-sm text-slate-400 mt-1 font-mono tabular-nums">
                  {devices.length} {devices.length === 1 ? "agent" : "agents"} · {runningCount}{" "}
                  online · {faultCount} active {faultCount === 1 ? "fault" : "faults"} ·{" "}
                  {portRangeLabel}
                </p>
              </div>
              <button
                type="button"
                onClick={openAddDeviceModal}
                className="btn btn-primary w-full sm:w-auto"
              >
                <Plus className="w-4 h-4" /> Add device
              </button>
            </div>

            {loadError && (
              <div
                role="alert"
                className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-rose-500/40 bg-rose-950/25 px-4 py-3 text-sm text-rose-200"
              >
                <div className="flex items-center gap-2">
                  <AlertCircle className="w-4 h-4 shrink-0 text-rose-400" />
                  <span>{loadError}</span>
                </div>
                <button
                  type="button"
                  onClick={refreshDevices}
                  className="btn btn-secondary"
                >
                  <RefreshCw className="w-3.5 h-3.5" /> Retry
                </button>
              </div>
            )}

            {/* Filter controls */}
            <div className="flex flex-col md:flex-row md:flex-wrap md:items-center gap-3">
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-[13px] font-medium text-slate-400 mr-1">Vendor</span>
                {["All", "Cisco", "F5", "Check Point"].map((v) => (
                  <button
                    key={v}
                    type="button"
                    aria-pressed={vendorFilter === v}
                    onClick={() => setVendorFilter(v)}
                    className={`filter-chip ${vendorFilter === v ? "filter-chip-active" : ""}`}
                  >
                    {v}
                  </button>
                ))}
              </div>
              <div className="hidden xl:block h-5 w-px bg-[var(--border-subtle)]" aria-hidden="true" />
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-[13px] font-medium text-slate-400 mr-1">Role</span>
                {["All", "Firewall", "Router", "Switch", "WLC", "Load Balancer"].map((r) => (
                  <button
                    key={r}
                    type="button"
                    aria-pressed={roleFilter === r}
                    onClick={() => setRoleFilter(r)}
                    className={`filter-chip ${roleFilter === r ? "filter-chip-active" : ""}`}
                  >
                    {r}
                  </button>
                ))}
              </div>
            </div>

            {/* Device Grid */}
            {loadingDevices ? (
              <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-5">
                {[1, 2, 3].map((n) => (
                  <div
                    key={n}
                    className="surface-panel h-60 p-5 flex flex-col justify-between opacity-60"
                    aria-hidden="true"
                  >
                    <div className="h-5 w-44 rounded bg-slate-800" />
                    <div className="grid grid-cols-2 gap-4">
                      <div className="h-10 rounded bg-slate-800/80" />
                      <div className="h-10 rounded bg-slate-800/80" />
                      <div className="h-10 rounded bg-slate-800/80" />
                      <div className="h-10 rounded bg-slate-800/80" />
                    </div>
                    <div className="h-4 w-32 rounded bg-slate-800" />
                  </div>
                ))}
              </div>
            ) : filteredDevices.length === 0 ? (
              <div className="surface-panel p-8 text-center space-y-3">
                <p className="text-sm text-slate-300">
                  {devices.length === 0
                    ? "No simulated devices configured yet."
                    : `No devices match ${vendorFilter === "All" ? "any vendor" : vendorFilter} and ${
                        roleFilter === "All" ? "any role" : roleFilter
                      }.`}
                </p>
                {devices.length > 0 ? (
                  <button
                    type="button"
                    onClick={() => {
                      setVendorFilter("All");
                      setRoleFilter("All");
                    }}
                    className="btn btn-secondary"
                  >
                    Reset filters
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={openAddDeviceModal}
                    className="btn btn-primary"
                  >
                    <Plus className="w-4 h-4" /> Add device
                  </button>
                )}
              </div>
            ) : (
              <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-5">
                {filteredDevices.map((d) => (
                  <DeviceCard
                    key={d.id}
                    device={d}
                    onSelect={openDevice}
                    onToggleRun={handleToggleRun}
                  />
                ))}
              </div>
            )}
          </div>
        )}

        {/* DEVICE MANIPULATION STUDIO */}
        {page === "device" && (
          <div className="space-y-6 max-w-7xl mx-auto">
            {deviceError ? (
              <div className="surface-panel p-6 space-y-4">
                <div className="flex items-center gap-2 text-rose-300 text-sm">
                  <AlertCircle className="w-4 h-4" />
                  <span>{deviceError}</span>
                </div>
                <div className="flex gap-2">
                  <button
                    type="button"
                    onClick={() => navigate("dashboard")}
                    className="btn btn-secondary"
                  >
                    <ArrowLeft className="w-4 h-4" /> Back to fleet
                  </button>
                  {selectedDeviceId && (
                    <button
                      type="button"
                      onClick={() => refreshDeviceDetail(selectedDeviceId)}
                      className="btn btn-primary"
                    >
                      Retry
                    </button>
                  )}
                </div>
              </div>
            ) : loadingDevice || !deviceDetail ? (
              <div className="surface-panel p-6 space-y-4" aria-busy="true">
                <div className="h-6 w-56 rounded bg-slate-800" />
                <div className="h-4 w-80 rounded bg-slate-800/70" />
                <div className="h-40 rounded bg-slate-800/50" />
              </div>
            ) : (
              <>
                <div className="flex flex-col sm:flex-row sm:items-start sm:justify-between gap-4">
                  <div className="flex items-start gap-3 min-w-0">
                    <button
                      type="button"
                      onClick={() => navigate("dashboard")}
                      aria-label="Back to device fleet"
                      className="btn-icon border border-[var(--border-strong)] bg-noc-surface text-slate-200 shrink-0 mt-0.5"
                    >
                      <ArrowLeft className="w-4 h-4" />
                    </button>
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <h1 className="text-2xl font-semibold tracking-tight text-slate-50">
                          {deviceDetail.name}
                        </h1>
                        <span
                          className={`inline-flex items-center gap-1.5 rounded-md border px-2 py-0.5 text-xs font-medium ${
                            deviceDetail.running
                              ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-300"
                              : "border-[var(--border-strong)] bg-noc-inset text-slate-400"
                          }`}
                        >
                          <span
                            className={`h-1.5 w-1.5 rounded-full ${
                              deviceDetail.running ? "bg-emerald-400" : "bg-slate-500"
                            }`}
                            aria-hidden="true"
                          />
                          {deviceDetail.running ? "Online" : "Stopped"}
                        </span>
                      </div>
                      <p className="text-sm text-slate-400 mt-1 flex flex-wrap items-center gap-x-2 gap-y-1">
                        <span>{deviceDetail.vendor}</span>
                        <span aria-hidden="true">·</span>
                        <span>{deviceDetail.device_type}</span>
                        <span aria-hidden="true">·</span>
                        <span className="font-mono tabular-nums text-sky-300">
                          UDP {deviceDetail.display_ip}:{deviceDetail.port}
                        </span>
                        <span aria-hidden="true">·</span>
                        <span className="text-slate-300">{deviceDetail.platform}</span>
                      </p>
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-2 shrink-0">
                    <button
                      type="button"
                      onClick={async () => {
                        await handleToggleRun(deviceDetail);
                        await refreshDeviceDetail(deviceDetail.id);
                      }}
                      className={`btn ${
                        deviceDetail.running ? "btn-danger-subtle" : "btn-success-subtle"
                      }`}
                    >
                      {deviceDetail.running ? "Stop agent" : "Start agent"}
                    </button>

                    {confirmDeleteDevice ? (
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          onClick={async () => {
                            try {
                              await api.deleteDevice(deviceDetail.id);
                              notify(`Deleted ${deviceDetail.name}`);
                              navigate("dashboard");
                              await refreshDevices();
                            } catch (err) {
                              notify(`Delete failed: ${(err as Error).message}`);
                            }
                          }}
                          className="btn btn-danger"
                        >
                          Confirm delete
                        </button>
                        <button
                          type="button"
                          onClick={() => setConfirmDeleteDevice(false)}
                          className="btn btn-secondary"
                        >
                          Cancel
                        </button>
                      </div>
                    ) : (
                      <button
                        type="button"
                        onClick={() => setConfirmDeleteDevice(true)}
                        aria-label={`Delete ${deviceDetail.name}`}
                        title="Delete device"
                        className="btn-icon border border-[var(--border-strong)] bg-noc-surface hover:border-rose-500/40 hover:text-rose-300"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    )}
                  </div>
                </div>

                {/* Accessible Sub-tabs */}
                <div
                  role="tablist"
                  aria-label="Device controls"
                  className="flex flex-wrap gap-2 border-b border-[var(--border-subtle)] pb-3"
                >
                  {[
                    { id: "controls" as const, label: "Quick controls", icon: Sliders },
                    {
                      id: "scenarios" as const,
                      label: `Fault scenarios (${deviceScenarios.filter((s) => s.active).length} active)`,
                      icon: Flame,
                    },
                    {
                      id: "oids" as const,
                      label: `OID browser (${deviceOids.length})`,
                      icon: ListTree,
                    },
                    { id: "credentials" as const, label: "SNMP credentials", icon: KeyRound },
                  ].map((t) => {
                    const Icon = t.icon;
                    const active = deviceTab === t.id;
                    return (
                      <button
                        key={t.id}
                        type="button"
                        role="tab"
                        aria-selected={active}
                        onClick={() => navigate("device", deviceDetail.id, t.id)}
                        className={`btn ${
                          active
                            ? "bg-sky-400/15 text-sky-200 border border-sky-400/40"
                            : "bg-noc-surface text-slate-300 border border-[var(--border-subtle)] hover:bg-noc-hover hover:text-white"
                        }`}
                      >
                        <Icon className="w-4 h-4" />
                        <span>{t.label}</span>
                      </button>
                    );
                  })}
                </div>

                {deviceTab === "controls" && (
                  <QuickControls
                    device={deviceDetail}
                    onUpdateControl={async (ctrlId, val, emitTrap) => {
                      const targetId = deviceDetail.id;
                      const updated = await api.updateControl(targetId, ctrlId, {
                        value: val,
                        pin: true,
                        emit_trap: emitTrap,
                      });
                      if (activePageRef.current === "device" && activeDeviceIdRef.current === targetId) {
                        setDeviceDetail(updated);
                      }
                      notify(`Updated ${ctrlId} to ${String(val)}`);
                    }}
                  />
                )}

                {deviceTab === "scenarios" && (
                  <ScenarioPanel
                    scenarios={deviceScenarios}
                    onTrigger={async (scId, emitTrap) => {
                      const res = await api.triggerScenario(deviceDetail.id, scId, emitTrap);
                      notify(
                        `Injected fault "${scId}" (${res.traps_sent.length} trap${
                          res.traps_sent.length === 1 ? "" : "s"
                        } dispatched)`
                      );
                      await refreshDeviceDetail(deviceDetail.id);
                    }}
                    onRecover={async (scId, emitTrap) => {
                      await api.recoverScenario(deviceDetail.id, scId, emitTrap);
                      notify(`Recovered scenario "${scId}"`);
                      await refreshDeviceDetail(deviceDetail.id);
                    }}
                    onResetAll={async () => {
                      await api.resetDevice(deviceDetail.id);
                      notify("Restored all OIDs to baseline values");
                      await refreshDeviceDetail(deviceDetail.id);
                    }}
                  />
                )}

                {deviceTab === "oids" && (
                  <OidBrowser
                    oids={deviceOids}
                    onUpsert={async (entry) => {
                      await api.upsertOid(deviceDetail.id, entry);
                      notify(`Saved OID .${entry.oid}`);
                      await refreshDeviceDetail(deviceDetail.id);
                    }}
                    onUnpin={async (oid) => {
                      await api.unpinOid(deviceDetail.id, oid);
                      notify(`Unpinned .${oid} (resumed live telemetry)`);
                      await refreshDeviceDetail(deviceDetail.id);
                    }}
                    onDelete={async (oid) => {
                      await api.deleteOid(deviceDetail.id, oid);
                      notify(`Deleted OID .${oid}`);
                      await refreshDeviceDetail(deviceDetail.id);
                    }}
                    onSelfPoll={(op, oid, ver) =>
                      api.selfPoll(deviceDetail.id, { operation: op, oid, version: ver })
                    }
                  />
                )}

                {deviceTab === "credentials" && (
                  <CredentialsPanel
                    key={deviceDetail.id}
                    device={deviceDetail}
                    onSave={async (payload) => {
                      await api.updateCredentials(deviceDetail.id, payload);
                      notify("Credentials saved and SNMP agent reloaded");
                      await refreshDeviceDetail(deviceDetail.id);
                    }}
                  />
                )}
              </>
            )}
          </div>
        )}

        {/* TRAP STUDIO */}
        {page === "traps" && (
          <div className="max-w-7xl mx-auto space-y-6">
            <div>
              <h1 className="text-2xl font-semibold tracking-tight text-slate-50">
                SNMP trap and inform studio
              </h1>
              <p className="text-sm text-slate-400 mt-1">
                Configure NMS destinations, dispatch vendor or custom notifications, and verify delivery in the built-in receiver.
              </p>
            </div>
            <TrapStudio
              devices={devices}
              trapLogs={trapLogs}
              onRefreshLogs={refreshLogs}
              onNotify={notify}
            />
          </div>
        )}

        {/* LIVE POLL MONITOR */}
        {page === "monitor" && (
          <div className="max-w-7xl mx-auto space-y-6">
            <div>
              <h1 className="text-2xl font-semibold tracking-tight text-slate-50">
                Live SNMP poll monitor
              </h1>
              <p className="text-sm text-slate-400 mt-1">
                Inspect incoming SNMPv2c and SNMPv3 requests, OID misses, authentication failures, and server log files.
              </p>
            </div>
            <PollMonitor devices={devices} pollLogs={pollLogs} onRefresh={refreshLogs} />
          </div>
        )}

        {/* YAML PROFILES */}
        {page === "profiles" && (
          <div className="max-w-7xl mx-auto space-y-6">
            <div>
              <h1 className="text-2xl font-semibold tracking-tight text-slate-50">
                YAML device profiles
              </h1>
              <p className="text-sm text-slate-400 mt-1">
                Edit vendor OID trees, dynamic telemetry generators, quick controls, and fault scenario definitions.
              </p>
            </div>
            <ProfileEditor onNotify={notify} />
          </div>
        )}
      </main>

      {/* Accessible Add Device Modal */}
      {showAddModal && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="add-device-title"
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4"
          onClick={(e) => {
            if (e.target === e.currentTarget) setShowAddModal(false);
          }}
        >
          <form
            onSubmit={handleCreateDevice}
            className="w-full max-w-md rounded-xl border border-[var(--border-strong)] bg-noc-surface p-6 space-y-5"
          >
            <div className="flex items-center justify-between gap-3">
              <h2 id="add-device-title" className="text-lg font-semibold text-slate-50">
                Add simulated device
              </h2>
              <button
                type="button"
                onClick={() => setShowAddModal(false)}
                aria-label="Close modal"
                className="btn-icon"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {addError && (
              <div
                role="alert"
                className="rounded-lg border border-rose-500/40 bg-rose-950/30 px-3 py-2 text-sm text-rose-200"
              >
                {addError}
              </div>
            )}

            <div className="space-y-4">
              <div>
                <label htmlFor="new-device-id" className="field-label">
                  Device ID (unique slug)
                </label>
                <input
                  ref={modalInputRef}
                  id="new-device-id"
                  required
                  value={newDev.id}
                  onChange={(e) => setNewDev({ ...newDev, id: e.target.value })}
                  placeholder="f5-lb-02"
                  className="input-field font-mono"
                />
              </div>
              <div>
                <label htmlFor="new-device-name" className="field-label">
                  Display name
                </label>
                <input
                  id="new-device-name"
                  required
                  value={newDev.name}
                  onChange={(e) => setNewDev({ ...newDev, name: e.target.value })}
                  placeholder="F5 BIG-IP DR 02"
                  className="input-field"
                />
              </div>
              <div>
                <label htmlFor="new-device-profile" className="field-label">
                  Vendor profile template
                </label>
                <select
                  id="new-device-profile"
                  value={newDev.profile}
                  onChange={(e) => setNewDev({ ...newDev, profile: e.target.value })}
                  className="input-field"
                >
                  {profiles.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.vendor} — {p.device_type} ({p.id})
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label htmlFor="new-device-port" className="field-label">
                  UDP listening port
                </label>
                <input
                  id="new-device-port"
                  type="number"
                  inputMode="numeric"
                  min={1}
                  max={65535}
                  required
                  value={newDev.port}
                  onChange={(e) => setNewDev({ ...newDev, port: Number(e.target.value) })}
                  className="input-field font-mono tabular-nums"
                />
              </div>
            </div>

            <div className="flex flex-col-reverse sm:flex-row sm:justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setShowAddModal(false)}
                className="btn btn-secondary"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={creatingDevice}
                className="btn btn-primary"
              >
                {creatingDevice ? "Starting agent…" : "Create and start device"}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
