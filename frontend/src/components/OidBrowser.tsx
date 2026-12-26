import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  Activity,
  Check,
  ChevronDown,
  ChevronRight,
  Copy,
  Loader2,
  PanelBottom,
  PanelRight,
  Pencil,
  Pin,
  PinOff,
  Play,
  Plus,
  Search,
  Terminal,
  Trash2,
  X,
} from "lucide-react";
import type { DeviceDetail, OidEntry, SelfPollResponse, SnmpValueType } from "../api/client";
import { decodeOidValueHint } from "../utils/oidDecode";
import { buildSnmpCommand, copyToClipboard, formatCliCopyToast, getSnmpCliCopyMeta } from "../utils/snmpCli";

const VALUE_TYPES: SnmpValueType[] = [
  "OctetString",
  "Integer32",
  "Gauge32",
  "Counter32",
  "Counter64",
  "TimeTicks",
  "IpAddress",
  "ObjectIdentifier",
];

const POLL_PRESETS: { label: string; op: "GET" | "WALK"; oid: string }[] = [
  { label: "System", op: "WALK", oid: "1.3.6.1.2.1.1" },
  { label: "ifDescr", op: "WALK", oid: "1.3.6.1.2.1.2.2.1.2" },
  { label: "ifOperStatus", op: "WALK", oid: "1.3.6.1.2.1.2.2.1.8" },
  { label: "Walk All", op: "WALK", oid: "1.3.6.1" },
];

type PollPaneDock = "right" | "bottom";

const STORAGE_DOCK_KEY = "netsim.pollPaneDock";
const STORAGE_WIDTH_KEY = "netsim.pollPaneWidth";
const STORAGE_HEIGHT_KEY = "netsim.pollPaneHeight";

function readStoredNumber(key: string, fallback: number, min: number, max: number): number {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return fallback;
    const parsed = Number(raw);
    if (!Number.isFinite(parsed)) return fallback;
    return Math.min(max, Math.max(min, parsed));
  } catch {
    return fallback;
  }
}

interface Props {
  device?: DeviceDetail;
  oids: OidEntry[];
  onUpsert: (entry: Partial<OidEntry> & { oid: string; value: unknown }) => Promise<void>;
  onUnpin: (oid: string) => Promise<void>;
  onDelete: (oid: string) => Promise<void>;
  onSelfPoll: (op: "GET" | "WALK", oid: string, version: "v2c" | "v3") => Promise<SelfPollResponse>;
  onNotify?: (msg: string) => void;
}

