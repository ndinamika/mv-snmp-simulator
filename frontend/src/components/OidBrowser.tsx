import React, { useMemo, useRef, useState } from "react";
import {
  Activity,
  Check,
  Copy,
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
import { buildSnmpCommand, copyToClipboard } from "../utils/snmpCli";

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

  // Built-in Live SNMP Poll Tester
  const testerRef = useRef<HTMLDivElement | null>(null);
  const [pollOid, setPollOid] = useState("1.3.6.1.2.1.1");
  const [pollOp, setPollOp] = useState<"GET" | "WALK">("WALK");
  const [pollVer, setPollVer] = useState<"v2c" | "v3">("v2c");
  const [pollBusy, setPollBusy] = useState(false);
  const [pollRes, setPollRes] = useState<SelfPollResponse | null>(null);
  const [highlightTester, setHighlightTester] = useState(false);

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

  const flashTester = () => {
    setHighlightTester(true);
    testerRef.current?.scrollIntoView({ behavior: "smooth", block: "nearest" });
    setTimeout(() => setHighlightTester(false), 900);
  };

  const runPoll = async (op: "GET" | "WALK", oid: string, ver: "v2c" | "v3") => {
    setPollBusy(true);
    try {
      const res = await onSelfPoll(op, oid, ver);
      setPollRes(res);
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
    } finally {
      setSavingEdit(false);
    }
  };

  const handleAddOid = async (e: React.FormEvent) => {
    e.preventDefault();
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
  };

  const handleCopy = async (key: string, text: string, label: string) => {
    const ok = await copyToClipboard(text);
    if (ok) {
      setCopiedKey(key);
      onNotify?.(label);
      setTimeout(() => setCopiedKey((cur) => (cur === key ? null : cur)), 1500);
    }
  };

  return (
    <div className="space-y-3">
      {/* Built-in Real UDP SNMP GET / WALK Tester */}
      <div
        ref={testerRef}
        className={`rounded-xl border bg-[#0e1726] p-3.5 space-y-2.5 transition-colors duration-300 ${
          highlightTester
            ? "border-sky-400 shadow-[0_0_24px_-8px_rgba(56,189,248,0.55)]"
            : "border-sky-500/30"
        }`}
      >
        <div className="flex flex-wrap items-center justify-between gap-2.5">
          <div>
            <h3 className="text-sm font-semibold text-sky-300">
              Live UDP SNMP Poll Tester
            </h3>
            <p className="text-[11px] text-slate-400">
              Sends real SNMP packets to this device&apos;s UDP listener. Click any OID below to load or poll it.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <select
              aria-label="SNMP version"
              value={pollVer}
              onChange={(e) => setPollVer(e.target.value as "v2c" | "v3")}
              className="rounded-lg border border-noc-borderStrong bg-noc-surface px-2.5 py-1.5 text-xs text-slate-100"
            >
              <option value="v2c">SNMPv2c</option>
              <option value="v3">SNMPv3 (authPriv)</option>
            </select>
            <select
              aria-label="SNMP operation"
              value={pollOp}
              onChange={(e) => setPollOp(e.target.value as "GET" | "WALK")}
              className="rounded-lg border border-noc-borderStrong bg-noc-surface px-2.5 py-1.5 text-xs text-slate-100"
            >
              <option value="WALK">SNMP WALK</option>
              <option value="GET">SNMP GET</option>
            </select>
            <input
              value={pollOid}
              onChange={(e) => setPollOid(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  handleRunPoll();
                }
              }}
              placeholder="OID e.g. 1.3.6.1.2.1.1"
              className="w-56 rounded-lg border border-noc-borderStrong bg-noc-surface px-3 py-1.5 text-xs font-mono text-slate-100 focus:border-sky-500"
            />
            <button
              type="button"
              onClick={handleRunPoll}
              disabled={pollBusy}
              className="inline-flex items-center gap-1.5 rounded-lg bg-sky-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-sky-500 transition disabled:opacity-50"
            >
              <Play className="w-3.5 h-3.5 fill-current" />
              {pollBusy ? "Polling..." : "Run Poll"}
            </button>
            {device && (
              <button
                type="button"
                onClick={() =>
                  handleCopy(
                    "tester:cli",
                    buildSnmpCommand(device, pollOp, pollOid, pollVer),
                    `Copied ${pollOp === "GET" ? "snmpget" : "snmpwalk"} CLI command`
                  )
                }
                title="Copy equivalent snmpget/snmpwalk CLI command"
                className="inline-flex items-center gap-1 rounded-lg border border-noc-borderStrong bg-noc-surface px-2.5 py-1.5 text-xs font-medium text-slate-300 hover:border-sky-500/40 hover:text-sky-300 transition"
              >
                {copiedKey === "tester:cli" ? (
                  <Check className="w-3.5 h-3.5 text-emerald-400" />
                ) : (
                  <Terminal className="w-3.5 h-3.5" />
                )}
                Copy CLI
              </button>
            )}
          </div>
        </div>

        {/* Quick Poll Presets */}
        <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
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

        {pollRes && (
          <div className="rounded-lg border border-noc-border bg-noc-code p-3 text-xs font-mono">
            <div className="flex flex-wrap items-center justify-between gap-2 text-slate-400 mb-2">
              <span>
                Target: <strong className="text-slate-200">{pollRes.target}</strong> (
                {pollRes.version} {pollRes.operation})
              </span>
              <div className="flex items-center gap-2.5">
                <span className={pollRes.ok ? "text-emerald-400" : "text-rose-400"}>
                  {pollRes.ok
                    ? `OK — ${pollRes.results.length} varbind(s) in ${pollRes.duration_ms}ms`
                    : `ERROR: ${pollRes.error}`}
                </span>
                <button
                  type="button"
                  onClick={() => setPollRes(null)}
                  title="Clear poll output"
                  className="rounded p-0.5 text-slate-500 hover:bg-white/5 hover:text-slate-200"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>
            {pollRes.ok && (
              <div className="max-h-48 overflow-y-auto space-y-1">
                {pollRes.results.map((r, i) => (
                  <div key={i} className="flex gap-3 text-[11px]">
                    <span className="text-sky-400 shrink-0">.{r.oid}</span>
                    <span className="text-slate-500 shrink-0">[{r.type}]</span>
                    <span className="text-emerald-300 break-all">{r.value}</span>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </div>

      {/* Search + MIB Chips + State Toggles + Add Custom OID */}
      <div className="rounded-xl border border-noc-border bg-noc-surface p-3 space-y-2.5">
        <div className="flex flex-wrap items-center justify-between gap-2.5">
          <div className="relative flex-1 min-w-[220px]">
            <Search className="w-4 h-4 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Filter by OID, MIB symbol, or live value..."
              className="w-full rounded-lg border border-noc-borderStrong bg-noc-inset pl-9 pr-8 py-1.5 text-xs text-slate-100 placeholder:text-slate-500 focus:border-sky-500"
            />
            {search && (
              <button
                type="button"
                onClick={() => setSearch("")}
                aria-label="Clear OID search"
                className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-500 hover:text-slate-200"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-1.5 text-xs">
            <button
              type="button"
              onClick={() => setPinnedOnly((v) => !v)}
              className={`inline-flex items-center gap-1 rounded-lg border px-2.5 py-1.5 text-[11px] font-medium transition ${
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
              className={`inline-flex items-center gap-1 rounded-lg border px-2.5 py-1.5 text-[11px] font-medium transition ${
                writableOnly
                  ? "border-sky-500/50 bg-sky-500/20 text-sky-200"
                  : "border-noc-border bg-noc-inset text-slate-400 hover:text-slate-200"
              }`}
            >
              Writable ({writableCount})
            </button>
            <button
              type="button"
              onClick={() => setAnimatedOnly((v) => !v)}
              className={`inline-flex items-center gap-1 rounded-lg border px-2.5 py-1.5 text-[11px] font-medium transition ${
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
              className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-indigo-500 transition"
            >
              <Plus className="w-3.5 h-3.5" /> Add OID
            </button>
          </div>
        </div>

        {/* Dynamic MIB Filter Pills */}
        <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-noc-border/70 text-[11px]">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-slate-500 font-medium">MIB:</span>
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
          className="grid grid-cols-1 md:grid-cols-5 gap-2.5 rounded-xl border border-indigo-500/40 bg-noc-surface p-3.5"
        >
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
              className="flex-1 rounded-lg bg-indigo-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-indigo-500"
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
        </form>
      )}

      {/* OID Table */}
      <div className="overflow-x-auto rounded-xl border border-noc-border bg-noc-surface">
        <table className="w-full table-fixed text-left text-xs">
          <thead className="border-b border-noc-border bg-noc-inset text-slate-400 uppercase text-[10px] font-semibold tracking-wider">
            <tr>
              <th className="w-[20%] px-2.5 py-2">OID</th>
              <th className="w-[20%] px-2.5 py-2">Symbol / MIB</th>
              <th className="w-[11%] px-2.5 py-2">Type / Gen</th>
              <th className="w-[39%] px-2.5 py-2">Live Value (click to edit)</th>
              <th className="w-[10%] px-2.5 py-2 text-right">Actions</th>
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
              filtered.map((o) => {
                const isEditing = editingOid === o.oid;
                const baselineDiffers =
                  o.pinned && String(o.value) !== String(o.baseline_value);

                return (
                  <tr key={o.oid} className="hover:bg-noc-elevated/70 transition-colors">
                    <td className="px-2.5 py-1.5 font-mono text-sky-300 align-top">
                      <div className="flex items-center gap-1 min-w-0">
                        <button
                          type="button"
                          title={`Load .${o.oid} into Live Poll Tester`}
                          onClick={() => {
                            setPollOid(o.oid);
                            setPollOp("GET");
                            flashTester();
                            onNotify?.(`Loaded .${o.oid} into Poll Tester`);
                          }}
                          className="truncate hover:underline text-left"
                        >
                          .{o.oid}
                        </button>
                        <button
                          type="button"
                          onClick={() => handleCopy(`oid:${o.oid}`, o.oid, `Copied OID .${o.oid}`)}
                          title="Copy OID"
                          className="shrink-0 rounded p-0.5 text-slate-500 hover:bg-white/5 hover:text-slate-200"
                        >
                          {copiedKey === `oid:${o.oid}` ? (
                            <Check className="w-3 h-3 text-emerald-400" />
                          ) : (
                            <Copy className="w-3 h-3" />
                          )}
                        </button>
                      </div>
                    </td>
                    <td className="px-2.5 py-1.5 align-top">
                      <div className="flex items-center gap-1.5 min-w-0">
                        <span className="font-medium text-slate-200 truncate" title={o.name}>
                          {o.name}
                        </span>
                        {o.writable && (
                          <span className="shrink-0 rounded bg-sky-500/10 border border-sky-500/25 px-1 py-0.2 text-[9px] font-mono text-sky-300">
                            RW
                          </span>
                        )}
                      </div>
                      <div className="text-[10px] text-slate-500 font-mono truncate" title={o.mib}>
                        {o.mib}
                      </div>
                    </td>
                    <td className="px-2.5 py-1.5 font-mono align-top">
                      <div className="text-slate-300 truncate">{o.type}</div>
                      {o.generator && (
                        <span className="inline-flex items-center gap-0.5 rounded bg-emerald-500/10 border border-emerald-500/25 px-1.5 py-0.2 text-[9px] text-emerald-300 mt-0.5 max-w-full truncate">
                          <Activity className="w-2.5 h-2.5 shrink-0" /> {o.generator.kind}
                        </span>
                      )}
                    </td>
                    <td className="px-2.5 py-1.5 font-mono align-top">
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
                          <div
                            onClick={() => {
                              setEditingOid(o.oid);
                              setEditVal(String(o.value));
                            }}
                            title={`${String(o.value)} — click to edit and pin`}
                            className="flex items-start gap-1.5 cursor-pointer text-emerald-300 hover:text-sky-300 min-w-0"
                          >
                            <span className="min-w-0 break-words whitespace-normal leading-snug">
                              {String(o.value)}
                            </span>
                            {o.pinned && (
                              <span className="shrink-0 inline-flex items-center gap-0.5 rounded bg-amber-500/20 px-1.5 py-0.5 text-[10px] text-amber-300">
                                <Pin className="w-2.5 h-2.5" /> pinned
                              </span>
                            )}
                          </div>
                          {baselineDiffers && (
                            <div className="text-[10px] text-slate-500 break-words whitespace-normal">
                              baseline: {String(o.baseline_value)}
                            </div>
                          )}
                        </div>
                      )}
                    </td>
                    <td className="px-2.5 py-1.5 text-right whitespace-nowrap align-top">
                      <div className="inline-flex items-center gap-0.5">
                        <button
                          type="button"
                          onClick={() => handleQuickRowPoll(o.oid)}
                          title="Run live SNMP GET on this OID"
                          className="rounded p-1 text-sky-400 hover:bg-white/5 hover:text-sky-300"
                        >
                          <Play className="w-3.5 h-3.5" />
                        </button>
                        {device && (
                          <button
                            type="button"
                            onClick={() =>
                              handleCopy(
                                `cli:${o.oid}`,
                                buildSnmpCommand(device, "GET", o.oid, pollVer),
                                `Copied snmpget command for .${o.oid}`
                              )
                            }
                            title="Copy snmpget CLI command"
                            className="rounded p-1 text-slate-400 hover:bg-white/5 hover:text-sky-300"
                          >
                            {copiedKey === `cli:${o.oid}` ? (
                              <Check className="w-3.5 h-3.5 text-emerald-400" />
                            ) : (
                              <Terminal className="w-3.5 h-3.5" />
                            )}
                          </button>
                        )}
                        {o.pinned && (
                          <button
                            type="button"
                            onClick={() => onUnpin(o.oid)}
                            title="Unpin (resume live telemetry)"
                            className="rounded p-1 text-amber-400 hover:bg-white/5"
                          >
                            <PinOff className="w-3.5 h-3.5" />
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => onDelete(o.oid)}
                          title="Delete OID"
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
      </div>
    </div>
  );
};
