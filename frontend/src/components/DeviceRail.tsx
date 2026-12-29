import React, { useMemo, useState } from "react";
import {
  AlertTriangle,
  LayoutGrid,
  PanelLeftClose,
  PanelLeftOpen,
  Plus,
  Search,
  WifiOff,
  X,
} from "lucide-react";
import type { DeviceSummary } from "../api/client";
import { DeviceIcon } from "./DeviceCard";

interface Props {
  devices: DeviceSummary[];
  loading: boolean;
  view: "fleet" | "device";
  selectedDeviceId: string | null;
  simMode: string;
  collapsed: boolean;
  mobileOpen: boolean;
  onToggleCollapse: () => void;
  onCloseMobile: () => void;
  onSelectFleet: () => void;
  onSelectDevice: (deviceId: string) => void;
  onAddDevice: () => void;
}

export const DeviceRail: React.FC<Props> = ({
  devices,
  loading,
  view,
  selectedDeviceId,
  simMode,
  collapsed,
  mobileOpen,
  onToggleCollapse,
  onCloseMobile,
  onSelectFleet,
  onSelectDevice,
  onAddDevice,
}) => {
  const [query, setQuery] = useState("");

  const filteredDevices = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return devices;
    return devices.filter((d) =>
      `${d.name} ${d.id} ${d.vendor} ${d.device_type} :${d.port}`.toLowerCase().includes(q)
    );
  }, [devices, query]);

  const runningCount = useMemo(() => devices.filter((d) => d.running).length, [devices]);

  const renderContent = (compact: boolean) => (
    <div className="flex h-full flex-col">
      {/* Rail Header: Fleet Overview button + Add Device + Collapse */}
      <div
        className={`border-b border-noc-border ${
          compact ? "flex flex-col items-center gap-2 p-2.5" : "p-3 space-y-2.5"
        }`}
      >
        <div className={`flex items-center gap-1.5 ${compact ? "flex-col w-full" : "w-full"}`}>
          <button
            type="button"
            onClick={() => {
              onSelectFleet();
              onCloseMobile();
            }}
            title={compact ? `All Devices (${runningCount}/${devices.length} online)` : undefined}
            className={`flex items-center rounded-lg text-xs font-semibold transition ${
              compact
                ? "w-full justify-center p-2"
                : "flex-1 justify-between px-2.5 py-2"
            } ${
              view === "fleet"
                ? "bg-sky-500/15 text-sky-300 border border-sky-500/30"
                : "border border-transparent text-slate-300 hover:bg-noc-elevated hover:text-white"
            }`}
          >
            <span className="flex items-center gap-2 min-w-0">
              <LayoutGrid className="w-4 h-4 shrink-0" />
              {!compact && <span className="truncate">All Devices</span>}
            </span>
            {!compact && (
              <span className="rounded-md bg-noc-inset border border-noc-border px-1.5 py-0.5 font-mono text-[10px] text-slate-300 tabular-nums">
                {runningCount}/{devices.length}
              </span>
            )}
          </button>

          {simMode !== "hub" && (
            <button
              type="button"
              onClick={() => {
                onAddDevice();
                onCloseMobile();
              }}
              title="Add Simulated Device"
              aria-label="Add Simulated Device"
              className={`flex items-center justify-center rounded-lg border border-noc-borderStrong bg-noc-inset text-slate-300 hover:border-sky-500/50 hover:bg-sky-500/15 hover:text-sky-300 transition ${
                compact ? "w-full p-2" : "h-8 w-8 shrink-0"
              }`}
            >
              <Plus className="w-4 h-4" />
            </button>
          )}

          {!compact && (
            <button
              type="button"
              onClick={onToggleCollapse}
              title="Collapse device list"
              aria-label="Collapse device list"
              className="hidden lg:flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-slate-500 hover:bg-noc-elevated hover:text-slate-200 transition"
            >
              <PanelLeftClose className="w-4 h-4" />
            </button>
          )}
        </div>

        {!compact && devices.length > 5 && (
          <div className="relative">
            <Search className="w-3.5 h-3.5 text-slate-500 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Filter devices..."
              aria-label="Filter devices in sidebar"
              className="w-full rounded-lg border border-noc-border bg-noc-inset pl-8 pr-7 py-1.5 text-xs text-slate-200 placeholder:text-slate-500 focus:border-sky-500"
            />
            {query && (
              <button
                type="button"
                onClick={() => setQuery("")}
                aria-label="Clear sidebar device filter"
                className="absolute right-2 top-1/2 -translate-y-1/2 text-slate-500 hover:text-slate-200"
              >
                <X className="w-3 h-3" />
              </button>
            )}
          </div>
        )}
      </div>

      {compact && (
        <div className="hidden lg:flex justify-center py-2 border-b border-noc-border/60">
          <button
            type="button"
            onClick={onToggleCollapse}
            title="Expand device list"
            aria-label="Expand device list"
            className="rounded-lg p-1.5 text-slate-500 hover:bg-noc-elevated hover:text-slate-200 transition"
          >
            <PanelLeftOpen className="w-4 h-4" />
          </button>
        </div>
      )}

      {/* Device List */}
      <div className={`flex-1 overflow-y-auto ${compact ? "p-2 space-y-1.5" : "p-2.5 space-y-1"}`}>
        {!compact && (
          <div className="px-2 pb-1 text-[10px] font-semibold uppercase tracking-wider text-slate-500">
            Simulated Agents
          </div>
        )}

        {loading && devices.length === 0 ? (
          <div className="space-y-1.5 animate-pulse">
            {Array.from({ length: 6 }).map((_, idx) => (
              <div key={idx} className="h-11 rounded-lg bg-noc-surface" />
            ))}
          </div>
        ) : filteredDevices.length === 0 ? (
          !compact && (
            <div className="px-2 py-6 text-center text-xs text-slate-500">
              {devices.length === 0 ? "No devices configured" : "No matching devices"}
            </div>
          )
        ) : (
          filteredDevices.map((d) => {
            const active = view === "device" && selectedDeviceId === d.id;
            const unreachable = d.reachable === false;
            const hasFault = d.active_scenarios.length > 0;
            const hasBlackhole = Boolean(d.chaos?.blackhole);

            if (compact) {
              return (
                <button
                  key={d.id}
                  type="button"
                  disabled={unreachable}
                  onClick={() => onSelectDevice(d.id)}
                  title={`${d.name} (${d.running ? "Online" : "Stopped"} · UDP :${d.port})${
                    hasFault ? ` · ${d.active_scenarios.length} fault(s)` : ""
                  }`}
                  className={`relative flex w-full items-center justify-center rounded-lg p-2 transition ${
                    active
                      ? "bg-sky-500/15 text-sky-300 border border-sky-500/35"
                      : "border border-transparent text-slate-400 hover:bg-noc-elevated hover:text-slate-200"
                  } ${unreachable ? "opacity-45 cursor-not-allowed" : ""}`}
                >
                  <DeviceIcon role={d.device_type} className="w-4 h-4" />
                  <span
                    className={`absolute bottom-1.5 right-1.5 h-2 w-2 rounded-full border border-noc-sidebar ${
                      unreachable
                        ? "bg-rose-400"
                        : hasFault || hasBlackhole
                        ? "bg-amber-400"
                        : d.running
                        ? "bg-emerald-400"
                        : "bg-slate-600"
                    }`}
                  />
                </button>
              );
            }

            return (
              <button
                key={d.id}
                type="button"
                disabled={unreachable}
                title={`${d.name} · ${d.vendor} ${d.device_type} · ${d.display_ip}:${d.port}`}
                onClick={() => {
                  onSelectDevice(d.id);
                  onCloseMobile();
                }}
                aria-current={active ? "true" : undefined}
                className={`group w-full flex items-start justify-between gap-2 rounded-lg px-2 py-2 text-left transition ${
                  active
                    ? "bg-sky-500/15 text-white border border-sky-500/35"
                    : "border border-transparent text-slate-300 hover:bg-noc-elevated/80 hover:text-white"
                } ${unreachable ? "opacity-50 cursor-not-allowed" : ""}`}
              >
                <div className="flex items-start gap-2 min-w-0">
                  <span
                    className={`mt-1 h-2 w-2 shrink-0 rounded-full ${
                      unreachable
                        ? "bg-rose-400"
                        : d.running
                        ? "bg-emerald-400"
                        : "bg-slate-600"
                    }`}
                    title={unreachable ? "Unreachable" : d.running ? "Online" : "Stopped"}
                  />
                  <div className="min-w-0">
                    <div
                      className={`text-xs font-medium leading-snug break-words ${
                        active ? "text-sky-200 font-semibold" : "text-slate-200"
                      }`}
                    >
                      {d.name}
                    </div>
                    <div className="flex items-center gap-1.5 text-[11px] text-slate-500 truncate mt-0.5">
                      <span>{d.vendor}</span>
                      <span>·</span>
                      <span className="truncate">{d.device_type}</span>
                    </div>
                  </div>
                </div>

                <div className="flex items-center gap-1 shrink-0 pt-0.5">
                  {hasBlackhole && (
                    <span title="Blackhole active" className="text-amber-400">
                      <WifiOff className="w-3 h-3" />
                    </span>
                  )}
                  {hasFault && (
                    <span
                      title={`${d.active_scenarios.length} active fault(s)`}
                      className="inline-flex items-center gap-0.5 rounded-full bg-amber-500/20 border border-amber-500/35 px-1.5 py-px font-mono text-[10px] font-semibold text-amber-300"
                    >
                      <AlertTriangle className="w-2.5 h-2.5" />
                      {d.active_scenarios.length}
                    </span>
                  )}
                  <span
                    className={`font-mono text-[10px] tabular-nums ${
                      active ? "text-sky-300" : "text-slate-500"
                    }`}
                  >
                    :{d.port}
                  </span>
                </div>
              </button>
            );
          })
        )}
      </div>
    </div>
  );

  return (
    <>
      {/* Desktop Sticky Rail */}
      <aside
        aria-label="Simulated devices"
        className={`hidden lg:flex shrink-0 flex-col border-r border-noc-border bg-noc-sidebar sticky top-14 h-[calc(100vh-3.5rem)] transition-[width] duration-150 ${
          collapsed ? "w-[60px]" : "w-64"
        }`}
      >
        {renderContent(collapsed)}
      </aside>

      {/* Mobile Slide-Over Rail */}
      {mobileOpen && (
        <div
          className="lg:hidden fixed inset-0 z-40 flex bg-black/65 backdrop-blur-[2px]"
          onClick={onCloseMobile}
        >
          <aside
            onClick={(e) => e.stopPropagation()}
            className="w-72 max-w-[85vw] bg-noc-sidebar border-r border-noc-border flex flex-col h-full shadow-2xl"
          >
            <div className="flex items-center justify-between border-b border-noc-border px-3.5 py-2.5">
              <span className="text-xs font-semibold text-slate-200">Devices</span>
              <button
                type="button"
                onClick={onCloseMobile}
                aria-label="Close device list"
                className="rounded-lg p-1 text-slate-400 hover:bg-noc-elevated hover:text-white"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="flex-1 min-h-0">{renderContent(false)}</div>
          </aside>
        </div>
      )}
    </>
  );
};