export const OidBrowser: React.FC<Props> = ({
  device,
  oids,
  onUpsert,
  onUnpin,
  onDelete,
  onSelfPoll,
  onNotify,
}) => {
  const [search, setSearch] = useState("");
  const [mibFilter, setMibFilter] = useState("All");
  const [pinnedOnly, setPinnedOnly] = useState(false);
  const [writableOnly, setWritableOnly] = useState(false);
  const [animatedOnly, setAnimatedOnly] = useState(false);
  const [pageIdx, setPageIdx] = useState(0);
  const PAGE_SIZE = 100;

  const [editingOid, setEditingOid] = useState<string | null>(null);
  const [editVal, setEditVal] = useState("");
  const [savingEdit, setSavingEdit] = useState(false);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  // Add custom OID state
  const [showAdd, setShowAdd] = useState(false);
  const [newOid, setNewOid] = useState("1.3.6.1.4.1.99999.1.0");
  const [newName, setNewName] = useState("customMetric.0");
  const [newType, setNewType] = useState<SnmpValueType>("OctetString");
  const [newVal, setNewVal] = useState("custom-value");

  // Docked Poll Tester state (collapsed to single-row quick-poll bar by default)
  const testerRef = useRef<HTMLDivElement | null>(null);
  const splitContainerRef = useRef<HTMLDivElement | null>(null);
  const [testerExpanded, setTesterExpanded] = useState(false);
  const [pollOid, setPollOid] = useState("1.3.6.1.2.1.1");
  const [pollOp, setPollOp] = useState<"GET" | "WALK">("WALK");
  const [pollVer, setPollVer] = useState<"v2c" | "v3">("v2c");
  const [pollBusy, setPollBusy] = useState(false);
  const [pollRes, setPollRes] = useState<SelfPollResponse | null>(null);
  const [lastExecutedPoll, setLastExecutedPoll] = useState<{
    op: "GET" | "WALK";
    oid: string;
    ver: "v2c" | "v3";
  } | null>(null);
  const [highlightTester, setHighlightTester] = useState(false);

  // Resizable Poll Output Split Pane / Bottom Terminal Drawer
  const [outputOpen, setOutputOpen] = useState(false);
  const [paneDock, setPaneDock] = useState<PollPaneDock>(() => {
    try {
      return localStorage.getItem(STORAGE_DOCK_KEY) === "right" ? "right" : "bottom";
    } catch {
      return "bottom";
    }
  });
  const [paneWidth, setPaneWidth] = useState<number>(() =>
    readStoredNumber(STORAGE_WIDTH_KEY, 400, 280, 620)
  );
  const [paneHeight, setPaneHeight] = useState<number>(() =>
    readStoredNumber(STORAGE_HEIGHT_KEY, 230, 150, 480)
  );
  const [resizing, setResizing] = useState(false);

  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_DOCK_KEY, paneDock);
    } catch {
      // ignore storage errors
    }
  }, [paneDock]);

  const oidByNumber = useMemo(() => {
    const map = new Map<string, OidEntry>();
    for (const o of oids) {
      map.set(o.oid.replace(/^\.+/, ""), o);
    }
    return map;
  }, [oids]);

  const mibCounts = useMemo(() => {
    const map = new Map<string, number>();
    for (const o of oids) {
      map.set(o.mib, (map.get(o.mib) ?? 0) + 1);
    }
    return Array.from(map.entries()).sort((a, b) => a[0].localeCompare(b[0]));
  }, [oids]);

  const pinnedCount = useMemo(() => oids.filter((o) => o.pinned).length, [oids]);
  const writableCount = useMemo(() => oids.filter((o) => o.writable).length, [oids]);
  const animatedCount = useMemo(() => oids.filter((o) => Boolean(o.generator)).length, [oids]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return oids.filter((o) => {
      if (mibFilter !== "All" && o.mib !== mibFilter) return false;
      if (pinnedOnly && !o.pinned) return false;
      if (writableOnly && !o.writable) return false;
      if (animatedOnly && !o.generator) return false;
      if (!q) return true;
      return (
        o.oid.toLowerCase().includes(q) ||
        o.name.toLowerCase().includes(q) ||
        o.mib.toLowerCase().includes(q) ||
        String(o.value).toLowerCase().includes(q)
      );
    });
  }, [oids, search, mibFilter, pinnedOnly, writableOnly, animatedOnly]);

  const hasFilters =
    search.trim() !== "" || mibFilter !== "All" || pinnedOnly || writableOnly || animatedOnly;

  useEffect(() => {
    setPageIdx(0);
  }, [search, mibFilter, pinnedOnly, writableOnly, animatedOnly, device?.id]);

  const totalPages = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
  const safePageIdx = Math.min(pageIdx, totalPages - 1);
  const pageStart = safePageIdx * PAGE_SIZE;
  const visibleRows = useMemo(
    () => (filtered.length > PAGE_SIZE ? filtered.slice(pageStart, pageStart + PAGE_SIZE) : filtered),
    [filtered, pageStart]
  );

  const flashTester = () => {
    setHighlightTester(true);
    testerRef.current?.scrollIntoView({ behavior: "smooth", block: "nearest" });
    setTimeout(() => setHighlightTester(false), 900);
  };

  const runPoll = async (op: "GET" | "WALK", oid: string, ver: "v2c" | "v3") => {
    const cleanOid = oid.trim() || "1.3.6.1.2.1.1";
    setPollBusy(true);
    setOutputOpen(true);
    setLastExecutedPoll({ op, oid: cleanOid, ver });
    try {
      const res = await onSelfPoll(op, cleanOid, ver);
      setPollRes(res);
    } catch (err) {
      setPollRes({
        ok: false,
        device_id: device?.id ?? "",
        target: device ? `${device.display_ip}:${device.port}` : "",
        operation: op,
        version: ver,
        duration_ms: 0,
        results: [],
        error: (err as Error).message || "Poll failed",
      });
    } finally {
      setPollBusy(false);
    }
  };

  const handleRunPoll = () => runPoll(pollOp, pollOid, pollVer);

  const handleQuickRowPoll = async (oid: string) => {
    setPollOid(oid);
    setPollOp("GET");
    flashTester();
    await runPoll("GET", oid, pollVer);
  };

  const handleSaveEdit = async (o: OidEntry) => {
    setSavingEdit(true);
    try {
      await onUpsert({
        oid: o.oid,
        name: o.name,
        mib: o.mib,
        type: o.type,
        value: editVal,
        writable: o.writable,
        pinned: true,
      });
      setEditingOid(null);
    } catch (err) {
      onNotify?.(`Failed saving OID ${o.oid}: ${(err as Error).message}`);
    } finally {
      setSavingEdit(false);
    }
  };

  const handleAddOid = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await onUpsert({
        oid: newOid.trim(),
        name: newName.trim() || newOid.trim(),
        mib: "CUSTOM-MIB",
        type: newType,
        value: newVal,
        writable: true,
        pinned: true,
      });
      setShowAdd(false);
    } catch (err) {
      onNotify?.(`Failed adding OID ${newOid.trim()}: ${(err as Error).message}`);
    }
  };

  const handleCopy = async (key: string, text: string, label: string) => {
    const ok = await copyToClipboard(text);
    if (ok) {
      setCopiedKey(key);
      onNotify?.(label);
      setTimeout(() => setCopiedKey((cur) => (cur === key ? null : cur)), 1500);
    }
  };

  const startResize = (e: React.PointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    const startX = e.clientX;
    const startY = e.clientY;
    const initialW = paneWidth;
    const initialH = paneHeight;
    const containerWidth = splitContainerRef.current?.clientWidth ?? 1200;
    const maxAllowedWidth = Math.max(280, Math.min(620, containerWidth - 700));

    setResizing(true);
    const prevUserSelect = document.body.style.userSelect;
    document.body.style.userSelect = "none";

    let latestWidth = initialW;
    let latestHeight = initialH;

    const onMove = (ev: PointerEvent) => {
      if (paneDock === "right") {
        const deltaX = startX - ev.clientX;
        latestWidth = Math.min(maxAllowedWidth, Math.max(280, initialW + deltaX));
        setPaneWidth(latestWidth);
      } else {
        const deltaY = startY - ev.clientY;
        latestHeight = Math.min(480, Math.max(150, initialH + deltaY));
        setPaneHeight(latestHeight);
      }
    };

    const onUp = () => {
      setResizing(false);
      document.body.style.userSelect = prevUserSelect;
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onUp);
      try {
        if (paneDock === "right") {
          localStorage.setItem(STORAGE_WIDTH_KEY, String(Math.round(latestWidth)));
        } else {
          localStorage.setItem(STORAGE_HEIGHT_KEY, String(Math.round(latestHeight)));
        }
      } catch {
        // ignore storage errors
      }
    };

    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onUp);
  };

  const testerCliMeta = getSnmpCliCopyMeta(pollOp, pollVer);
  const outputPollOp = lastExecutedPoll?.op ?? pollOp;
  const outputPollOid = lastExecutedPoll?.oid ?? pollOid;
  const outputPollVer = lastExecutedPoll?.ver ?? pollVer;
  const outputCliMeta = getSnmpCliCopyMeta(outputPollOp, outputPollVer, outputPollOid);

  return (
    <div className="space-y-3">
      {/* Docked Collapsible Live UDP SNMP Poll Tester Top Bar */}
      <div
        ref={testerRef}
        className={`rounded-xl bg-noc-surface px-3 py-2 transition-shadow duration-300 ${
          highlightTester
            ? "ring-1 ring-sky-400 shadow-[0_0_24px_-8px_rgba(56,189,248,0.55)]"
            : ""
        }`}
      >
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            aria-expanded={testerExpanded}
            onClick={() => setTesterExpanded((v) => !v)}
            title={testerExpanded ? "Collapse poll presets & details" : "Expand poll presets & details"}
            className="inline-flex items-center gap-1.5 rounded-lg border border-noc-border bg-noc-inset px-2 py-1 text-xs font-semibold text-sky-300 hover:border-sky-500/40 hover:bg-noc-elevated transition"
          >
            {testerExpanded ? (
              <ChevronDown className="w-3.5 h-3.5 text-sky-400" />
            ) : (
              <ChevronRight className="w-3.5 h-3.5 text-sky-400" />
            )}
            <span>UDP Poll</span>
          </button>

          <select
            aria-label="SNMP version"
            value={pollVer}
            onChange={(e) => setPollVer(e.target.value as "v2c" | "v3")}
            className="rounded-lg border border-noc-borderStrong bg-noc-surface px-2 py-1 text-xs text-slate-100"
          >
            <option value="v2c">SNMPv2c</option>
            <option value="v3">SNMPv3</option>
          </select>

          <select
            aria-label="SNMP operation"
            value={pollOp}
            onChange={(e) => setPollOp(e.target.value as "GET" | "WALK")}
            className="rounded-lg border border-noc-borderStrong bg-noc-surface px-2 py-1 text-xs font-mono text-slate-100"
          >
            <option value="WALK">WALK</option>
            <option value="GET">GET</option>
          </select>

          <input
            aria-label="Quick-poll OID"
            value={pollOid}
            onChange={(e) => setPollOid(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                handleRunPoll();
              }
            }}
            placeholder="OID e.g. 1.3.6.1.2.1.1"
            className="min-w-[180px] flex-1 rounded-lg border border-noc-borderStrong bg-noc-surface px-2.5 py-1 text-xs font-mono text-slate-100 focus:border-sky-500"
          />

          <button
            type="button"
            onClick={handleRunPoll}
            disabled={pollBusy}
            className="inline-flex items-center gap-1.5 rounded-lg bg-sky-600 px-3 py-1 text-xs font-semibold text-white hover:bg-sky-500 transition disabled:opacity-50"
          >
            {pollBusy ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <Play className="w-3 h-3 fill-current" />
            )}
            {pollBusy ? "Polling..." : "Run Poll"}
          </button>

          {device && (
            <button
              type="button"
              onClick={() => {
                const cmd = buildSnmpCommand(device, pollOp, pollOid, pollVer);
                handleCopy("tester:cli", cmd, formatCliCopyToast(testerCliMeta.toast, cmd));
              }}
              title={testerCliMeta.tooltip}
              className="inline-flex items-center gap-1.5 rounded-lg border border-noc-borderStrong bg-noc-surface px-2.5 py-1 text-xs font-medium text-slate-300 hover:border-sky-500/40 hover:text-sky-300 transition"
            >
              {copiedKey === "tester:cli" ? (
                <Check className="w-3.5 h-3.5 text-emerald-400" />
              ) : (
                <Terminal className="w-3.5 h-3.5" />
              )}
              <span>{testerCliMeta.label}</span>
            </button>
          )}

          {(pollRes !== null || pollBusy || outputOpen) && (
            <button
              type="button"
              onClick={() => setOutputOpen((v) => !v)}
              title={outputOpen ? "Hide poll output pane" : "Show poll output pane"}
              className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-xs font-medium transition ${
                outputOpen
                  ? "border-sky-500/45 bg-sky-500/15 text-sky-200"
                  : "border-noc-borderStrong bg-noc-inset text-slate-300 hover:border-sky-500/40 hover:text-sky-200"
              }`}
            >
              {paneDock === "right" ? (
                <PanelRight className="w-3.5 h-3.5" />
              ) : (
                <PanelBottom className="w-3.5 h-3.5" />
              )}
              <span>Output</span>
              {pollRes && (
                <span
                  className={`rounded px-1 py-px font-mono text-[10px] ${
                    pollRes.ok
                      ? "bg-emerald-500/20 text-emerald-300"
                      : "bg-rose-500/20 text-rose-300"
                  }`}
                >
                  {pollRes.ok ? pollRes.results.length : "ERR"}
                </span>
              )}
            </button>
          )}
        </div>

        {/* Collapsible Presets & Info Drawer */}
        {testerExpanded && (
          <div className="mt-2 pt-2 border-t border-noc-border/70 flex flex-wrap items-center justify-between gap-2 text-[11px]">
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="text-slate-500 mr-0.5">Presets:</span>
              {POLL_PRESETS.map((p) => (
                <button
                  key={p.label}
                  type="button"
                  onClick={() => {
                    setPollOp(p.op);
                    setPollOid(p.oid);
                    runPoll(p.op, p.oid, pollVer);
                  }}
                  className="rounded-md border border-noc-border bg-noc-inset px-2 py-0.5 font-medium text-slate-300 hover:border-sky-500/40 hover:text-sky-300 transition"
                >
                  {p.label} <span className="font-mono text-slate-500">.{p.oid}</span>
                </button>
              ))}
            </div>
            <span className="text-slate-500">
              Sends real UDP SNMP packets · Click any OID below to load
            </span>
          </div>
        )}
      </div>

      {/* Compact Filter Toolbar: Search + State Toggles + MIB Chips + Add OID */}
      <div className="rounded-xl bg-noc-surface p-2.5 space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="relative flex-1 min-w-[220px]">
            <Search className="w-3.5 h-3.5 text-slate-500 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Filter by OID, MIB symbol, or live value..."
              className="w-full rounded-lg border border-noc-borderStrong bg-noc-inset pl-8 pr-7 py-1 text-xs text-slate-100 placeholder:text-slate-500 focus:border-sky-500"
            />
            {search && (
              <button
                type="button"
                onClick={() => setSearch("")}
                aria-label="Clear OID search"
                className="absolute right-2 top-1/2 -translate-y-1/2 text-slate-500 hover:text-slate-200"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-1.5 text-xs">
            <button
              type="button"
              onClick={() => setPinnedOnly((v) => !v)}
              title="Show only simulator-pinned OIDs"
              className={`inline-flex items-center gap-1 rounded-lg border px-2 py-1 text-[11px] font-medium transition ${
                pinnedOnly
                  ? "border-amber-500/50 bg-amber-500/20 text-amber-200"
                  : "border-noc-border bg-noc-inset text-slate-400 hover:text-slate-200"
              }`}
            >
              <Pin className="w-3 h-3" /> Pinned ({pinnedCount})
            </button>
            <button
              type="button"
              onClick={() => setWritableOnly((v) => !v)}
              title="Show only SNMP SET writable (RW) OIDs"
              className={`inline-flex items-center gap-1 rounded-lg border px-2 py-1 text-[11px] font-medium transition ${
                writableOnly
                  ? "border-sky-500/50 bg-sky-500/20 text-sky-200"
                  : "border-noc-border bg-noc-inset text-slate-400 hover:text-slate-200"
              }`}
            >
              RW ({writableCount})
            </button>
            <button
              type="button"
              onClick={() => setAnimatedOnly((v) => !v)}
              title="Show only OIDs with live telemetry generators"
              className={`inline-flex items-center gap-1 rounded-lg border px-2 py-1 text-[11px] font-medium transition ${
                animatedOnly
                  ? "border-emerald-500/50 bg-emerald-500/20 text-emerald-200"
                  : "border-noc-border bg-noc-inset text-slate-400 hover:text-slate-200"
              }`}
            >
              <Activity className="w-3 h-3" /> Live Gen ({animatedCount})
            </button>
            <button
              type="button"
              onClick={() => setShowAdd((s) => !s)}
              className="inline-flex items-center gap-1 rounded-lg border border-noc-borderStrong bg-noc-inset px-2.5 py-1 text-xs font-semibold text-slate-200 hover:bg-noc-elevated hover:text-white transition"
            >
              <Plus className="w-3.5 h-3.5" /> Add OID
            </button>
          </div>
        </div>

        {/* Dynamic MIB Filter Pills */}
        <div className="flex flex-wrap items-center justify-between gap-2 pt-1.5 border-t border-noc-border/70 text-[11px]">
          <div className="flex flex-wrap items-center gap-1">
            <span className="text-slate-500 font-medium mr-0.5">MIB:</span>
            <button
              type="button"
              onClick={() => setMibFilter("All")}
              className={`rounded-md px-2 py-0.5 font-medium transition ${
                mibFilter === "All"
                  ? "bg-sky-600 text-white"
                  : "bg-noc-inset border border-noc-border text-slate-400 hover:text-slate-200"
              }`}
            >
              All ({oids.length})
            </button>
            {mibCounts.map(([mib, count]) => (
              <button
                key={mib}
                type="button"
                onClick={() => setMibFilter(mib)}
                className={`rounded-md px-2 py-0.5 font-mono transition ${
                  mibFilter === mib
                    ? "bg-sky-600 text-white"
                    : "bg-noc-inset border border-noc-border text-slate-400 hover:text-slate-200"
                }`}
              >
                {mib} <span className="opacity-70">({count})</span>
              </button>
            ))}
          </div>

          {hasFilters && (
            <button
              type="button"
              onClick={() => {
                setSearch("");
                setMibFilter("All");
                setPinnedOnly(false);
                setWritableOnly(false);
                setAnimatedOnly(false);
              }}
              className="text-sky-400 hover:underline font-medium"
            >
              Reset ({filtered.length}/{oids.length})
            </button>
          )}
        </div>
      </div>

      {showAdd && (
        <form
          onSubmit={handleAddOid}
          className="rounded-xl border border-noc-borderStrong bg-noc-surface p-3 space-y-2"
        >
          <div className="grid grid-cols-1 md:grid-cols-5 gap-2">
          <input
            required
            value={newOid}
            onChange={(e) => setNewOid(e.target.value)}
            placeholder="OID (e.g. 1.3.6.1.4.1.9999.1.0)"
            className="rounded-lg border border-noc-borderStrong bg-noc-inset px-2.5 py-1.5 text-xs font-mono text-slate-100"
          />
          <input
            value={newName}
            onChange={(e) => setNewName(e.target.value)}
            placeholder="Symbol Name"
            className="rounded-lg border border-noc-borderStrong bg-noc-inset px-2.5 py-1.5 text-xs text-slate-100"
          />
          <select
            value={newType}
            onChange={(e) => setNewType(e.target.value as SnmpValueType)}
            className="rounded-lg border border-noc-borderStrong bg-noc-inset px-2.5 py-1.5 text-xs text-slate-100"
          >
            {VALUE_TYPES.map((t) => (
              <option key={t} value={t}>
                {t}
              </option>
            ))}
          </select>
          <input
            required
            value={newVal}
            onChange={(e) => setNewVal(e.target.value)}
            placeholder="Value"
            className="rounded-lg border border-noc-borderStrong bg-noc-inset px-2.5 py-1.5 text-xs font-mono text-slate-100"
          />
          <div className="flex gap-1.5">
            <button
              type="submit"
              className="flex-1 rounded-lg bg-sky-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-sky-500 transition"
            >
              Save OID
            </button>
            <button
              type="button"
              onClick={() => setShowAdd(false)}
              className="rounded-lg border border-noc-borderStrong bg-noc-inset px-2.5 py-1.5 text-xs text-slate-400 hover:text-white"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
          </div>
          <p className="text-[11px] text-slate-500">
            Custom OIDs persist across restarts and profile reloads. Inline edits to built-in profile OIDs are session overrides.
          </p>
        </form>
      )}

      {/* High-Density Split Workbench: OID Table + Resizable Poll Output Pane/Drawer */}
      <div
        ref={splitContainerRef}
        className={`flex gap-0 ${
          outputOpen && paneDock === "right" ? "flex-col 2xl:flex-row 2xl:items-stretch" : "flex-col"
        }`}
      >
        {/* OID Table Pane */}
        <div
          className={`min-w-0 flex-1 overflow-auto rounded-xl bg-noc-surface ${
            outputOpen && paneDock === "right"
              ? "2xl:max-h-[calc(100vh-19rem)] max-h-[420px] min-h-[240px] 2xl:min-h-[360px]"
              : outputOpen && paneDock === "bottom"
              ? "max-h-[420px] min-h-[240px]"
              : "max-h-[calc(100vh-19rem)] min-h-[360px]"
          }`}
        >
          <table className="w-full min-w-[740px] table-fixed text-left text-xs">
            <thead className="sticky top-0 z-10 border-b border-noc-border bg-noc-elevated/95 backdrop-blur text-slate-400 uppercase text-[10px] font-semibold tracking-wider">
              <tr>
                <th className="w-[23%] px-2.5 py-2">OID</th>
                <th className="w-[21%] px-2.5 py-2">Symbol / MIB</th>
                <th className="w-[15%] px-2.5 py-2">Type / Gen</th>
                <th className="w-[29%] px-2.5 py-2">Live Value</th>
                <th className="w-[12%] px-2.5 py-2 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-noc-border/70">
              {filtered.length === 0 ? (
                <tr>
                  <td colSpan={5} className="px-4 py-10 text-center text-slate-500">
                    No OIDs match your current filters.
                  </td>
                </tr>
              ) : (
                visibleRows.map((o) => {
                  const isEditing = editingOid === o.oid;
                  const baselineDiffers =
                    o.pinned && String(o.value) !== String(o.baseline_value);
                  const decodedHint = decodeOidValueHint(o);
                  const rowCliMeta = getSnmpCliCopyMeta("GET", pollVer, o.oid);

                  return (
                    <tr
                      key={o.oid}
                      className="group/row hover:bg-noc-elevated/70 transition-colors"
                    >
                      <td className="px-2.5 py-1.5 font-mono text-slate-200">
                        <div className="flex items-center gap-1 min-w-0">
                          <button
                            type="button"
                            title={`Load .${o.oid} into UDP Poll input`}
                            onClick={() => {
                              setPollOid(o.oid);
                              setPollOp("GET");
                              flashTester();
                              onNotify?.(`Loaded .${o.oid} into UDP Poll`);
                            }}
                            className="truncate hover:text-sky-300 hover:underline text-left transition-colors"
                          >
                            .{o.oid}
                          </button>
                          <button
                            type="button"
                            onClick={() => handleCopy(`oid:${o.oid}`, o.oid, `Copied OID .${o.oid}`)}
                            title={`Copy OID .${o.oid}`}
                            aria-label={`Copy OID .${o.oid}`}
                            className="shrink-0 rounded p-0.5 text-slate-500 opacity-50 group-hover/row:opacity-100 hover:bg-white/5 hover:text-slate-200 transition"
                          >
                            {copiedKey === `oid:${o.oid}` ? (
                              <Check className="w-3 h-3 text-emerald-400" />
                            ) : (
                              <Copy className="w-3 h-3" />
                            )}
                          </button>
                        </div>
                      </td>

                      {/* SYMBOL / MIB (RW badge moved out to Type / Gen) */}
                      <td className="px-2.5 py-1.5">
                        <div
                          className="font-medium text-slate-200 truncate"
                          title={o.description ? `${o.name} — ${o.description}` : o.name}
                        >
                          {o.name}
                        </div>
                        <div className="text-[10px] text-slate-500 font-mono truncate" title={o.mib}>
                          {o.mib}
                        </div>
                      </td>

                      {/* TYPE / GEN (includes SNMP-writable RW badge) */}
                      <td className="px-2.5 py-1.5 font-mono">
                        <div className="flex items-center gap-1 min-w-0 text-[11px]">
                          <span className="text-slate-300 truncate" title={o.type}>
                            {o.type}
                          </span>
                          {o.writable && (
                            <>
                              <span className="text-slate-600 shrink-0">·</span>
                              <span
                                title="SNMP-writable (responds to SNMP SET)"
                                className="shrink-0 rounded bg-noc-inset border border-noc-borderStrong px-1 py-px text-[9px] font-semibold text-slate-300"
                              >
                                RW
                              </span>
                            </>
                          )}
                        </div>
                        {o.generator && (
                          <span className="inline-flex items-center gap-0.5 rounded bg-emerald-500/10 border border-emerald-500/25 px-1.5 py-px text-[9px] text-emerald-300 mt-0.5 max-w-full truncate">
                            <Activity className="w-2.5 h-2.5 shrink-0" /> {o.generator.kind}
                          </span>
                        )}
                      </td>

                      {/* LIVE VALUE (hover inset border + mini pencil + decoded hint) */}
                      <td className="px-2.5 py-1.5 font-mono">
                        {isEditing ? (
                          <div className="flex items-center gap-1">
                            <input
                              value={editVal}
                              disabled={savingEdit}
                              onChange={(e) => setEditVal(e.target.value)}
                              onKeyDown={(e) => {
                                if (e.key === "Enter") {
                                  e.preventDefault();
                                  handleSaveEdit(o);
                                } else if (e.key === "Escape") {
                                  e.preventDefault();
                                  setEditingOid(null);
                                }
                              }}
                              className="min-w-0 flex-1 rounded border border-sky-500 bg-noc-code px-2 py-1 text-xs text-slate-100"
                              autoFocus
                            />
                            <button
                              type="button"
                              disabled={savingEdit}
                              onClick={() => handleSaveEdit(o)}
                              title="Save & pin value (Enter)"
                              className="shrink-0 rounded bg-emerald-600 p-1 text-white hover:bg-emerald-500 disabled:opacity-50"
                            >
                              <Check className="w-3.5 h-3.5" />
                            </button>
                            <button
                              type="button"
                              disabled={savingEdit}
                              onClick={() => setEditingOid(null)}
                              title="Cancel (Esc)"
                              className="shrink-0 rounded border border-noc-borderStrong bg-noc-inset p-1 text-slate-400 hover:text-white"
                            >
                              <X className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        ) : (
                          <div className="min-w-0">
                            <button
                              type="button"
                              onClick={() => {
                                setEditingOid(o.oid);
                                setEditVal(String(o.value));
                              }}
                              title={`${String(o.value)}${
                                decodedHint ? ` (${decodedHint})` : ""
                              } — click to edit simulator override`}
                              className="group/val w-full flex items-center justify-between gap-1.5 rounded-md border border-transparent px-1.5 py-0.5 -mx-1.5 -my-0.5 text-left transition hover:border-sky-500/45 hover:bg-noc-inset focus-visible:border-sky-500/60 focus-visible:bg-noc-inset min-w-0"
                            >
                              <span className="flex items-center gap-1.5 min-w-0 flex-1">
                                <span className="truncate text-emerald-300 group-hover/val:text-sky-300 transition-colors">
                                  {String(o.value)}
                                </span>
                                {decodedHint && (
                                  <span className="shrink-0 rounded bg-slate-800/75 border border-noc-border/70 px-1.5 py-px font-sans text-[10px] font-normal text-slate-400">
                                    {decodedHint}
                                  </span>
                                )}
                                {o.pinned && (
                                  <span className="shrink-0 inline-flex items-center gap-0.5 rounded bg-amber-500/20 px-1.5 py-px text-[9px] text-amber-300">
                                    <Pin className="w-2.5 h-2.5" /> pinned
                                  </span>
                                )}
                              </span>
                              <Pencil
                                className="w-3 h-3 shrink-0 text-sky-400 opacity-0 group-hover/val:opacity-100 group-focus-visible/val:opacity-100 transition-opacity"
                                aria-hidden="true"
                              />
                            </button>
                            {baselineDiffers && (
                              <div className="text-[10px] text-slate-500 truncate mt-0.5">
                                baseline: {String(o.baseline_value)}
                              </div>
                            )}
                          </div>
                        )}
                      </td>

                      {/* ACTIONS */}
                      <td className="px-2.5 py-1.5 text-right whitespace-nowrap">
                        <div className="inline-flex items-center gap-0.5">
                          <button
                            type="button"
                            onClick={() => handleQuickRowPoll(o.oid)}
                            title={`Run live SNMP GET on .${o.oid}`}
                            aria-label={`Run live SNMP GET on .${o.oid}`}
                            className="rounded p-1 text-sky-400 hover:bg-white/5 hover:text-sky-300"
                          >
                            <Play className="w-3.5 h-3.5" />
                          </button>

                          {device && (
                            <div className="relative group/cli inline-flex">
                              <button
                                type="button"
                                onClick={() => {
                                  const cmd = buildSnmpCommand(device, "GET", o.oid, pollVer);
                                  handleCopy(`cli:${o.oid}`, cmd, formatCliCopyToast(rowCliMeta.toast, cmd));
                                }}
                                title={rowCliMeta.tooltip}
                                aria-label={rowCliMeta.tooltip}
                                className="rounded p-1 text-slate-400 hover:bg-white/5 hover:text-sky-300"
                              >
                                {copiedKey === `cli:${o.oid}` ? (
                                  <Check className="w-3.5 h-3.5 text-emerald-400" />
                                ) : (
                                  <Terminal className="w-3.5 h-3.5" />
                                )}
                              </button>
                              <span
                                role="tooltip"
                                className="pointer-events-none absolute right-full mr-1.5 top-1/2 -translate-y-1/2 whitespace-nowrap rounded border border-noc-borderStrong bg-noc-sidebar px-1.5 py-0.5 text-[10px] font-medium text-sky-200 shadow-lg opacity-0 group-hover/cli:opacity-100 group-focus-within/cli:opacity-100 transition-opacity z-20"
                              >
                                {copiedKey === `cli:${o.oid}` ? "Copied!" : rowCliMeta.label}
                              </span>
                            </div>
                          )}

                          {o.pinned && (
                            <button
                              type="button"
                              onClick={() => onUnpin(o.oid)}
                              title="Unpin (resume live telemetry)"
                              aria-label={`Unpin .${o.oid}`}
                              className="rounded p-1 text-amber-400 hover:bg-white/5"
                            >
                              <PinOff className="w-3.5 h-3.5" />
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => onDelete(o.oid)}
                            title={`Delete OID .${o.oid}`}
                            aria-label={`Delete OID .${o.oid}`}
                            className="rounded p-1 text-slate-500 hover:bg-white/5 hover:text-rose-400"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
          {filtered.length > PAGE_SIZE && (
            <div className="sticky bottom-0 z-10 flex items-center justify-between gap-2 border-t border-noc-border bg-noc-elevated/95 backdrop-blur px-3 py-1.5 text-[11px] text-slate-300">
              <span className="font-mono tabular-nums text-slate-400">
                Showing {pageStart + 1}–{Math.min(pageStart + PAGE_SIZE, filtered.length)} of{" "}
                {filtered.length} OIDs
              </span>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  disabled={safePageIdx === 0}
                  onClick={() => setPageIdx((p) => Math.max(0, p - 1))}
                  className="rounded border border-noc-borderStrong bg-noc-inset px-2 py-0.5 text-xs hover:text-white disabled:opacity-40"
                >
                  Prev
                </button>
                <span className="font-mono tabular-nums text-slate-400">
                  {safePageIdx + 1} / {totalPages}
                </span>
                <button
                  type="button"
                  disabled={safePageIdx >= totalPages - 1}
                  onClick={() => setPageIdx((p) => Math.min(totalPages - 1, p + 1))}
                  className="rounded border border-noc-borderStrong bg-noc-inset px-2 py-0.5 text-xs hover:text-white disabled:opacity-40"
                >
                  Next
                </button>
              </div>
            </div>
          )}
        </div>

        {/* Drag Resize Handle + Resizable Poll Output Pane / Terminal Drawer */}
        {outputOpen && (
          <>
            {paneDock === "right" ? (
              <>
                <div
                  role="separator"
                  aria-orientation="vertical"
                  aria-label="Resize poll output pane"
                  onPointerDown={startResize}
                  className="hidden 2xl:flex w-2.5 shrink-0 cursor-col-resize items-center justify-center group/sep select-none"
                >
                  <div
                    className={`h-12 w-1 rounded-full transition-colors ${
                      resizing
                        ? "bg-sky-400"
                        : "bg-noc-border group-hover/sep:bg-sky-400/80"
                    }`}
                  />
                </div>
                <div
                  role="separator"
                  aria-orientation="horizontal"
                  aria-label="Resize poll output drawer"
                  onPointerDown={startResize}
                  className="2xl:hidden h-2.5 shrink-0 cursor-row-resize flex items-center justify-center group/sep select-none"
                >
                  <div
                    className={`w-14 h-1 rounded-full transition-colors ${
                      resizing
                        ? "bg-sky-400"
                        : "bg-noc-border group-hover/sep:bg-sky-400/80"
                    }`}
                  />
                </div>
              </>
            ) : (
              <div
                role="separator"
                aria-orientation="horizontal"
                aria-label="Resize poll output drawer"
                onPointerDown={startResize}
                className="h-2.5 shrink-0 cursor-row-resize flex items-center justify-center group/sep select-none"
              >
                <div
                  className={`w-14 h-1 rounded-full transition-colors ${
                    resizing
                      ? "bg-sky-400"
                      : "bg-noc-border group-hover/sep:bg-sky-400/80"
                  }`}
                />
              </div>
            )}

            <section
              aria-label="Live UDP Poll Output"
              style={
                paneDock === "right"
                  ? ({ "--poll-pane-w": `${paneWidth}px` } as React.CSSProperties)
                  : { height: `${paneHeight}px` }
              }
              className={`flex flex-col rounded-xl border border-noc-border bg-noc-code overflow-hidden ${
                paneDock === "right"
                  ? "w-full 2xl:w-[var(--poll-pane-w)] shrink-0 h-[240px] 2xl:h-auto 2xl:min-h-[220px] 2xl:max-h-[calc(100vh-19rem)]"
                  : "w-full shrink-0"
              }`}
            >
              {/* Terminal Drawer / Split Header */}
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-noc-border bg-noc-inset px-3 py-2 text-xs">
                <div className="flex items-center gap-2 min-w-0">
                  <Terminal className="w-3.5 h-3.5 text-sky-400 shrink-0" />
                  <span className="font-semibold text-slate-200 truncate">Poll Output</span>
                  {pollBusy ? (
                    <span className="inline-flex items-center gap-1 rounded bg-sky-500/15 border border-sky-500/30 px-1.5 py-px font-mono text-[10px] text-sky-300">
                      <Loader2 className="w-2.5 h-2.5 animate-spin" />
                      Polling
                    </span>
                  ) : pollRes ? (
                    <span
                      className={`rounded border px-1.5 py-px font-mono text-[10px] ${
                        pollRes.ok
                          ? "border-emerald-500/35 bg-emerald-500/15 text-emerald-300"
                          : "border-rose-500/35 bg-rose-500/15 text-rose-300"
                      }`}
                    >
                      {pollRes.ok
                        ? `OK · ${pollRes.results.length} varbind${
                            pollRes.results.length === 1 ? "" : "s"
                          } · ${pollRes.duration_ms}ms`
                        : "ERROR"}
                    </span>
                  ) : null}
                </div>

                <div className="flex items-center gap-1">
                  {device && (
                    <button
                      type="button"
                      onClick={() => {
                        const cmd = buildSnmpCommand(device, outputPollOp, outputPollOid, outputPollVer);
                        handleCopy("output:cli", cmd, formatCliCopyToast(outputCliMeta.toast, cmd));
                      }}
                      title={outputCliMeta.tooltip}
                      className="inline-flex items-center gap-1 rounded border border-noc-borderStrong bg-noc-surface px-2 py-0.5 text-[11px] font-medium text-slate-300 hover:border-sky-500/40 hover:text-sky-300 transition"
                    >
                      {copiedKey === "output:cli" ? (
                        <Check className="w-3 h-3 text-emerald-400" />
                      ) : (
                        <Terminal className="w-3 h-3" />
                      )}
                      <span className="hidden sm:inline">{outputCliMeta.label}</span>
                    </button>
                  )}

                  <button
                    type="button"
                    onClick={() => setPaneDock((d) => (d === "right" ? "bottom" : "right"))}
                    title={
                      paneDock === "right"
                        ? "Dock output as bottom terminal drawer"
                        : "Dock output as right-hand split pane"
                    }
                    className="hidden 2xl:inline-flex items-center gap-1 rounded border border-noc-borderStrong bg-noc-surface px-2 py-0.5 text-[11px] text-slate-300 hover:border-sky-500/40 hover:text-sky-300 transition"
                  >
                    {paneDock === "right" ? (
                      <>
                        <PanelBottom className="w-3 h-3" />
                        <span>Bottom</span>
                      </>
                    ) : (
                      <>
                        <PanelRight className="w-3 h-3" />
                        <span>Split Right</span>
                      </>
                    )}
                  </button>

                  <button
                    type="button"
                    onClick={() => setOutputOpen(false)}
                    title="Close poll output pane"
                    aria-label="Close poll output pane"
                    className="rounded p-1 text-slate-400 hover:bg-white/5 hover:text-white transition"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>

              {/* Target Metadata Strip */}
              {pollRes && (
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-noc-border/60 bg-noc-code px-3 py-1.5 font-mono text-[11px] text-slate-400">
                  <span className="truncate">
                    Target: <strong className="text-slate-200">{pollRes.target}</strong> ·{" "}
                    {pollRes.version} {pollRes.operation} .{outputPollOid.replace(/^\.+/, "")}
                  </span>
                </div>
              )}

              {/* Varbind Terminal Output */}
              <div className="flex-1 overflow-y-auto p-2.5 font-mono text-[11px] space-y-1">
                {pollBusy && !pollRes ? (
                  <div className="flex items-center gap-2 py-6 justify-center text-slate-400">
                    <Loader2 className="w-4 h-4 animate-spin text-sky-400" />
                    <span>Sending UDP SNMP packet...</span>
                  </div>
                ) : pollRes && !pollRes.ok ? (
                  <div className="rounded-lg border border-rose-500/35 bg-rose-950/25 px-3 py-2 text-rose-300">
                    ERROR: {pollRes.error}
                  </div>
                ) : pollRes && pollRes.results.length === 0 ? (
                  <div className="py-6 text-center text-slate-500">
                    No varbinds returned.
                  </div>
                ) : pollRes ? (
                  pollRes.results.map((r, i) => {
                    const cleanResOid = r.oid.replace(/^\.+/, "");
                    const matched = oidByNumber.get(cleanResOid);
                    const decoded = decodeOidValueHint({
                      oid: cleanResOid,
                      type: r.type as SnmpValueType,
                      value: r.value,
                      name: matched?.name,
                      description: matched?.description,
                    });
                    const resCliMeta = getSnmpCliCopyMeta("GET", outputPollVer, cleanResOid);

                    return (
                      <div
                        key={`${cleanResOid}-${i}`}
                        className="group/res flex items-start justify-between gap-2 rounded px-1.5 py-1 hover:bg-white/[0.03]"
                      >
                        <div className="min-w-0 flex-1 space-y-0.5">
                          <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
                            <span className="text-sky-400 shrink-0">.{cleanResOid}</span>
                            {matched && (
                              <span className="text-slate-400 font-sans text-[10px] truncate">
                                ({matched.name})
                              </span>
                            )}
                            <span className="text-slate-500 shrink-0">[{r.type}]</span>
                          </div>
                          <div className="flex flex-wrap items-baseline gap-1.5 pl-2">
                            <span className="text-emerald-300 break-all">{r.value}</span>
                            {decoded && (
                              <span className="rounded bg-slate-800/80 border border-noc-border/70 px-1.5 py-px font-sans text-[10px] text-slate-400">
                                {decoded}
                              </span>
                            )}
                          </div>
                        </div>

                        {device && (
                          <div className="flex items-center gap-0.5 shrink-0 opacity-0 group-hover/res:opacity-100 focus-within:opacity-100 transition-opacity">
                            <button
                              type="button"
                              onClick={() => {
                                const cmd = buildSnmpCommand(device, "GET", cleanResOid, outputPollVer);
                                handleCopy(`res:cli:${cleanResOid}:${i}`, cmd, formatCliCopyToast(resCliMeta.toast, cmd));
                              }}
                              title={resCliMeta.tooltip}
                              aria-label={resCliMeta.tooltip}
                              className="rounded p-1 text-slate-400 hover:bg-white/5 hover:text-sky-300"
                            >
                              {copiedKey === `res:cli:${cleanResOid}:${i}` ? (
                                <Check className="w-3 h-3 text-emerald-400" />
                              ) : (
                                <Terminal className="w-3 h-3" />
                              )}
                            </button>
                          </div>
                        )}
                      </div>
                    );
                  })
                ) : null}
              </div>
            </section>
          </>
        )}
      </div>
    </div>
  );
};
