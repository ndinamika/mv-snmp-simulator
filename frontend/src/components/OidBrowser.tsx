import React, { useState } from "react";
import { Check, Pin, PinOff, Play, Plus, Search, Trash2, X } from "lucide-react";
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
  const [confirmDeleteOid, setConfirmDeleteOid] = useState<string | null>(null);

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

  const handleRunPoll = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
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

  const saveInlineEdit = async (o: OidEntry) => {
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
  };

  return (
    <div className="space-y-5">
      {/* UDP SNMP Poll Tester */}
      <section className="surface-panel p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-base font-semibold text-slate-100">UDP SNMP poll tester</h2>
          <span className="text-xs text-slate-400">Sends live UDP packets to this agent</span>
        </div>

        <form onSubmit={handleRunPoll} className="grid grid-cols-1 sm:grid-cols-12 gap-3 items-end">
          <div className="sm:col-span-3 lg:col-span-2">
            <label htmlFor="poll-ver" className="field-label">
              Version
            </label>
            <select
              id="poll-ver"
              value={pollVer}
              onChange={(e) => setPollVer(e.target.value as "v2c" | "v3")}
              className="input-field"
            >
              <option value="v2c">SNMPv2c</option>
              <option value="v3">SNMPv3 (authPriv)</option>
            </select>
          </div>
          <div className="sm:col-span-3 lg:col-span-2">
            <label htmlFor="poll-op" className="field-label">
              Operation
            </label>
            <select
              id="poll-op"
              value={pollOp}
              onChange={(e) => setPollOp(e.target.value as "GET" | "WALK")}
              className="input-field"
            >
              <option value="WALK">SNMP WALK</option>
              <option value="GET">SNMP GET</option>
            </select>
          </div>
          <div className="sm:col-span-6 lg:col-span-6">
            <label htmlFor="poll-oid" className="field-label">
              Target OID
            </label>
            <input
              id="poll-oid"
              value={pollOid}
              onChange={(e) => setPollOid(e.target.value)}
              placeholder="1.3.6.1.2.1.1"
              className="input-field font-mono"
            />
          </div>
          <div className="sm:col-span-12 lg:col-span-2">
            <button type="submit" disabled={pollBusy} className="btn btn-primary w-full">
              <Play className="w-3.5 h-3.5 fill-current" aria-hidden="true" />
              <span>{pollBusy ? "Polling…" : "Run poll"}</span>
            </button>
          </div>
        </form>

        {pollRes && (
          <div className="rounded-lg border border-[var(--border-subtle)] bg-noc-inset p-3.5 text-xs font-mono">
            <div className="flex flex-wrap items-center justify-between gap-2 text-slate-400 mb-2.5 pb-2 border-b border-[var(--border-subtle)]">
              <span>
                Target: <strong className="text-slate-100">{pollRes.target}</strong> ({pollRes.version}{" "}
                {pollRes.operation})
              </span>
              <span
                className={`tabular-nums font-medium ${
                  pollRes.ok ? "text-emerald-300" : "text-rose-300"
                }`}
              >
                {pollRes.ok
                  ? `OK — ${pollRes.results.length} varbind${pollRes.results.length === 1 ? "" : "s"} in ${pollRes.duration_ms} ms`
                  : `Error: ${pollRes.error}`}
              </span>
            </div>
            {pollRes.ok && (
              <div className="max-h-52 overflow-y-auto space-y-1.5">
                {pollRes.results.map((r, i) => (
                  <div key={`${r.oid}-${i}`} className="flex flex-wrap gap-x-3 gap-y-0.5 text-xs">
                    <span className="text-sky-300 shrink-0">.{r.oid}</span>
                    <span className="text-slate-400 shrink-0">[{r.type}]</span>
                    <span className="text-emerald-300 break-all">{r.value}</span>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </section>

      {/* Search + Add Custom OID */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div className="relative flex-1">
          <label htmlFor="oid-search" className="sr-only">
            Filter OIDs by number, symbol, MIB, or value
          </label>
          <Search
            className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none"
            aria-hidden="true"
          />
          <input
            id="oid-search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Filter by OID, MIB symbol, or value…"
            className="input-field pl-10"
          />
        </div>
        <button
          type="button"
          onClick={() => setShowAdd((s) => !s)}
          aria-expanded={showAdd}
          className="btn btn-secondary shrink-0"
        >
          <Plus className="w-4 h-4" aria-hidden="true" />
          <span>{showAdd ? "Close form" : "Add custom OID"}</span>
        </button>
      </div>

      {showAdd && (
        <form onSubmit={handleAddOid} className="surface-panel p-5 space-y-4">
          <h3 className="text-sm font-semibold text-slate-100">Add custom OID</h3>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
            <div>
              <label htmlFor="new-oid-num" className="field-label">
                OID
              </label>
              <input
                id="new-oid-num"
                required
                value={newOid}
                onChange={(e) => setNewOid(e.target.value)}
                placeholder="1.3.6.1.4.1.9999.1.0"
                className="input-field font-mono"
              />
            </div>
            <div>
              <label htmlFor="new-oid-name" className="field-label">
                Symbol name
              </label>
              <input
                id="new-oid-name"
                value={newName}
                onChange={(e) => setNewName(e.target.value)}
                placeholder="customMetric.0"
                className="input-field"
              />
            </div>
            <div>
              <label htmlFor="new-oid-type" className="field-label">
                ASN.1 type
              </label>
              <select
                id="new-oid-type"
                value={newType}
                onChange={(e) => setNewType(e.target.value as SnmpValueType)}
                className="input-field"
              >
                {VALUE_TYPES.map((t) => (
                  <option key={t} value={t}>
                    {t}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label htmlFor="new-oid-val" className="field-label">
                Initial value
              </label>
              <input
                id="new-oid-val"
                required
                value={newVal}
                onChange={(e) => setNewVal(e.target.value)}
                placeholder="Value"
                className="input-field font-mono"
              />
            </div>
          </div>
          <div className="flex justify-end gap-2">
            <button type="button" onClick={() => setShowAdd(false)} className="btn btn-secondary">
              Cancel
            </button>
            <button type="submit" className="btn btn-primary">
              Save OID
            </button>
          </div>
        </form>
      )}

      {/* OID Table */}
      <div className="surface-panel overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-left text-[13px]">
            <thead className="border-b border-[var(--border-subtle)] bg-noc-rail text-slate-300 text-xs font-medium">
              <tr>
                <th className="px-4 py-3">OID</th>
                <th className="px-4 py-3">Symbol and MIB</th>
                <th className="px-4 py-3">Type</th>
                <th className="px-4 py-3">Live value</th>
                <th className="px-4 py-3 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--border-subtle)]">
              {filtered.length === 0 ? (
                <tr>
                  <td colSpan={5} className="px-4 py-10 text-center text-sm text-slate-400">
                    No OIDs match &ldquo;{search}&rdquo;.
                  </td>
                </tr>
              ) : (
                filtered.map((o) => {
                  const isEditing = editingOid === o.oid;
                  const isConfirmingDelete = confirmDeleteOid === o.oid;
                  return (
                    <tr key={o.oid} className="hover:bg-noc-hover/60 transition-colors">
                      <td className="px-4 py-2.5 font-mono text-sky-300 whitespace-nowrap">
                        <button
                          type="button"
                          title="Load OID into UDP poll tester"
                          onClick={() => {
                            setPollOid(o.oid);
                            setPollOp("GET");
                          }}
                          className="hover:underline text-left py-1"
                        >
                          .{o.oid}
                        </button>
                      </td>
                      <td className="px-4 py-2.5">
                        <div className="font-medium text-slate-100">{o.name}</div>
                        <div className="text-xs text-slate-400">{o.mib}</div>
                      </td>
                      <td className="px-4 py-2.5 font-mono text-xs text-slate-300 whitespace-nowrap">
                        {o.type}
                      </td>
                      <td className="px-4 py-2.5 font-mono max-w-xs">
                        {isEditing ? (
                          <div className="flex items-center gap-1.5">
                            <input
                              aria-label={`Value for ${o.name}`}
                              value={editVal}
                              onChange={(e) => setEditVal(e.target.value)}
                              onKeyDown={(e) => {
                                if (e.key === "Enter") saveInlineEdit(o);
                                if (e.key === "Escape") setEditingOid(null);
                              }}
                              className="input-field min-h-[34px] py-1 text-xs font-mono"
                              autoFocus
                            />
                            <button
                              type="button"
                              aria-label={`Save value for ${o.name}`}
                              onClick={() => saveInlineEdit(o)}
                              className="btn-icon bg-emerald-500/20 text-emerald-300 hover:bg-emerald-500/30"
                            >
                              <Check className="w-4 h-4" aria-hidden="true" />
                            </button>
                            <button
                              type="button"
                              aria-label="Cancel edit"
                              onClick={() => setEditingOid(null)}
                              className="btn-icon"
                            >
                              <X className="w-4 h-4" aria-hidden="true" />
                            </button>
                          </div>
                        ) : (
                          <button
                            type="button"
                            onClick={() => {
                              setEditingOid(o.oid);
                              setEditVal(String(o.value));
                            }}
                            title="Edit and pin OID value"
                            className="group/val inline-flex items-center gap-2 max-w-full text-left py-1 text-emerald-300 hover:text-sky-300 transition-colors"
                          >
                            <span className="truncate">{String(o.value)}</span>
                            {o.pinned && (
                              <span className="shrink-0 inline-flex items-center gap-1 rounded bg-amber-500/15 border border-amber-500/30 px-1.5 py-0.5 text-xs font-sans text-amber-300">
                                <Pin className="w-3 h-3" aria-hidden="true" /> Pinned
                              </span>
                            )}
                          </button>
                        )}
                      </td>
                      <td className="px-4 py-2.5 text-right whitespace-nowrap">
                        <div className="inline-flex items-center justify-end gap-1">
                          {o.pinned && (
                            <button
                              type="button"
                              onClick={() => onUnpin(o.oid)}
                              aria-label={`Unpin ${o.name}`}
                              title="Unpin and resume live telemetry"
                              className="btn-icon text-amber-300 hover:text-amber-200"
                            >
                              <PinOff className="w-4 h-4" aria-hidden="true" />
                            </button>
                          )}
                          {isConfirmingDelete ? (
                            <div className="inline-flex items-center gap-1.5">
                              <button
                                type="button"
                                onClick={async () => {
                                  await onDelete(o.oid);
                                  setConfirmDeleteOid(null);
                                }}
                                className="btn btn-danger min-h-[32px] px-2.5 text-xs"
                              >
                                Delete
                              </button>
                              <button
                                type="button"
                                onClick={() => setConfirmDeleteOid(null)}
                                className="btn btn-secondary min-h-[32px] px-2.5 text-xs"
                              >
                                Cancel
                              </button>
                            </div>
                          ) : (
                            <button
                              type="button"
                              onClick={() => setConfirmDeleteOid(o.oid)}
                              aria-label={`Delete OID ${o.oid}`}
                              title="Delete OID"
                              className="btn-icon hover:text-rose-300"
                            >
                              <Trash2 className="w-4 h-4" aria-hidden="true" />
                            </button>
                          )}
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
    </div>
  );
};
