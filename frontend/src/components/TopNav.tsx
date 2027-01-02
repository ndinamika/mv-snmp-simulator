import React, { useEffect, useRef, useState } from "react";
import {
  Activity,
  Check,
  FileCode2,
  HelpCircle,
  Info,
  LogOut,
  Menu,
  Palette,
  Radio,
  RefreshCw,
  Search,
  Server,
  Settings,
} from "lucide-react";
import type { WsStatus } from "../api/client";
import { COLOR_SCHEMES, type ColorSchemeId } from "../utils/themes";

export type TopSection = "devices" | "traps" | "monitor" | "profiles" | "settings";

interface Props {
  activeSection: TopSection;
  onSelectSection: (section: TopSection) => void;
  wsStatus: WsStatus;
  onReconnectWs: () => void;
  simMode: string;
  deviceCount: number;
  runningCount: number;
  faultCount: number;
  pollErrorCount: number;
  pollErrorTone?: "rose" | "amber";
  pollErrorTooltip?: string;
  isSinglePort161Mode: boolean;
  switchingMode: boolean;
  onSwitchPortMode: (mode: "single_161" | "multi_port") => void;
  authRequired: boolean;
  authenticated: boolean;
  onSignOut: () => void;
  onOpenCommandPalette: () => void;
  onOpenQuickStart: () => void;
  colorScheme: ColorSchemeId;
  onSelectColorScheme: (scheme: ColorSchemeId) => void;
  showMobileDeviceDrawerToggle?: boolean;
  onOpenMobileDeviceDrawer?: () => void;
}

