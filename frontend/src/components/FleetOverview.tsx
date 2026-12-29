import React, { useEffect, useMemo, useState } from "react";
import {
  Activity,
  AlertTriangle,
  CheckCircle2,
  HelpCircle,
  Info,
  LayoutGrid,
  LayoutList,
  Play,
  Plus,
  Radio,
  RotateCcw,
  Search,
  Server,
  Square,
  X,
} from "lucide-react";
import type { DeviceSummary } from "../api/client";
import { DeviceCard, DeviceCardSkeleton } from "./DeviceCard";
import { DeviceTable } from "./DeviceTable";

type StatusFilter = "all" | "online" | "stopped" | "faulted";
type ViewMode = "grid" | "table";

interface Props {
  devices: DeviceSummary[];
  loading: boolean;
  simMode: string;
  hasSharedPorts: boolean;
  isSinglePort161Mode: boolean;
  totalPolls: number;
  totalTraps: number;
  pollErrorCount: number;
  pollRealErrorCount: number;
  sampleEndpoint: string;
  quickStartDismissed: boolean;
  onDismissQuickStart: () => void;
  onOpenQuickStart: () => void;
  bulkBusy: string | null;
  findConflictHolder: (dev: DeviceSummary) => DeviceSummary | null;
  onSelectDevice: (id: string) => void;
  onToggleRun: (dev: DeviceSummary) => void;
  onAddDevice: () => void;
  onBulkStartAll: () => void;
  onBulkStopAll: () => void;
  onRecoverAllFaults: () => void;
  onOpenMonitor: () => void;
  onOpenTraps: () => void;
  onNotify: (msg: string) => void;
}

