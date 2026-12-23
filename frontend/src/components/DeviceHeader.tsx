import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  ArrowRightLeft,
  Check,
  ChevronDown,
  MoreHorizontal,
  Pencil,
  Play,
  Square,
  Trash2,
} from "lucide-react";
import type { DeviceDetail, DeviceSummary } from "../api/client";

interface Props {
  device: DeviceDetail;
  devices: DeviceSummary[];
  conflictHolder: DeviceSummary | null;
  simMode: string;
  onSelectDevice: (deviceId: string) => void;
  onToggleRun: () => Promise<void>;
  onEdit: () => void;
  onDelete: () => void;
}

export const DeviceHeader: React.FC<Props> = ({
  device,
  devices,
  conflictHolder,
  simMode,
  onSelectDevice,
  onToggleRun,
  onEdit,
  onDelete,
}) => {
  const [switcherOpen, setSwitcherOpen] = useState(false);
  const [highlightedIdx, setHighlightedIdx] = useState(0);
  const [menuOpen, setMenuOpen] = useState(false);
  const [toggleBusy, setToggleBusy] = useState(false);

  const switcherRef = useRef<HTMLDivElement | null>(null);
  const switcherTriggerRef = useRef<HTMLButtonElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const menuTriggerRef = useRef<HTMLButtonElement | null>(null);

  const switchableDevices = useMemo(
    () => devices.filter((d) => d.reachable !== false),
    [devices]
  );
  const canSwitch = switchableDevices.length > 1;

  // Close menus on device change
  useEffect(() => {
    setSwitcherOpen(false);
    setMenuOpen(false);
  }, [device.id]);

  // Close menus on click outside or Escape
  useEffect(() => {
    if (!switcherOpen && !menuOpen) return;

    const handleMouseDown = (e: MouseEvent) => {
      const target = e.target as Node;
      if (switcherOpen && switcherRef.current && !switcherRef.current.contains(target)) {
        setSwitcherOpen(false);
      }
      if (menuOpen && menuRef.current && !menuRef.current.contains(target)) {
        setMenuOpen(false);
      }
    };

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        if (switcherOpen) {
          setSwitcherOpen(false);
          switcherTriggerRef.current?.focus();
        }
        if (menuOpen) {
          setMenuOpen(false);
          menuTriggerRef.current?.focus();
        }
      }
    };

    document.addEventListener("mousedown", handleMouseDown);
    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("mousedown", handleMouseDown);
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [switcherOpen, menuOpen]);

  const openSwitcher = () => {
    setMenuOpen(false);
    const currentIdx = switchableDevices.findIndex((d) => d.id === device.id);
    setHighlightedIdx(currentIdx >= 0 ? currentIdx : 0);
    setSwitcherOpen(true);
  };

  const handleSelectOption = (targetId: string) => {
    setSwitcherOpen(false);
    if (targetId !== device.id) {
      onSelectDevice(targetId);
    }
    switcherTriggerRef.current?.focus();
  };

  const handleSwitcherKeyDown = (e: React.KeyboardEvent<HTMLButtonElement>) => {
    if (!canSwitch) return;
    if (!switcherOpen) {
      if (e.key === "ArrowDown" || e.key === "ArrowUp" || e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        openSwitcher();
      }
      return;
    }

    if (e.key === "ArrowDown") {
      e.preventDefault();
      setHighlightedIdx((idx) => (idx + 1) % switchableDevices.length);
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setHighlightedIdx((idx) => (idx - 1 + switchableDevices.length) % switchableDevices.length);
    } else if (e.key === "Home") {
      e.preventDefault();
      setHighlightedIdx(0);
    } else if (e.key === "End") {
      e.preventDefault();
      setHighlightedIdx(switchableDevices.length - 1);
    } else if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      const target = switchableDevices[highlightedIdx];
      if (target) handleSelectOption(target.id);
    } else if (e.key === "Tab") {
      setSwitcherOpen(false);
    }
  };

  const handleLifecycleClick = async () => {
    if (toggleBusy) return;
    setToggleBusy(true);
    try {
      await onToggleRun();
    } finally {
      setToggleBusy(false);
    }
  };

  return (
    <div className="flex flex-wrap items-start justify-between gap-3">
      {/* Left: Single Device Switcher Combobox H1 + Inline Status/Vendor Badges + Subtitle */}
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-2">
          <div ref={switcherRef} className="relative min-w-0 max-w-full">
            {canSwitch ? (
              <h1 className="m-0 min-w-0 max-w-full">
                <button
                  ref={switcherTriggerRef}
                  type="button"
                  role="combobox"
                  aria-label="Switch simulated device"
                  aria-haspopup="listbox"
                  aria-expanded={switcherOpen}
                  aria-controls="device-switcher-listbox"
                  onClick={() => (switcherOpen ? setSwitcherOpen(false) : openSwitcher())}
                  onKeyDown={handleSwitcherKeyDown}
                  className={`group -ml-2 inline-flex max-w-full items-center gap-1.5 rounded-lg border px-2 py-0.5 text-xl font-bold tracking-tight text-white transition ${
                    switcherOpen
                      ? "border-noc-borderStrong bg-noc-surface"
                      : "border-transparent bg-transparent hover:border-noc-borderStrong hover:bg-noc-surface/80"
                  }`}
                >
                  <span className="truncate" title={device.name}>
                    {device.name}
                  </span>
                  <ChevronDown
                    className={`w-4 h-4 shrink-0 text-slate-400 transition-transform duration-150 group-hover:text-slate-200 ${
                      switcherOpen ? "rotate-180 text-slate-200" : ""
                    }`}
                  />
                </button>
              </h1>
            ) : (
              <h1
                className="text-xl font-bold tracking-tight text-white truncate"
                title={device.name}
              >
                {device.name}
              </h1>
            )}

            {canSwitch && switcherOpen && (
              <div
                id="device-switcher-listbox"
                role="listbox"
                aria-label="Simulated devices"
                className="animate-fade-scale-in absolute left-0 top-full z-40 mt-1.5 w-80 max-w-[calc(100vw-2rem)] rounded-xl border border-noc-borderStrong bg-noc-surface p-1.5 shadow-2xl"
              >
                <div className="px-2.5 py-1 text-[10px] font-semibold uppercase tracking-wider text-slate-500">
                  Switch Device ({switchableDevices.length})
                </div>
                <div className="max-h-72 overflow-y-auto space-y-0.5">
                  {switchableDevices.map((d, idx) => {
                    const isSelected = d.id === device.id;
                    const isHighlighted = idx === highlightedIdx;
                    const faultCount = d.active_scenarios.length;
                    return (
                      <button
                        key={d.id}
                        type="button"
                        role="option"
                        aria-selected={isSelected}
                        onMouseEnter={() => setHighlightedIdx(idx)}
                        onClick={() => handleSelectOption(d.id)}
                        className={`w-full flex items-center justify-between gap-2 rounded-lg px-2.5 py-2 text-left text-xs transition ${
                          isSelected
                            ? "bg-sky-500/15 text-sky-200"
                            : isHighlighted
                            ? "bg-noc-elevated text-slate-100"
                            : "text-slate-300 hover:bg-noc-elevated/80"
                        }`}
                      >
                        <div className="flex items-center gap-2 min-w-0">
                          <span
                            className={`h-2 w-2 shrink-0 rounded-full ${
                              d.running ? "bg-emerald-400" : "bg-slate-500"
                            }`}
                            title={d.running ? "Online" : "Stopped"}
                          />
                          <div className="min-w-0">
                            <div className="font-semibold truncate" title={d.name}>
                              {d.name}
                            </div>
                            <div className="flex items-center gap-1.5 text-[11px] text-slate-400 truncate">
                              <span className="font-mono">:{d.port}</span>
                              <span>·</span>
                              <span className="truncate">
                                {d.vendor} {d.device_type}
                              </span>
                            </div>
                          </div>
                        </div>

                        <div className="flex items-center gap-1.5 shrink-0">
                          {faultCount > 0 && (
                            <span className="inline-flex items-center gap-0.5 rounded-full border border-amber-500/35 bg-amber-500/15 px-1.5 py-0.5 text-[10px] font-medium text-amber-300">
                              <AlertTriangle className="w-2.5 h-2.5" />
                              {faultCount}
                            </span>
                          )}
                          {isSelected && <Check className="w-3.5 h-3.5 text-sky-400" />}
                        </div>
                      </button>
                    );
                  })}
                </div>
              </div>
            )}
          </div>

          <span
            className={`inline-flex shrink-0 items-center gap-1.5 rounded-full border px-2 py-0.5 text-[10px] font-semibold ${
              device.running
                ? "border-emerald-500/35 bg-emerald-500/15 text-emerald-300"
                : "border-slate-700 bg-slate-800 text-slate-400"
            }`}
          >
            <span
              className={`h-1.5 w-1.5 rounded-full ${
                device.running ? "bg-emerald-400" : "bg-slate-500"
              }`}
            />
            {device.running ? "Online" : "Stopped"}
          </span>

          <span className="shrink-0 rounded-md border border-noc-borderStrong bg-noc-inset px-2 py-0.5 text-xs font-medium text-slate-300">
            {device.vendor} · {device.device_type}
          </span>
        </div>

        <p className="text-xs text-slate-400 mt-0.5 truncate" title={device.platform}>
          {device.platform}
        </p>
      </div>

      {/* Right: Lone Primary Lifecycle Button + Overflow Menu (⋯) */}
      <div className="flex items-center gap-2 shrink-0">
        <button
          type="button"
          disabled={toggleBusy}
          onClick={handleLifecycleClick}
          className={`inline-flex items-center gap-1.5 rounded-lg px-3.5 py-1.5 text-xs font-semibold transition disabled:opacity-50 ${
            device.running
              ? "bg-rose-600/90 hover:bg-rose-600 text-white"
              : conflictHolder
              ? "bg-sky-600 hover:bg-sky-500 text-white"
              : "bg-emerald-600 hover:bg-emerald-500 text-white"
          }`}
        >
          {device.running ? (
            <>
              <Square className="w-3 h-3 fill-current" /> Stop Agent
            </>
          ) : conflictHolder ? (
            <>
              <ArrowRightLeft className="w-3.5 h-3.5" /> Activate on UDP :{device.port}
            </>
          ) : (
            <>
              <Play className="w-3 h-3 fill-current" /> Start Agent
            </>
          )}
        </button>

        <div ref={menuRef} className="relative">
          <button
            ref={menuTriggerRef}
            type="button"
            aria-label="More device actions"
            aria-haspopup="menu"
            aria-expanded={menuOpen}
            onClick={() => {
              setSwitcherOpen(false);
              setMenuOpen((open) => !open);
            }}
            className={`rounded-lg border p-1.5 transition ${
              menuOpen
                ? "border-noc-borderStrong bg-noc-elevated text-white"
                : "border-noc-borderStrong bg-noc-surface text-slate-300 hover:bg-noc-elevated hover:text-white"
            }`}
            title="More device actions"
          >
            <MoreHorizontal className="w-4 h-4" />
          </button>

          {menuOpen && (
            <div
              role="menu"
              aria-label="Device actions"
              className="animate-fade-scale-in absolute right-0 top-full z-40 mt-1.5 w-48 rounded-xl border border-noc-borderStrong bg-noc-surface p-1 shadow-2xl"
            >
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  setMenuOpen(false);
                  onEdit();
                }}
                className="w-full flex items-center gap-2 rounded-lg px-2.5 py-2 text-left text-xs font-medium text-slate-200 hover:bg-noc-elevated hover:text-white transition"
              >
                <Pencil className="w-3.5 h-3.5 text-slate-400" />
                Edit Device Settings
              </button>

              {simMode !== "hub" && (
                <>
                  <div role="separator" className="my-1 border-t border-noc-border" />
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setMenuOpen(false);
                      onDelete();
                    }}
                    className="w-full flex items-center gap-2 rounded-lg px-2.5 py-2 text-left text-xs font-medium text-rose-400 hover:bg-rose-500/15 hover:text-rose-300 transition"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                    Delete Agent
                  </button>
                </>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
