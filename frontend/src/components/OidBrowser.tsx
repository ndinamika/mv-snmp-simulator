import React, { useState } from "react";
import {
  Check,
  Pin,
  PinOff,
  Play,
  Plus,
  Search,
  Trash2,
} from "lucide-react";
import type { OidEntry, SelfPollResponse, SnmpValueType } from "../api/client";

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

interface Props {
  oids: OidEntry[];
  onUpsert: (entry: Partial<OidEntry> & { oid: string; value: unknown }) => Promise<void>;
  onUnpin: (oid: string) => Promise<void>;
  onDelete: (oid: string) => Promise<void>;
  onSelfPoll: (op: "GET" | "WALK", oid: string, version: "v2c" | "v3") => Promise<SelfPollResponse>;
}

export const OidBrowser: React.FC<Props> = ({
  oids,
  onUpsert,
  onUnpin,
  onDelete,
  onSelfPoll,
}) => {
  const [search, setSearch] = useState("");
  const [editingOid, setEditingOid] = useState<string | null>(null);
  const [editVal, setEditVal] = useState("");

  // Add custom OID state
  const [showAdd, setShowAdd] = useState(false);
  const [newOid, setNewOid] = useState("1.3.6.1.4.1.99999.1.0");
  const [newName, setNewName] = useState("customMetric.0");
  const [newType, setNewType] = useState<SnmpValueType>("OctetString");
  const [newVal, setNewVal] = useState("custom-value");

  // Built-in Live SNMP Poll Tester
  const [pollOid, setPollOid] = useState("1.3.6.1.2.1.1");
  const [pollOp, setPollOp] = useState<"GET" | "WALK">("WALK");
  const [pollVer, setPollVer] = useState<"v2c" | "v3">("v2c");
  const [pollBusy, setPollBusy] = useState(false);
  const [pollRes, setPollRes] = useState<SelfPollResponse | null>(null);

  const filtered = oids.filter((o) => {
    if (!search.trim()) return true;
    const q = search.toLowerCase();
    return (
      o.oid.toLowerCase().includes(q) ||
      o.name.toLowerCase().includes(q) ||
      o.mib.toLowerCase().includes(q) ||
      String(o.value).toLowerCase().includes(q)
    );
  });

  const handleRunPoll = async () => {
    setPollBusy(true);
    try {
      const res = await onSelfPoll(pollOp, pollOid, pollVer);
      setPollRes(res);
    } finally {
      setPollBusy(false);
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

  return (
    <div className="space-y-4">
      {/* Built-in Real UDP SNMP GET / WALK Tester */}
      <div className="rounded-xl border border-sky-500/30 bg-[#0e1726] p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-sm font-semibold text-sky-300">
            Live UDP SNMP Poll Tester (sends real SNMP packets to this device)
          </h3>
          <div className="flex flex-wrap items-center gap-2">
            <select
              value={pollVer}
              onChange={(e) => setPollVer(e.target.value as "v2c" | "v3")}
              className="rounded-lg border border-[#2a3954] bg-[#111827] px-2.5 py-1.5 text-xs text-slate-100"
            >
              <option value="v2c">SNMPv2c</option>
              <option value="v3">SNMPv3 (authPriv)</option>
            </select>
            <select
              value={pollOp}
              onChange={(e) => setPollOp(e.target.value as "GET" | "WALK")}
              className="rounded-lg border border-[#2a3954] bg-[#111827] px-2.5 py-1.5 text-xs text-slate-100"
            >
              <option value="WALK">SNMP WALK</option>
              <option value="GET">SNMP GET</option>
            </select>
            <input
              value={pollOid}
              onChange={(e) => setPollOid(e.target.value)}
              placeholder="OID e.g. 1.3.6.1.2.1.1"
              className="w-60 rounded-lg border border-[#2a3954] bg-[#111827] px-3 py-1.5 text-xs font-mono text-slate-100 focus:border-sky-500 focus:outline-none"
            />
            <button
              onClick={handleRunPoll}
              disabled={pollBusy}
              className="flex items-center gap-1.5 rounded-lg bg-sky-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-sky-500 disabled:opacity-50"
            >
              <Play className="w-3.5 h-3.5 fill-current" />
              {pollBusy ? "Polling..." : "Run Poll"}
            </button>
          </div>
        </div>

        {pollRes && (
          <div className="rounded-lg border border-[#1f2c44] bg-[#080c14] p-3 text-xs font-mono">
            <div className="flex items-center justify-between text-slate-400 mb-2">
              <span>
                Target: <strong className="text-slate-200">{pollRes.target}</strong> ({pollRes.version} {pollRes.operation})
              </span>
              <span className={pollRes.ok ? "text-emerald-400" : "text-rose-400"}>
                {pollRes.ok
                  ? `OK — ${pollRes.results.length} varbind(s) in ${pollRes.duration_ms}ms`
                  : `ERROR: ${pollRes.error}`}
              </span>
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

      {/* Search + Add Custom OID */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="relative flex-1 min-w-[240px]">
          <Search className="w-4 h-4 text-slate-500 absolute left-3 top-2.5" />
          <input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Filter by OID, MIB symbol, or value..."
            className="w-full rounded-lg border border-[#233047] bg-[#111827] pl-9 pr-3 py-2 text-sm text-slate-100 focus:border-sky-500 focus:outline-none"
          />
        </div>
        <button
          onClick={() => setShowAdd((s) => !s)}
          className="flex items-center gap-1.5 rounded-lg bg-indigo-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-indigo-500"
        >
          <Plus className="w-4 h-4" /> Add Custom OID
        </button>
      </div>

      {showAdd && (
        <form
          onSubmit={handleAddOid}
          className="grid grid-cols-1 md:grid-cols-5 gap-2.5 rounded-xl border border-indigo-500/40 bg-[#111827] p-3"
        >
          <input
            required
            value={newOid}
            onChange={(e) => setNewOid(e.target.value)}
            placeholder="OID (e.g. 1.3.6.1.4.1.9999.1.0)"
            className="rounded-lg border border-[#2a3954] bg-[#0c121e] px-2.5 py-1.5 text-xs font-mono text-slate-100"
          />
          <input
            value={newName}
            onChange={(e) => setNewName(e.target.value)}
            placeholder="Symbol Name"
            className="rounded-lg border border-[#2a3954] bg-[#0c121e] px-2.5 py-1.5 text-xs text-slate-100"
          />
          <select
            value={newType}
            onChange={(e) => setNewType(e.target.value as SnmpValueType)}
            className="rounded-lg border border-[#2a3954] bg-[#0c121e] px-2.5 py-1.5 text-xs text-slate-100"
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
            className="rounded-lg border border-[#2a3954] bg-[#0c121e] px-2.5 py-1.5 text-xs font-mono text-slate-100"
          />
          <button
            type="submit"
            className="rounded-lg bg-indigo-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-indigo-500"
          >
            Save OID
          </button>
        </form>
      )}

      {/* OID Table */}
      <div className="overflow-x-auto rounded-xl border border-[#233047] bg-[#111827]">
        <table className="w-full text-left text-xs">
          <thead className="border-b border-[#233047] bg-[#0c121e] text-slate-400 uppercase text-[10px]">
            <tr>
              <th className="px-3 py-2.5">OID</th>
              <th className="px-3 py-2.5">Symbol / MIB</th>
              <th className="px-3 py-2.5">Type</th>
              <th className="px-3 py-2.5">Live Value</th>
              <th className="px-3 py-2.5 text-right">Actions</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-[#1b2538]">
            {filtered.map((o) => {
              const isEditing = editingOid === o.oid;
              return (
                <tr key={o.oid} className="hover:bg-[#162033]">
                  <td className="px-3 py-2 font-mono text-sky-300 whitespace-nowrap">
                    <button
                      title="Click to load OID into Live Tester"
                      onClick={() => {
                        setPollOid(o.oid);
                        setPollOp("GET");
                      }}
                      className="hover:underline"
                    >
                      .{o.oid}
                    </button>
                  </td>
                  <td className="px-3 py-2">
                    <div className="font-medium text-slate-200">{o.name}</div>
                    <div className="text-[10px] text-slate-500">{o.mib}</div>
                  </td>
                  <td className="px-3 py-2 font-mono text-slate-400">{o.type}</td>
                  <td className="px-3 py-2 font-mono max-w-xs">
                    {isEditing ? (
                      <div className="flex items-center gap-1.5">
                        <input
                          value={editVal}
                          onChange={(e) => setEditVal(e.target.value)}
                          className="w-full rounded border border-sky-500 bg-[#090d16] px-2 py-1 text-xs text-slate-100"
                          autoFocus
                        />
                        <button
                          onClick={async () => {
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
                          }}
                          className="rounded bg-emerald-600 p-1 text-white hover:bg-emerald-500"
                        >
                          <Check className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    ) : (
                      <div
                        onClick={() => {
                          setEditingOid(o.oid);
                          setEditVal(String(o.value));
                        }}
                        title="Click to edit and pin value"
                        className="cursor-pointer truncate text-emerald-300 hover:text-sky-300"
                      >
                        {String(o.value)}
                        {o.pinned && (
                          <span className="ml-2 inline-flex items-center gap-0.5 rounded bg-amber-500/20 px-1.5 py-0.5 text-[10px] text-amber-300">
                            <Pin className="w-2.5 h-2.5" /> pinned
                          </span>
                        )}
                      </div>
                    )}
                  </td>
                  <td className="px-3 py-2 text-right whitespace-nowrap space-x-1">
                    {o.pinned && (
                      <button
                        onClick={() => onUnpin(o.oid)}
                        title="Unpin (resume live telemetry)"
                        className="rounded p-1 text-amber-400 hover:bg-slate-800"
                      >
                        <PinOff className="w-3.5 h-3.5" />
                      </button>
                    )}
                    <button
                      onClick={() => onDelete(o.oid)}
                      title="Delete OID"
                      className="rounded p-1 text-slate-500 hover:bg-slate-800 hover:text-rose-400"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
};