export const FleetOverview: React.FC<Props> = ({
  devices,
  loading,
  simMode,
  hasSharedPorts,
  isSinglePort161Mode,
  totalPolls,
  totalTraps,
  pollErrorCount,
  pollRealErrorCount,
  sampleEndpoint,
  quickStartDismissed,
  onDismissQuickStart,
  onOpenQuickStart,
  bulkBusy,
  findConflictHolder,
  onSelectDevice,
  onToggleRun,
  onAddDevice,
  onBulkStartAll,
  onBulkStopAll,
  onRecoverAllFaults,
  onOpenMonitor,
  onOpenTraps,
  onNotify,
}) => {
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

  const changeViewMode = (mode: ViewMode) => {
    setViewMode(mode);
    try {
      localStorage.setItem("netsim.viewMode", mode);
    } catch {
      // ignore storage errors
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

  const runningCount = devices.filter((d) => d.running).length;
  const stoppedCount = devices.length - runningCount;
  const faultedDevicesCount = devices.filter((d) => d.active_scenarios.length > 0).length;
  const faultCount = devices.reduce((acc, d) => acc + d.active_scenarios.length, 0);
  const onlinePct = devices.length > 0 ? Math.round((runningCount / devices.length) * 100) : 0;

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

  return (
    <div className="noc-container space-y-5">
      {/* Page Header & Actions */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold tracking-tight text-white">All Devices</h1>
          <p className="text-xs text-slate-400 mt-0.5">
            Select any simulated agent to control metrics, inject faults, or run live SNMP polls.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {faultCount > 0 && (
            <button
              type="button"
              disabled={bulkBusy !== null}
              onClick={onRecoverAllFaults}
              className="inline-flex items-center gap-1.5 rounded-lg border border-amber-500/40 bg-amber-500/15 px-3 py-1.5 text-xs font-semibold text-amber-200 hover:bg-amber-500/25 transition disabled:opacity-50"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              Recover Faults ({faultCount})
            </button>
          )}
          {stoppedCount > 0 && !hasSharedPorts && (
            <button
              type="button"
              disabled={bulkBusy !== null}
              onClick={onBulkStartAll}
              className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-500/35 bg-emerald-500/10 px-3 py-1.5 text-xs font-semibold text-emerald-300 hover:bg-emerald-500/20 transition disabled:opacity-50"
            >
              <Play className="w-3.5 h-3.5 fill-current" />
              Start All
            </button>
          )}
          {runningCount > 0 && (
            <button
              type="button"
              disabled={bulkBusy !== null}
              onClick={onBulkStopAll}
              className="inline-flex items-center gap-1.5 rounded-lg border border-noc-borderStrong bg-noc-surface px-3 py-1.5 text-xs font-medium text-slate-300 hover:border-rose-500/40 hover:bg-rose-500/10 hover:text-rose-300 transition disabled:opacity-50"
            >
              <Square className="w-3 h-3 fill-current" />
              Stop All
            </button>
          )}
          {simMode !== "hub" && (
            <button
              type="button"
              onClick={onAddDevice}
              className="inline-flex items-center gap-1.5 rounded-lg bg-sky-600 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-sky-500 transition"
            >
              <Plus className="w-3.5 h-3.5" /> Add Device
            </button>
          )}
        </div>
      </div>

      {/* Compact Dismissible Quick-Start Strip (persisted in localStorage) */}
      {!quickStartDismissed && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-sky-500/25 bg-sky-500/10 px-3.5 py-2 text-xs text-slate-200">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1 min-w-0">
            <HelpCircle className="w-3.5 h-3.5 text-sky-400 shrink-0" />
            <span className="font-semibold text-white">Quick Start:</span>
            <span className="text-slate-300">
              1. Pick a device · 2. Point your NMS at{" "}
              <code className="font-mono text-sky-300">{sampleEndpoint}</code> (v2c{" "}
              <code className="font-mono text-slate-200">public</code> / v3{" "}
              <code className="font-mono text-slate-200">snmpadmin</code>) · 3. Test faults &amp;
              traps
            </span>
          </div>
          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              onClick={onOpenQuickStart}
              className="rounded-md border border-sky-500/35 bg-sky-500/15 px-2 py-0.5 text-[11px] font-medium text-sky-200 hover:bg-sky-500/25 transition"
            >
              Full Guide
            </button>
            <button
              type="button"
              onClick={onDismissQuickStart}
              title="Dismiss quick start (reopen anytime via ? in the top bar)"
              aria-label="Dismiss quick start"
              className="rounded-md p-1 text-slate-400 hover:bg-noc-elevated hover:text-white transition"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>
      )}

      {/* Slim Shared-Port Notice (only when applicable) */}
      {hasSharedPorts && (
        <div className="flex items-center gap-2.5 rounded-xl border border-sky-500/30 bg-sky-500/10 px-3.5 py-2.5 text-xs text-sky-200">
          <Info className="w-4 h-4 text-sky-400 shrink-0" />
          <span>
            <strong className="text-white">Single-Active Port Mode:</strong> Only one agent can bind
            the same IP:port at once. Click <strong className="text-sky-300">Activate</strong> on
            any stopped device to switch automatically.
          </span>
        </div>
      )}

      {/* Compact 4-Card KPI Strip */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <div className="noc-card p-3.5">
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
              {isSinglePort161Mode ? ":161 mode" : `${onlinePct}%`}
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
          onClick={onOpenMonitor}
          className="noc-card text-left p-3.5 hover:border-noc-borderStrong hover:bg-noc-elevated/60 transition"
        >
          <div className="flex items-center justify-between text-[11px] font-medium text-slate-400">
            <span>SNMP Polls</span>
            <Activity className="w-3.5 h-3.5 text-sky-400" />
          </div>
          <div className="mt-1.5 flex items-baseline justify-between">
            <span className="text-xl font-bold font-mono tabular-nums text-white">
              {totalPolls.toLocaleString()}
            </span>
            {pollRealErrorCount > 0 ? (
              <span className="text-[11px] font-mono text-rose-400">
                {pollRealErrorCount} err
              </span>
            ) : pollErrorCount > 0 ? (
              <span
                className="text-[11px] font-mono text-amber-300"
                title="Auth/access or chaos test events — click to inspect"
              >
                {pollErrorCount} auth/test
              </span>
            ) : (
              <span className="text-[11px] text-sky-400/80">Traffic →</span>
            )}
          </div>
        </button>

        <button
          type="button"
          onClick={onOpenTraps}
          className="noc-card text-left p-3.5 hover:border-noc-borderStrong hover:bg-noc-elevated/60 transition"
        >
          <div className="flex items-center justify-between text-[11px] font-medium text-slate-400">
            <span>Traps Sent</span>
            <Radio className="w-3.5 h-3.5 text-amber-400" />
          </div>
          <div className="mt-1.5 flex items-baseline justify-between">
            <span className="text-xl font-bold font-mono tabular-nums text-white">
              {totalTraps.toLocaleString()}
            </span>
            <span className="text-[11px] text-amber-300/80">Traps →</span>
          </div>
        </button>
      </div>

      {/* Single-Row Clean Filter & View Bar */}
      <div className="flex flex-wrap items-center gap-2.5">
        <div className="relative flex-1 min-w-[200px]">
          <Search className="w-3.5 h-3.5 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Search devices by name, IP:port, platform..."
            className="w-full rounded-lg border border-noc-borderStrong bg-noc-surface pl-8 pr-7 py-1.5 text-xs text-slate-100 placeholder:text-slate-500 focus:border-sky-500"
          />
          {searchQuery && (
            <button
              type="button"
              onClick={() => setSearchQuery("")}
              aria-label="Clear search"
              className="absolute right-2 top-1/2 -translate-y-1/2 text-slate-500 hover:text-slate-200"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          )}
        </div>

        <div className="flex items-center rounded-lg border border-noc-border bg-noc-surface p-0.5 text-xs">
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
              className={`inline-flex items-center gap-1 rounded-md px-2.5 py-1 font-medium transition ${
                statusFilter === st.id
                  ? st.id === "faulted"
                    ? "bg-amber-600 text-white"
                    : "bg-sky-600 text-white"
                  : "text-slate-400 hover:text-slate-200"
              }`}
            >
              <span>{st.label}</span>
              <span className="font-mono text-[10px] opacity-80 tabular-nums">{st.count}</span>
            </button>
          ))}
        </div>

        {vendorOptions.length > 2 && (
          <select
            aria-label="Filter by vendor"
            value={vendorFilter}
            onChange={(e) => setVendorFilter(e.target.value)}
            className="rounded-lg border border-noc-borderStrong bg-noc-surface px-2.5 py-1.5 text-xs text-slate-200"
          >
            {vendorOptions.map((v) => (
              <option key={v} value={v}>
                {v === "All" ? "All Vendors" : v}
              </option>
            ))}
          </select>
        )}

        {roleOptions.length > 2 && (
          <select
            aria-label="Filter by role"
            value={roleFilter}
            onChange={(e) => setRoleFilter(e.target.value)}
            className="rounded-lg border border-noc-borderStrong bg-noc-surface px-2.5 py-1.5 text-xs text-slate-200"
          >
            {roleOptions.map((r) => (
              <option key={r} value={r}>
                {r === "All" ? "All Roles" : r}
              </option>
            ))}
          </select>
        )}

        {hasActiveFilters && (
          <button
            type="button"
            onClick={clearFilters}
            className="text-xs font-medium text-sky-400 hover:text-sky-300 hover:underline px-1"
          >
            Reset
          </button>
        )}

        <div
          className="flex items-center rounded-lg border border-noc-border bg-noc-surface p-0.5 ml-auto"
          role="group"
          aria-label="Fleet layout view"
        >
          <button
            type="button"
            onClick={() => changeViewMode("grid")}
            title="Card Grid View"
            aria-label="Card Grid View"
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
            title="Table View"
            aria-label="Table View"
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

      {/* Fleet Grid / Table / States */}
      {loading ? (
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
              <h2 className="text-sm font-semibold text-slate-100">
                No simulated devices configured
              </h2>
              <p className="text-xs text-slate-400 max-w-md mx-auto">
                Spin up a Cisco, F5, or Check Point SNMP agent to start testing NMS polling and
                traps.
              </p>
              {simMode !== "hub" && (
                <button
                  type="button"
                  onClick={onAddDevice}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-sky-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-sky-500"
                >
                  <Plus className="w-4 h-4" /> Add Simulated Device
                </button>
              )}
            </>
          ) : (
            <>
              <h2 className="text-sm font-semibold text-slate-100">
                No devices match your filters
              </h2>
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
          findConflictHolder={findConflictHolder}
          onSelect={onSelectDevice}
          onToggleRun={onToggleRun}
          onNotify={onNotify}
        />
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
          {filteredDevices.map((d) => (
            <DeviceCard
              key={d.id}
              device={d}
              onSelect={onSelectDevice}
              onToggleRun={onToggleRun}
              onNotify={onNotify}
              portConflictHolder={!d.running ? findConflictHolder(d) : null}
            />
          ))}
        </div>
      )}
    </div>
  );
};
