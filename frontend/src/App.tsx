import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Activity,
  ArrowLeft,
  Cpu,
  FileCode2,
  Flame,
  KeyRound,
  LayoutGrid,
  ListTree,
  Lock,
  LogOut,
  Pencil,
  Plus,
  Radio,
  Sliders,
  Trash2,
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

export default function App() {
  const [page, setPage] = useState<Page>("dashboard");
  const [devices, setDevices] = useState<DeviceSummary[]>([]);
  const [profiles, setProfiles] = useState<ProfileSummary[]>([]);
  const [wsConnected, setWsConnected] = useState(false);
  const [simMode, setSimMode] = useState<string>("standalone");
  const [authRequired, setAuthRequired] = useState(false);
  const [authenticated, setAuthenticated] = useState(true);
  const [tokenInput, setTokenInput] = useState("");
  const [authError, setAuthError] = useState<string | null>(null);
  const [authEpoch, setAuthEpoch] = useState(0);
  const [toast, setToast] = useState<string | null>(null);

  // Filters on dashboard
  const [vendorFilter, setVendorFilter] = useState("All");
  const [roleFilter, setRoleFilter] = useState("All");

  // Selected device detail state
  const [selectedDeviceId, setSelectedDeviceId] = useState<string | null>(null);
  const selectedDeviceIdRef = useRef<string | null>(null);
  const [deviceDetail, setDeviceDetail] = useState<DeviceDetail | null>(null);
  const [deviceTab, setDeviceTab] = useState<DeviceTab>("controls");
  const [deviceOids, setDeviceOids] = useState<OidEntry[]>([]);
  const [deviceScenarios, setDeviceScenarios] = useState<ScenarioDefinition[]>([]);
  const [deviceThresholds, setDeviceThresholds] = useState<ThresholdRule[]>([]);
  const [deviceTraps, setDeviceTraps] = useState<TrapTemplate[]>([]);

  useEffect(() => {
    selectedDeviceIdRef.current = selectedDeviceId;
  }, [selectedDeviceId]);

  // Live logs
  const [pollLogs, setPollLogs] = useState<PollEvent[]>([]);
  const [trapLogs, setTrapLogs] = useState<TrapLogEntry[]>([]);

  // Add Device modal
  const [showAddModal, setShowAddModal] = useState(false);
  const [newDev, setNewDev] = useState({
    id: "",
    name: "",
    profile: "cisco_router",
    port: 1167,
  });

  // Edit Device modal
  const [showEditModal, setShowEditModal] = useState(false);
  const [editDev, setEditDev] = useState({
    name: "",
    bind_ip: "0.0.0.0",
    display_ip: "127.0.0.1",
    port: 1161,
    auto_start: true,
  });

  const notify = useCallback((msg: string) => {
    setToast(msg);
    setTimeout(() => setToast((cur) => (cur === msg ? null : cur)), 3500);
  }, []);

  const refreshDevices = useCallback(async () => {
    setDevices(await api.listDevices());
  }, []);

  const refreshProfiles = useCallback(async () => {
    setProfiles(await api.listProfiles());
  }, []);

  const refreshDeviceDetail = useCallback(async (id: string) => {
    const [det, oids, scens, thresholds, traps] = await Promise.all([
      api.getDevice(id),
      api.listOids(id),
      api.listScenarios(id),
      api.listThresholds(id),
      api.listTrapTemplates(id),
    ]);
    setDeviceDetail(det);
    setDeviceOids(oids);
    setDeviceScenarios(scens);
    setDeviceThresholds(thresholds);
    setDeviceTraps(traps);
  }, []);

  const refreshLogs = useCallback(async () => {
    const [polls, traps] = await Promise.all([api.pollLogs(), api.trapLogs()]);
    setPollLogs(polls);
    setTrapLogs(traps);
  }, []);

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

  useEffect(() => {
    if (!authenticated) return;
    refreshDevices().catch(() => {});
    refreshLogs().catch(() => {});
    refreshProfiles().catch(() => {});

    const ws = connectWs(
      (msg) => {
        if (msg.type === "telemetry" && Array.isArray(msg.data)) {
          setDevices(msg.data as DeviceSummary[]);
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
              setSelectedDeviceId(null);
              setDeviceDetail(null);
              setPage("dashboard");
            }
          }
        } else if (msg.type === "poll" && msg.data) {
          setPollLogs((prev) => [msg.data as PollEvent, ...prev].slice(0, 200));
        } else if (msg.type === "trap" && msg.data) {
          setTrapLogs((prev) => [msg.data as TrapLogEntry, ...prev].slice(0, 200));
        }
      },
      {
        onStatusChange: (connected) => setWsConnected(connected),
        onAuthError: () => {
          setAuthRequired(true);
          setAuthenticated(false);
        },
      }
    );
    return () => ws.close();
  }, [authenticated, authEpoch, refreshDevices, refreshLogs, refreshProfiles, refreshDeviceDetail]);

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
    setWsConnected(false);
  };

  useEffect(() => {
    if (page === "device" && selectedDeviceId) {
      refreshDeviceDetail(selectedDeviceId);
    }
  }, [page, selectedDeviceId, refreshDeviceDetail]);

  const openDevice = (id: string) => {
    setSelectedDeviceId(id);
    setDeviceTab("controls");
    setPage("device");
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
      refreshDevices();
    } catch (e) {
      notify(`Error: ${(e as Error).message}`);
    }
  };

  const handleCreateDevice = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      const created = await api.createDevice({
        id: newDev.id.trim(),
        name: newDev.name.trim() || newDev.id.trim(),
        profile: newDev.profile,
        port: Number(newDev.port),
        auto_start: true,
      });
      setShowAddModal(false);
      notify(`Created & started ${created.name} on UDP :${created.port}`);
      refreshDevices();
    } catch (err) {
      notify(`Create failed: ${(err as Error).message}`);
    }
  };

  const handleUpdateDevice = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!deviceDetail) return;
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
      notify(`Updated ${updated.name} (UDP ${updated.display_ip}:${updated.port})`);
      refreshDevices();
    } catch (err) {
      notify(`Update failed: ${(err as Error).message}`);
    }
  };

  const vendorOptions = useMemo(() => {
    const set = new Set(devices.map((d) => d.vendor).filter(Boolean));
    return ["All", ...Array.from(set).sort()];
  }, [devices]);

  const roleOptions = useMemo(() => {
    const set = new Set(devices.map((d) => d.device_type).filter(Boolean));
    return ["All", ...Array.from(set).sort()];
  }, [devices]);

  useEffect(() => {
    if (vendorFilter !== "All" && !vendorOptions.includes(vendorFilter)) {
      setVendorFilter("All");
    }
  }, [vendorFilter, vendorOptions]);

  useEffect(() => {
    if (roleFilter !== "All" && !roleOptions.includes(roleFilter)) {
      setRoleFilter("All");
    }
  }, [roleFilter, roleOptions]);

  const filteredDevices = devices.filter((d) => {
    if (vendorFilter !== "All" && d.vendor !== vendorFilter) return false;
    if (roleFilter !== "All" && d.device_type !== roleFilter) return false;
    return true;
  });

  const runningCount = devices.filter((d) => d.running).length;
  const faultCount = devices.reduce((acc, d) => acc + d.active_scenarios.length, 0);

  return (
    <div className="min-h-screen flex bg-[#090d16] text-slate-100">
      {/* Sidebar */}
      <aside className="w-60 shrink-0 border-r border-[#1e2a40] bg-[#0c121e] flex flex-col">
        <div className="p-4 border-b border-[#1e2a40]">
          <div className="flex items-center gap-2.5">
            <div className="h-9 w-9 rounded-lg bg-sky-500/20 border border-sky-500/40 flex items-center justify-center">
              <Cpu className="w-5 h-5 text-sky-400" />
            </div>
            <div>
              <h1 className="font-bold text-sm tracking-tight text-white">NetSim SNMP</h1>
              <p className="text-[11px] text-slate-400">Cisco · F5 · Check Point</p>
            </div>
          </div>
        </div>

        <nav className="p-3 space-y-1 flex-1 text-sm">
          {[
            { id: "dashboard", label: "Device Fleet", icon: LayoutGrid },
            { id: "traps", label: "Trap Studio", icon: Radio },
            { id: "monitor", label: "Live Poll Monitor", icon: Activity },
            { id: "profiles", label: "YAML Profiles", icon: FileCode2 },
          ].map((item) => {
            const Icon = item.icon;
            const active =
              page === item.id || (page === "device" && item.id === "dashboard");
            return (
              <button
                key={item.id}
                onClick={() => setPage(item.id as Page)}
                className={`w-full flex items-center gap-2.5 rounded-lg px-3 py-2 font-medium transition ${
                  active
                    ? "bg-sky-500/15 text-sky-300 border border-sky-500/30"
                    : "text-slate-400 hover:bg-slate-800/60 hover:text-slate-200 border border-transparent"
                }`}
              >
                <Icon className="w-4 h-4" />
                {item.label}
              </button>
            );
          })}
        </nav>

        <div className="p-3 border-t border-[#1e2a40] text-xs space-y-1.5">
          <div className="flex items-center justify-between text-slate-400">
            <span>Live Stream</span>
            <span className="flex items-center gap-1.5">
              <span
                className={`h-2 w-2 rounded-full ${
                  wsConnected ? "bg-emerald-400 animate-pulse" : "bg-rose-500"
                }`}
              />
              {wsConnected ? "Connected" : "Offline"}
            </span>
          </div>
          <div className="flex items-center justify-between text-slate-400">
            <span>Agents Online</span>
            <span className="font-mono text-slate-200">
              {runningCount} / {devices.length}
            </span>
          </div>
          <div className="flex items-center justify-between text-slate-400">
            <span>Active Faults</span>
            <span className={`font-mono ${faultCount > 0 ? "text-amber-400" : "text-emerald-400"}`}>
              {faultCount}
            </span>
          </div>
          {simMode === "hub" && (
            <div className="flex items-center justify-between text-slate-400">
              <span>Mode</span>
              <span className="font-mono text-sky-300">Docker Hub</span>
            </div>
          )}
          {authRequired && authenticated && (
            <button
              onClick={handleSignOut}
              className="mt-2 w-full flex items-center justify-center gap-1.5 rounded-lg border border-slate-700 bg-slate-800/80 px-2.5 py-1.5 text-[11px] font-medium text-slate-300 hover:text-white"
            >
              <LogOut className="w-3.5 h-3.5" /> Lock Dashboard
            </button>
          )}
        </div>
      </aside>

      {/* Main Content */}
      <main className="flex-1 min-w-0 p-6 overflow-y-auto">
        {toast && (
          <div className="fixed bottom-5 right-5 z-50 rounded-lg border border-sky-500/50 bg-[#111b2e] px-4 py-2.5 text-xs font-medium text-sky-200 shadow-xl">
            {toast}
          </div>
        )}

        {/* FLEET DASHBOARD */}
        {page === "dashboard" && (
          <div className="space-y-5 max-w-7xl mx-auto">
            <div className="flex flex-wrap items-center justify-between gap-4">
              <div>
                <h2 className="text-xl font-bold text-white">Simulated Network Fleet</h2>
                <p className="text-xs text-slate-400 mt-0.5">
                  Click any device to manipulate metrics, inject faults, browse/override OIDs, or run live SNMPv2c/v3 polls.
                </p>
              </div>
              {simMode === "hub" ? (
                <span className="rounded-lg border border-[#233047] bg-[#111827] px-3 py-2 text-xs text-slate-400">
                  Docker Hub Mode · Manage containers via docker-compose.yml
                </span>
              ) : (
                <button
                  onClick={() => {
                    const maxPort = devices.reduce((m, d) => Math.max(m, d.port), 1160);
                    setNewDev({
                      id: "",
                      name: "",
                      profile: profiles[0]?.id || "cisco_router",
                      port: maxPort + 1,
                    });
                    setShowAddModal(true);
                  }}
                  className="flex items-center gap-1.5 rounded-lg bg-sky-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-sky-500"
                >
                  <Plus className="w-4 h-4" /> Add Simulated Device
                </button>
              )}
            </div>

            {/* Filter pills */}
            <div className="flex flex-wrap items-center gap-4 text-xs">
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="text-slate-500">Vendor:</span>
                {vendorOptions.map((v) => (
                  <button
                    key={v}
                    onClick={() => setVendorFilter(v)}
                    className={`rounded-md px-2.5 py-1 font-medium transition ${
                      vendorFilter === v
                        ? "bg-sky-600 text-white"
                        : "bg-[#111827] border border-[#233047] text-slate-400 hover:text-slate-200"
                    }`}
                  >
                    {v}
                  </button>
                ))}
              </div>
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="text-slate-500">Role:</span>
                {roleOptions.map((r) => (
                  <button
                    key={r}
                    onClick={() => setRoleFilter(r)}
                    className={`rounded-md px-2.5 py-1 font-medium transition ${
                      roleFilter === r
                        ? "bg-indigo-600 text-white"
                        : "bg-[#111827] border border-[#233047] text-slate-400 hover:text-slate-200"
                    }`}
                  >
                    {r}
                  </button>
                ))}
              </div>
            </div>

            {/* Device Grid */}
            <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
              {filteredDevices.map((d) => (
                <DeviceCard
                  key={d.id}
                  device={d}
                  onSelect={openDevice}
                  onToggleRun={handleToggleRun}
                />
              ))}
            </div>
          </div>
        )}

        {/* DEVICE MANIPULATION STUDIO */}
        {page === "device" && deviceDetail && (
          <div className="space-y-5 max-w-7xl mx-auto">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-3">
                <button
                  onClick={() => setPage("dashboard")}
                  className="rounded-lg border border-[#233047] bg-[#111827] p-2 text-slate-300 hover:text-white"
                >
                  <ArrowLeft className="w-4 h-4" />
                </button>
                <div>
                  <div className="flex items-center gap-2">
                    <h2 className="text-xl font-bold text-white">{deviceDetail.name}</h2>
                    <span className="rounded bg-sky-500/15 border border-sky-500/30 px-2 py-0.5 text-xs text-sky-300">
                      {deviceDetail.vendor} · {deviceDetail.device_type}
                    </span>
                    <span className="rounded bg-[#111827] border border-[#233047] px-2 py-0.5 font-mono text-xs text-emerald-300">
                      UDP {deviceDetail.display_ip}:{deviceDetail.port}
                    </span>
                  </div>
                  <p className="text-xs text-slate-400 mt-0.5">{deviceDetail.platform}</p>
                </div>
              </div>

              <div className="flex items-center gap-2">
                <button
                  onClick={() => {
                    setEditDev({
                      name: deviceDetail.name,
                      bind_ip: deviceDetail.bind_ip,
                      display_ip: deviceDetail.display_ip,
                      port: deviceDetail.port,
                      auto_start: deviceDetail.auto_start ?? true,
                    });
                    setShowEditModal(true);
                  }}
                  className="rounded-lg border border-slate-700 bg-slate-800 p-2 text-slate-300 hover:text-sky-300"
                  title="Edit Device Settings"
                >
                  <Pencil className="w-4 h-4" />
                </button>
                <button
                  onClick={async () => {
                    await handleToggleRun(deviceDetail);
                    refreshDeviceDetail(deviceDetail.id);
                  }}
                  className={`rounded-lg px-3 py-1.5 text-xs font-semibold ${
                    deviceDetail.running
                      ? "bg-rose-600/80 hover:bg-rose-600 text-white"
                      : "bg-emerald-600 hover:bg-emerald-500 text-white"
                  }`}
                >
                  {deviceDetail.running ? "Stop Agent" : "Start Agent"}
                </button>
                {simMode !== "hub" && (
                  <button
                    onClick={async () => {
                      if (!confirm(`Delete simulated device ${deviceDetail.name}?`)) return;
                      try {
                        await api.deleteDevice(deviceDetail.id);
                        notify(`Deleted ${deviceDetail.name}`);
                        setPage("dashboard");
                        refreshDevices();
                      } catch (e) {
                        notify(`Delete failed: ${(e as Error).message}`);
                      }
                    }}
                    className="rounded-lg border border-slate-700 bg-slate-800 p-2 text-slate-400 hover:text-rose-400"
                    title="Delete Device"
                  >
                    <Trash2 className="w-4 h-4" />
                  </button>
                )}
              </div>
            </div>

            {/* Sub-tabs */}
            <div className="flex flex-wrap gap-2 border-b border-[#1e2a40] pb-2 text-xs">
              {[
                { id: "controls", label: "Quick Controls", icon: Sliders },
                {
                  id: "scenarios",
                  label: `Fault Scenarios (${deviceScenarios.filter((s) => s.active || s.flapping).length} active)`,
                  icon: Flame,
                },
                { id: "oids", label: `OID Browser & Poll Test (${deviceOids.length})`, icon: ListTree },
                { id: "credentials", label: "SNMP v2c / v3 Creds", icon: KeyRound },
              ].map((t) => {
                const Icon = t.icon;
                return (
                  <button
                    key={t.id}
                    onClick={() => setDeviceTab(t.id as DeviceTab)}
                    className={`flex items-center gap-1.5 rounded-lg px-3.5 py-2 font-semibold transition ${
                      deviceTab === t.id
                        ? "bg-sky-600 text-white"
                        : "bg-[#111827] text-slate-400 hover:text-slate-200"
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
                device={deviceDetail}
                onUpdateControl={async (ctrlId, val, emitTrap) => {
                  const updated = await api.updateControl(deviceDetail.id, ctrlId, {
                    value: val,
                    pin: true,
                    emit_trap: emitTrap,
                  });
                  setDeviceDetail(updated);
                  notify(`Updated ${ctrlId} → ${String(val)}`);
                }}
              />
            )}

            {deviceTab === "scenarios" && (
              <ScenarioPanel
                scenarios={deviceScenarios}
                chaos={deviceDetail.chaos}
                thresholds={deviceThresholds}
                oids={deviceOids}
                traps={deviceTraps}
                onTrigger={async (scId, opts) => {
                  const res = await api.triggerScenario(deviceDetail.id, scId, opts);
                  const modeNote = opts.flap_interval_sec
                    ? ` (flapping every ${opts.flap_interval_sec}s${opts.duration_sec ? ` for ${opts.duration_sec}s` : ""})`
                    : opts.duration_sec
                    ? ` (auto-recover in ${opts.duration_sec}s)`
                    : "";
                  notify(
                    `Injected fault '${scId}'${modeNote} — ${res.traps_sent.length} trap(s) dispatched`
                  );
                  await refreshDeviceDetail(deviceDetail.id);
                }}
                onRecover={async (scId, emitTrap) => {
                  await api.recoverScenario(deviceDetail.id, scId, emitTrap);
                  notify(`Recovered scenario '${scId}'`);
                  await refreshDeviceDetail(deviceDetail.id);
                }}
                onResetAll={async () => {
                  await api.resetDevice(deviceDetail.id);
                  notify("Restored all OIDs to baseline values");
                  await refreshDeviceDetail(deviceDetail.id);
                }}
                onUpdateChaos={async (payload: DeviceChaosUpdate) => {
                  const updated = await api.updateChaos(deviceDetail.id, payload);
                  setDeviceDetail(updated);
                  notify(
                    updated.chaos?.blackhole
                      ? `Blackhole ENABLED on ${deviceDetail.name} (silent UDP drop)`
                      : `Updated network chaos on ${deviceDetail.name}`
                  );
                }}
                onUpsertThreshold={async (payload: ThresholdRuleUpsertRequest) => {
                  await api.upsertThreshold(deviceDetail.id, payload);
                  notify(`Saved threshold rule '${payload.name}'`);
                  await refreshDeviceDetail(deviceDetail.id);
                }}
                onDeleteThreshold={async (ruleId: string) => {
                  await api.deleteThreshold(deviceDetail.id, ruleId);
                  notify("Deleted threshold rule");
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
                device={deviceDetail}
                onSave={async (payload) => {
                  await api.updateCredentials(deviceDetail.id, payload);
                  notify("Credentials saved & SNMP agent reloaded");
                  await refreshDeviceDetail(deviceDetail.id);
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
            <ProfileEditor onNotify={notify} onProfilesChanged={refreshProfiles} />
          </div>
        )}
      </main>

      {/* Add Device Modal */}
      {showAddModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4">
          <form
            onSubmit={handleCreateDevice}
            className="w-full max-w-md rounded-xl border border-[#2a3954] bg-[#111827] p-5 space-y-4"
          >
            <div className="flex items-center justify-between">
              <h3 className="text-base font-bold text-white">Add New Simulated Device</h3>
              <button
                type="button"
                onClick={() => setShowAddModal(false)}
                className="text-slate-400 hover:text-white"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="space-y-3 text-xs">
              <div>
                <label className="text-slate-400">Device ID (unique slug)</label>
                <input
                  required
                  value={newDev.id}
                  onChange={(e) => setNewDev({ ...newDev, id: e.target.value })}
                  placeholder="e.g. f5-lb-02"
                  className="mt-1 w-full rounded-lg border border-[#2a3954] bg-[#0c121e] px-3 py-2 font-mono text-slate-100"
                />
              </div>
              <div>
                <label className="text-slate-400">Display Name</label>
                <input
                  required
                  value={newDev.name}
                  onChange={(e) => setNewDev({ ...newDev, name: e.target.value })}
                  placeholder="e.g. F5 BIG-IP DR 02"
                  className="mt-1 w-full rounded-lg border border-[#2a3954] bg-[#0c121e] px-3 py-2 text-slate-100"
                />
              </div>
              <div>
                <label className="text-slate-400">Vendor Profile Template</label>
                <select
                  value={newDev.profile}
                  onChange={(e) => setNewDev({ ...newDev, profile: e.target.value })}
                  className="mt-1 w-full rounded-lg border border-[#2a3954] bg-[#0c121e] px-3 py-2 text-slate-100"
                >
                  {profiles.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.vendor} — {p.device_type} ({p.id})
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="text-slate-400">UDP Listening Port</label>
                <input
                  type="number"
                  required
                  value={newDev.port}
                  onChange={(e) => setNewDev({ ...newDev, port: Number(e.target.value) })}
                  className="mt-1 w-full rounded-lg border border-[#2a3954] bg-[#0c121e] px-3 py-2 font-mono text-slate-100"
                />
              </div>
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setShowAddModal(false)}
                className="rounded-lg bg-slate-800 px-3.5 py-2 text-xs text-slate-300"
              >
                Cancel
              </button>
              <button
                type="submit"
                className="rounded-lg bg-sky-600 px-4 py-2 text-xs font-semibold text-white hover:bg-sky-500"
              >
                Create & Start Agent
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Edit Device Modal */}
      {showEditModal && deviceDetail && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4">
          <form
            onSubmit={handleUpdateDevice}
            className="w-full max-w-md rounded-xl border border-[#2a3954] bg-[#111827] p-5 space-y-4"
          >
            <div className="flex items-center justify-between">
              <h3 className="text-base font-bold text-white">Edit Device ({deviceDetail.id})</h3>
              <button
                type="button"
                onClick={() => setShowEditModal(false)}
                className="text-slate-400 hover:text-white"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="space-y-3 text-xs">
              <div>
                <label className="text-slate-400">Display Name</label>
                <input
                  required
                  value={editDev.name}
                  onChange={(e) => setEditDev({ ...editDev, name: e.target.value })}
                  className="mt-1 w-full rounded-lg border border-[#2a3954] bg-[#0c121e] px-3 py-2 text-slate-100"
                />
              </div>
              <div className="grid grid-cols-2 gap-2.5">
                <div>
                  <label className="text-slate-400">
                    Bind IP {simMode === "hub" && <span className="text-[10px] text-slate-500">(Docker)</span>}
                  </label>
                  <input
                    required
                    disabled={simMode === "hub"}
                    value={editDev.bind_ip}
                    onChange={(e) => setEditDev({ ...editDev, bind_ip: e.target.value })}
                    className="mt-1 w-full rounded-lg border border-[#2a3954] bg-[#0c121e] px-3 py-2 font-mono text-slate-100 disabled:opacity-50"
                  />
                </div>
                <div>
                  <label className="text-slate-400">Display IP</label>
                  <input
                    required
                    value={editDev.display_ip}
                    onChange={(e) => setEditDev({ ...editDev, display_ip: e.target.value })}
                    className="mt-1 w-full rounded-lg border border-[#2a3954] bg-[#0c121e] px-3 py-2 font-mono text-slate-100"
                  />
                </div>
              </div>
              <div>
                <label className="text-slate-400">
                  UDP Listening Port {simMode === "hub" && <span className="text-[10px] text-slate-500">(Container-managed)</span>}
                </label>
                <input
                  type="number"
                  min={1}
                  max={65535}
                  required
                  disabled={simMode === "hub"}
                  value={editDev.port}
                  onChange={(e) => setEditDev({ ...editDev, port: Number(e.target.value) })}
                  className="mt-1 w-full rounded-lg border border-[#2a3954] bg-[#0c121e] px-3 py-2 font-mono text-slate-100 disabled:opacity-50"
                />
              </div>
              <label className="flex items-center gap-2 text-slate-300 pt-1">
                <input
                  type="checkbox"
                  checked={editDev.auto_start}
                  onChange={(e) => setEditDev({ ...editDev, auto_start: e.target.checked })}
                />
                Auto-start SNMP agent on server startup
              </label>
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setShowEditModal(false)}
                className="rounded-lg bg-slate-800 px-3.5 py-2 text-xs text-slate-300"
              >
                Cancel
              </button>
              <button
                type="submit"
                className="rounded-lg bg-sky-600 px-4 py-2 text-xs font-semibold text-white hover:bg-sky-500"
              >
                Save Changes
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Admin Token Unlock Modal */}
      {authRequired && !authenticated && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 backdrop-blur-sm p-4">
          <form
            onSubmit={handleUnlock}
            className="w-full max-w-sm rounded-xl border border-[#2a3954] bg-[#111827] p-6 space-y-4 shadow-2xl"
          >
            <div className="flex items-center gap-2.5">
              <div className="h-9 w-9 rounded-lg bg-sky-500/20 border border-sky-500/40 flex items-center justify-center">
                <Lock className="w-4 h-4 text-sky-400" />
              </div>
              <div>
                <h3 className="text-base font-bold text-white">Admin Authentication Required</h3>
                <p className="text-xs text-slate-400">Enter your SIM_ADMIN_TOKEN to unlock the dashboard.</p>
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
                className="mt-1 w-full rounded-lg border border-[#2a3954] bg-[#0c121e] px-3 py-2 font-mono text-xs text-slate-100"
              />
            </div>
            <button
              type="submit"
              className="w-full rounded-lg bg-sky-600 px-4 py-2 text-xs font-semibold text-white hover:bg-sky-500"
            >
              Unlock Control Plane
            </button>
          </form>
        </div>
      )}
    </div>
  );
}
