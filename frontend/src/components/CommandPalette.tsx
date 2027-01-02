import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  Activity,
  AlertTriangle,
  ArrowRight,
  FileCode2,
  LayoutGrid,
  Plus,
  Radio,
  RotateCcw,
  Search,
  Server,
  Settings,
  X,
} from "lucide-react";
import type { DeviceSummary } from "../api/client";
import { COLOR_SCHEMES, type ColorSchemeId } from "../utils/themes";

export interface PaletteItem {
  id: string;
  group: "Devices" | "Navigate" | "Actions" | "Color Scheme";
  label: string;
  subtitle?: string;
  badge?: string;
  badgeTone?: "emerald" | "slate" | "amber";
  icon: React.ReactNode;
  keywords: string;
  onSelect: () => void;
}

interface Props {
  open: boolean;
  devices: DeviceSummary[];
  simMode: string;
  faultCount: number;
  colorScheme: ColorSchemeId;
  onClose: () => void;
  onSelectDevice: (id: string) => void;
  onSelectFleet: () => void;
  onSelectPage: (page: "traps" | "monitor" | "profiles" | "settings") => void;
  onSelectColorScheme: (scheme: ColorSchemeId) => void;
  onAddDevice: () => void;
  onRecoverAllFaults: () => void;
}

export const CommandPalette: React.FC<Props> = ({
  open,
  devices,
  simMode,
  faultCount,
  colorScheme,
  onClose,
  onSelectDevice,
  onSelectFleet,
  onSelectPage,
  onSelectColorScheme,
  onAddDevice,
  onRecoverAllFaults,
}) => {
  const [query, setQuery] = useState("");
  const [activeIdx, setActiveIdx] = useState(0);
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (open) {
      setQuery("");
      setActiveIdx(0);
      requestAnimationFrame(() => inputRef.current?.focus());
    }
  }, [open]);

  const allItems = useMemo<PaletteItem[]>(() => {
    const items: PaletteItem[] = [];

    for (const d of devices) {
      if (d.reachable === false) continue;
      items.push({
        id: `dev:${d.id}`,
        group: "Devices",
        label: d.name,
        subtitle: `${d.vendor} ${d.device_type} · UDP :${d.port}`,
        badge:
          d.active_scenarios.length > 0
            ? `${d.active_scenarios.length} fault${d.active_scenarios.length > 1 ? "s" : ""}`
            : d.running
            ? "Online"
            : "Stopped",
        badgeTone:
          d.active_scenarios.length > 0 ? "amber" : d.running ? "emerald" : "slate",
        icon: <Server className="w-4 h-4 text-sky-400" />,
        keywords: `${d.name} ${d.id} ${d.vendor} ${d.device_type} ${d.platform} ${d.port}`,
        onSelect: () => onSelectDevice(d.id),
      });
    }

    items.push(
      {
        id: "nav:fleet",
        group: "Navigate",
        label: "All Devices (Fleet Overview)",
        subtitle: "Manage all agents, KPIs, and bulk actions",
        icon: <LayoutGrid className="w-4 h-4 text-slate-400" />,
        keywords: "fleet dashboard all devices overview",
        onSelect: onSelectFleet,
      },
      {
        id: "nav:traps",
        group: "Navigate",
        label: "Trap & Inform Studio",
        subtitle: "Configure NMS targets and send SNMPv2c/v3 traps",
        icon: <Radio className="w-4 h-4 text-amber-400" />,
        keywords: "traps informs studio targets nms send",
        onSelect: () => onSelectPage("traps"),
      },
      {
        id: "nav:monitor",
        group: "Navigate",
        label: "Live Traffic Monitor",
        subtitle: "Inspect incoming SNMP polls, auth errors, and log files",
        icon: <Activity className="w-4 h-4 text-sky-400" />,
        keywords: "traffic poll monitor logs debug snmp_traffic",
        onSelect: () => onSelectPage("monitor"),
      },
      {
        id: "nav:profiles",
        group: "Navigate",
        label: "YAML Device Profiles",
        subtitle: "Edit vendor profiles or import snmpwalk / .snmprec",
        icon: <FileCode2 className="w-4 h-4 text-slate-400" />,
        keywords: "yaml profiles import snmpwalk snmprec mib",
        onSelect: () => onSelectPage("profiles"),
      },
      {
        id: "nav:settings",
        group: "Navigate",
        label: "Settings",
        subtitle: "Runtime, trap receiver, logging, PySNMP debug, backup & reset",
        icon: <Settings className="w-4 h-4 text-sky-400" />,
        keywords: "settings config runtime logging debug pysnmp export import reset preferences security",
        onSelect: () => onSelectPage("settings"),
      }
    );

    if (simMode !== "hub") {
      items.push({
        id: "act:add",
        group: "Actions",
        label: "Add Simulated Device",
        subtitle: "Spawn a new UDP SNMP agent from a profile",
        icon: <Plus className="w-4 h-4 text-emerald-400" />,
        keywords: "add create new device agent",
        onSelect: onAddDevice,
      });
    }

    if (faultCount > 0) {
      items.push({
        id: "act:recover",
        group: "Actions",
        label: `Recover All Active Faults (${faultCount})`,
        subtitle: "Clear all active fault scenarios across devices",
        icon: <RotateCcw className="w-4 h-4 text-amber-400" />,
        keywords: "recover clear reset faults scenarios",
        onSelect: onRecoverAllFaults,
      });
    }

    for (const scheme of COLOR_SCHEMES) {
      items.push({
        id: `theme:${scheme.id}`,
        group: "Color Scheme",
        label: `Theme: ${scheme.name}`,
        subtitle: scheme.description,
        badge: scheme.id === colorScheme ? "Active" : undefined,
        badgeTone: "emerald",
        icon: (
          <span
            aria-hidden="true"
            className="flex h-4 w-4 items-center justify-center rounded border border-noc-borderStrong"
            style={{ backgroundColor: scheme.swatches[0] }}
          >
            <span
              className="h-2 w-2 rounded-full"
              style={{ backgroundColor: scheme.swatches[2] }}
            />
          </span>
        ),
        keywords: `theme color scheme palette appearance ${scheme.appearance} ${scheme.id} ${scheme.name} ${scheme.description}`,
        onSelect: () => onSelectColorScheme(scheme.id),
      });
    }

    return items;
  }, [
    devices,
    simMode,
    faultCount,
    colorScheme,
    onSelectDevice,
    onSelectFleet,
    onSelectPage,
    onSelectColorScheme,
    onAddDevice,
    onRecoverAllFaults,
  ]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return allItems;
    return allItems.filter(
      (item) =>
        item.label.toLowerCase().includes(q) ||
        item.keywords.toLowerCase().includes(q) ||
        (item.subtitle?.toLowerCase().includes(q) ?? false)
    );
  }, [allItems, query]);

  useEffect(() => {
    setActiveIdx(0);
  }, [query]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        onClose();
      } else if (e.key === "ArrowDown") {
        e.preventDefault();
        setActiveIdx((idx) => (filtered.length > 0 ? (idx + 1) % filtered.length : 0));
      } else if (e.key === "ArrowUp") {
        e.preventDefault();
        setActiveIdx((idx) =>
          filtered.length > 0 ? (idx - 1 + filtered.length) % filtered.length : 0
        );
      } else if (e.key === "Enter" && filtered[activeIdx]) {
        e.preventDefault();
        filtered[activeIdx].onSelect();
        onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, filtered, activeIdx, onClose]);

  if (!open) return null;

  let runningIndex = -1;
  const groups: ("Devices" | "Navigate" | "Actions" | "Color Scheme")[] = [
    "Devices",
    "Navigate",
    "Actions",
    "Color Scheme",
  ];

  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center bg-black/70 backdrop-blur-[2px] pt-[12vh] px-4"
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Quick switcher"
        onClick={(e) => e.stopPropagation()}
        className="animate-fade-scale-in w-full max-w-lg overflow-hidden rounded-xl border border-noc-borderStrong bg-noc-surface shadow-2xl"
      >
        <div className="flex items-center gap-2.5 border-b border-noc-border px-3.5 py-3">
          <Search className="w-4 h-4 text-slate-400 shrink-0" />
          <input
            ref={inputRef}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Jump to a device, section, or action..."
            className="flex-1 bg-transparent text-sm text-slate-100 placeholder:text-slate-500 focus:outline-none focus:ring-0"
          />
          <button
            type="button"
            onClick={onClose}
            aria-label="Close quick switcher"
            className="rounded p-1 text-slate-500 hover:bg-noc-elevated hover:text-slate-200"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="max-h-80 overflow-y-auto p-2 space-y-3">
          {filtered.length === 0 ? (
            <div className="py-10 text-center text-xs text-slate-500">
              No matching devices or actions.
            </div>
          ) : (
            groups.map((grp) => {
              const groupItems = filtered.filter((i) => i.group === grp);
              if (groupItems.length === 0) return null;
              return (
                <div key={grp} className="space-y-0.5">
                  <div className="px-2.5 pb-1 text-[10px] font-semibold uppercase tracking-wider text-slate-500">
                    {grp}
                  </div>
                  {groupItems.map((item) => {
                    runningIndex += 1;
                    const idx = runningIndex;
                    const selected = idx === activeIdx;
                    return (
                      <button
                        key={item.id}
                        type="button"
                        onMouseEnter={() => setActiveIdx(idx)}
                        onClick={() => {
                          item.onSelect();
                          onClose();
                        }}
                        className={`w-full flex items-center justify-between gap-3 rounded-lg px-2.5 py-2 text-left transition ${
                          selected
                            ? "bg-sky-500/15 text-white"
                            : "text-slate-300 hover:bg-noc-elevated/80"
                        }`}
                      >
                        <div className="flex items-center gap-2.5 min-w-0">
                          <span className="shrink-0">{item.icon}</span>
                          <div className="min-w-0">
                            <div className="text-xs font-medium truncate">{item.label}</div>
                            {item.subtitle && (
                              <div className="text-[11px] text-slate-500 truncate">
                                {item.subtitle}
                              </div>
                            )}
                          </div>
                        </div>

                        <div className="flex items-center gap-2 shrink-0">
                          {item.badge && (
                            <span
                              className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-medium ${
                                item.badgeTone === "amber"
                                  ? "bg-amber-500/20 text-amber-300"
                                  : item.badgeTone === "emerald"
                                  ? "bg-emerald-500/15 text-emerald-300"
                                  : "bg-slate-800 text-slate-400"
                              }`}
                            >
                              {item.badgeTone === "amber" && (
                                <AlertTriangle className="w-2.5 h-2.5" />
                              )}
                              {item.badge}
                            </span>
                          )}
                          {selected && <ArrowRight className="w-3.5 h-3.5 text-sky-400" />}
                        </div>
                      </button>
                    );
                  })}
                </div>
              );
            })
          )}
        </div>

        <div className="flex items-center justify-between border-t border-noc-border bg-noc-inset px-3.5 py-2 text-[11px] text-slate-500">
          <span>↑↓ Navigate · Enter Select</span>
          <span>Esc Close</span>
        </div>
      </div>
    </div>
  );
};