export const TopNav: React.FC<Props> = ({
  activeSection,
  onSelectSection,
  wsStatus,
  onReconnectWs,
  simMode,
  deviceCount,
  runningCount,
  faultCount,
  pollErrorCount,
  pollErrorTone = "rose",
  pollErrorTooltip,
  isSinglePort161Mode,
  switchingMode,
  onSwitchPortMode,
  authRequired,
  authenticated,
  onSignOut,
  onOpenCommandPalette,
  onOpenQuickStart,
  colorScheme,
  onSelectColorScheme,
  showMobileDeviceDrawerToggle = false,
  onOpenMobileDeviceDrawer,
}) => {
  const [portInfoOpen, setPortInfoOpen] = useState(false);
  const portInfoRef = useRef<HTMLDivElement | null>(null);
  const [themeMenuOpen, setThemeMenuOpen] = useState(false);
  const themeMenuRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!portInfoOpen && !themeMenuOpen) return;
    const onMouseDown = (e: MouseEvent) => {
      if (portInfoOpen && portInfoRef.current && !portInfoRef.current.contains(e.target as Node)) {
        setPortInfoOpen(false);
      }
      if (themeMenuOpen && themeMenuRef.current && !themeMenuRef.current.contains(e.target as Node)) {
        setThemeMenuOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setPortInfoOpen(false);
        setThemeMenuOpen(false);
      }
    };
    document.addEventListener("mousedown", onMouseDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("mousedown", onMouseDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [portInfoOpen, themeMenuOpen]);

  const activeScheme = COLOR_SCHEMES.find((s) => s.id === colorScheme) ?? COLOR_SCHEMES[0];

  const wsBadge = {
    connected: { dot: "bg-emerald-400", text: "Live", cls: "text-emerald-300" },
    connecting: { dot: "bg-sky-400 animate-pulse", text: "Connecting", cls: "text-sky-300" },
    reconnecting: { dot: "bg-amber-400 animate-pulse", text: "Reconnecting", cls: "text-amber-300" },
    offline: { dot: "bg-rose-500", text: "Offline", cls: "text-rose-300" },
  }[wsStatus];

  const navItems: {
    id: TopSection;
    label: string;
    icon: React.FC<{ className?: string }>;
    badge?: number;
    badgeTone?: "amber" | "rose";
    badgeTitle?: string;
  }[] = [
    {
      id: "devices",
      label: "Devices",
      icon: Server,
      badge: faultCount > 0 ? faultCount : undefined,
      badgeTone: "amber",
      badgeTitle: faultCount > 0 ? `${faultCount} active fault scenario(s)` : undefined,
    },
    { id: "traps", label: "Traps", icon: Radio },
    {
      id: "monitor",
      label: "Traffic",
      icon: Activity,
      badge: pollErrorCount > 0 ? pollErrorCount : undefined,
      badgeTone: pollErrorTone,
      badgeTitle: pollErrorTooltip,
    },
    { id: "profiles", label: "Profiles", icon: FileCode2 },
    { id: "settings", label: "Settings", icon: Settings },
  ];

  return (
    <header className="sticky top-0 z-30 border-b border-noc-border bg-noc-sidebar/95 backdrop-blur-md">
      <div className="flex h-14 items-center justify-between gap-3 px-3 sm:px-5">
        {/* Left: Mobile drawer trigger + Brand + Primary Nav */}
        <div className="flex items-center gap-3 sm:gap-5 min-w-0">
          {showMobileDeviceDrawerToggle && onOpenMobileDeviceDrawer && (
            <button
              type="button"
              onClick={onOpenMobileDeviceDrawer}
              aria-label="Open device list"
              title="Open device list"
              className="lg:hidden rounded-lg border border-noc-border bg-noc-inset p-1.5 text-slate-300 hover:border-noc-borderStrong hover:text-white transition"
            >
              <Menu className="w-4 h-4" />
            </button>
          )}

          <button
            type="button"
            onClick={() => onSelectSection("devices")}
            className="flex items-center gap-2.5 text-left shrink-0 rounded-lg py-1 pr-1 hover:opacity-95 transition"
          >
            <img
              src="/logo.png"
              alt="MV SNMP Simulator"
              className="h-7 w-7 shrink-0 object-contain"
            />
            <span className="font-semibold text-sm tracking-tight text-white hidden sm:inline">
              MV SNMP Simulator
            </span>
          </button>

          <nav aria-label="Primary navigation" className="hidden lg:flex items-center gap-1 shrink-0">
            {navItems.map((item) => {
              const Icon = item.icon;
              const active = activeSection === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => onSelectSection(item.id)}
                  aria-current={active ? "page" : undefined}
                  className={`inline-flex items-center gap-2 rounded-lg px-3 py-1.5 text-xs font-medium transition ${
                    active
                      ? "bg-sky-500/15 text-sky-300 border border-sky-500/30"
                      : "text-slate-400 border border-transparent hover:bg-noc-elevated/70 hover:text-slate-200"
                  }`}
                >
                  <Icon className="w-3.5 h-3.5 shrink-0" />
                  <span>{item.label}</span>
                  {item.badge !== undefined && (
                    <span
                      title={item.badgeTitle}
                      className={`rounded-full border px-1.5 py-px font-mono text-[10px] font-semibold tabular-nums ${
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
          </nav>
        </div>

        {/* Right: Quick Search + Single Canonical Port Mode + Live Status + Help + Lock */}
        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={onOpenCommandPalette}
            title="Quick jump to device, page, or action (Ctrl+K)"
            className="inline-flex items-center gap-2 rounded-lg border border-noc-border bg-noc-inset px-2.5 py-1.5 text-xs text-slate-400 hover:border-noc-borderStrong hover:text-slate-200 transition"
          >
            <Search className="w-3.5 h-3.5" />
            <span className="hidden 2xl:inline">Jump to...</span>
            <kbd className="hidden sm:inline rounded border border-noc-borderStrong bg-noc-surface px-1 py-px font-mono text-[10px] text-slate-400">
              Ctrl K
            </kbd>
          </button>

          {simMode === "standalone" && deviceCount > 0 && (
            <div ref={portInfoRef} className="relative hidden sm:flex items-center gap-1">
              <div
                className="inline-flex items-center rounded-lg border border-noc-border bg-noc-inset p-0.5 text-[11px]"
                role="group"
                aria-label="SNMP port mode"
              >
                <button
                  type="button"
                  disabled={switchingMode || isSinglePort161Mode}
                  onClick={() => onSwitchPortMode("single_161")}
                  title={`Standard UDP 161 (1 active device at a time on 1 IP)`}
                  className={`rounded-md px-2 py-1 font-medium transition ${
                    isSinglePort161Mode
                      ? "bg-sky-600 text-white"
                      : "text-slate-400 hover:text-slate-200 disabled:opacity-60"
                  }`}
                >
                  :161
                </button>
                <button
                  type="button"
                  disabled={switchingMode || !isSinglePort161Mode}
                  onClick={() => onSwitchPortMode("multi_port")}
                  title="Multi-Port UDP 1161+ (all devices concurrent on 1 IP)"
                  className={`rounded-md px-2 py-1 font-medium transition ${
                    !isSinglePort161Mode
                      ? "bg-sky-600 text-white"
                      : "text-slate-400 hover:text-slate-200 disabled:opacity-60"
                  }`}
                >
                  1161+
                </button>
              </div>
              <button
                type="button"
                onClick={() => setPortInfoOpen((v) => !v)}
                aria-label="About SNMP port modes"
                aria-expanded={portInfoOpen}
                className="rounded-md p-1 text-slate-500 hover:bg-noc-elevated hover:text-sky-300 transition"
              >
                <Info className="w-3.5 h-3.5" />
              </button>

              {portInfoOpen && (
                <div
                  role="dialog"
                  aria-label="SNMP Port Mode Info"
                  className="animate-fade-scale-in absolute right-0 top-full mt-2 z-50 w-72 rounded-xl border border-noc-borderStrong bg-noc-surface p-3.5 text-xs leading-relaxed text-slate-300 shadow-2xl space-y-2"
                >
                  <div className="font-semibold text-white">SNMP Port Mode</div>
                  <p>
                    <strong className="text-sky-300">:161 (Single-Active)</strong> binds devices to
                    standard UDP 161 on your host IP. Only 1 agent can listen per IP:161 at a time —
                    clicking Activate switches automatically.
                  </p>
                  <p>
                    <strong className="text-sky-300">1161+ (Multi-Port)</strong> assigns each device
                    its own port (1161–1166+) so all {deviceCount} agents run concurrently.
                  </p>
                </div>
              )}
            </div>
          )}

          {simMode === "hub" && (
            <span className="hidden sm:inline-flex items-center rounded-lg border border-noc-border bg-noc-inset px-2.5 py-1 font-mono text-[11px] text-slate-300">
              Docker Hub
            </span>
          )}

          <button
            type="button"
            onClick={() => {
              if (wsStatus !== "connected") onReconnectWs();
            }}
            title={
              wsStatus === "connected"
                ? `Live telemetry connected · ${runningCount}/${deviceCount} agents online`
                : `WebSocket ${wsBadge.text} — click to reconnect`
            }
            className="inline-flex items-center gap-2 rounded-lg border border-noc-border bg-noc-inset px-2.5 py-1.5 text-xs hover:border-noc-borderStrong transition"
          >
            <span className={`h-2 w-2 rounded-full ${wsBadge.dot}`} />
            <span className={`font-medium ${wsBadge.cls}`}>{wsBadge.text}</span>
            <span className="hidden sm:inline text-slate-500">·</span>
            <span className="hidden sm:inline font-mono text-[11px] text-slate-300 tabular-nums">
              {runningCount}/{deviceCount}
            </span>
            {wsStatus !== "connected" && (
              <RefreshCw
                className={`w-3 h-3 text-slate-400 ${
                  wsStatus === "reconnecting" ? "animate-spin" : ""
                }`}
              />
            )}
          </button>

          <div ref={themeMenuRef} className="relative">
            <button
              type="button"
              onClick={() => setThemeMenuOpen((v) => !v)}
              title={`Color scheme: ${activeScheme.name}`}
              aria-label="Choose color scheme"
              aria-haspopup="menu"
              aria-expanded={themeMenuOpen}
              className={`inline-flex items-center gap-1.5 rounded-lg border px-2 py-1.5 text-xs transition ${
                themeMenuOpen
                  ? "border-sky-500/50 bg-sky-500/15 text-sky-300"
                  : "border-noc-border bg-noc-inset text-slate-400 hover:border-noc-borderStrong hover:text-sky-300"
              }`}
            >
              <Palette className="w-4 h-4 shrink-0" />
              <span
                aria-hidden="true"
                className="h-2 w-2 rounded-full shrink-0"
                style={{ backgroundColor: activeScheme.swatches[2] }}
              />
            </button>

            {themeMenuOpen && (
              <div
                role="menu"
                aria-label="Color schemes"
                className="animate-fade-scale-in absolute right-0 top-full mt-2 z-50 w-64 rounded-xl border border-noc-borderStrong bg-noc-surface p-1.5 shadow-2xl space-y-1"
              >
                <div className="flex items-center justify-between px-2 py-1">
                  <span className="text-[11px] font-semibold text-white">Color Scheme</span>
                  <span className="font-mono text-[10px] text-slate-500">
                    {COLOR_SCHEMES.length} themes
                  </span>
                </div>
                {COLOR_SCHEMES.map((scheme) => {
                  const selected = scheme.id === colorScheme;
                  return (
                    <button
                      key={scheme.id}
                      type="button"
                      role="menuitemradio"
                      aria-checked={selected}
                      onClick={() => {
                        onSelectColorScheme(scheme.id);
                        setThemeMenuOpen(false);
                      }}
                      className={`w-full flex items-center justify-between gap-2.5 rounded-lg px-2 py-2 text-left transition ${
                        selected
                          ? "bg-sky-500/15 border border-sky-500/35"
                          : "border border-transparent hover:bg-noc-elevated/80"
                      }`}
                    >
                      <div className="flex items-center gap-2.5 min-w-0">
                        <span
                          aria-hidden="true"
                          className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border border-noc-borderStrong p-1"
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
                          <div className="flex items-center gap-1.5">
                            <span
                              className={`text-xs font-medium truncate ${
                                selected ? "text-sky-300 font-semibold" : "text-slate-100"
                              }`}
                            >
                              {scheme.name}
                            </span>
                            <span className="rounded bg-noc-inset border border-noc-border px-1 py-px text-[9px] uppercase tracking-wider text-slate-500">
                              {scheme.appearance}
                            </span>
                          </div>
                          <div className="text-[10px] text-slate-400 truncate">
                            {scheme.description}
                          </div>
                        </div>
                      </div>
                      {selected && <Check className="w-3.5 h-3.5 shrink-0 text-sky-400" />}
                    </button>
                  );
                })}
              </div>
            )}
          </div>

          <button
            type="button"
            onClick={onOpenQuickStart}
            title="Quick Start Guide"
            aria-label="Open Quick Start Guide"
            className="rounded-lg border border-noc-border bg-noc-inset p-1.5 text-slate-400 hover:border-noc-borderStrong hover:text-sky-300 transition"
          >
            <HelpCircle className="w-4 h-4" />
          </button>

          {authRequired && authenticated && (
            <button
              type="button"
              onClick={onSignOut}
              title="Lock Dashboard"
              aria-label="Lock Dashboard"
              className="rounded-lg border border-noc-border bg-noc-inset p-1.5 text-slate-400 hover:border-rose-500/40 hover:text-rose-300 transition"
            >
              <LogOut className="w-4 h-4" />
            </button>
          )}
        </div>
      </div>

      {/* Mobile / Tablet Bottom-of-Header Horizontal Nav Bar */}
      <nav
        aria-label="Mobile navigation"
        className="lg:hidden no-scrollbar flex items-center gap-1 overflow-x-auto border-t border-noc-border/80 px-3 py-1.5"
      >
        {navItems.map((item) => {
          const Icon = item.icon;
          const active = activeSection === item.id;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => onSelectSection(item.id)}
              aria-current={active ? "page" : undefined}
              className={`flex-1 inline-flex items-center justify-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-medium whitespace-nowrap transition ${
                active
                  ? "bg-sky-500/15 text-sky-300 border border-sky-500/30"
                  : "text-slate-400 border border-transparent hover:text-slate-200"
              }`}
            >
              <Icon className="w-3.5 h-3.5 shrink-0" />
              <span>{item.label}</span>
              {item.badge !== undefined && (
                <span
                  className={`rounded-full px-1.5 py-px font-mono text-[10px] font-semibold ${
                    item.badgeTone === "rose"
                      ? "bg-rose-500/20 text-rose-300"
                      : "bg-amber-500/20 text-amber-300"
                  }`}
                >
                  {item.badge}
                </span>
              )}
            </button>
          );
        })}
      </nav>
    </header>
  );
};
