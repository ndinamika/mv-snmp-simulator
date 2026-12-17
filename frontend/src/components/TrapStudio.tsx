import React, { useEffect, useState } from "react";
import {
  ArrowDownLeft,
  ArrowUpRight,
  Plus,
  Radio,
  Send,
  Trash2,
} from "lucide-react";
import {
  api,
  type DeviceSummary,
  type SnmpValueType,
  type TrapDestination,
  type TrapLogEntry,
  type TrapTemplate,
  type TrapVarBind,
} from "../api/client";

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
  devices: DeviceSummary[];
  trapLogs: TrapLogEntry[];
  onRefreshLogs: () => void;
  onNotify: (msg: string) => void;
}

export const TrapStudio: React.FC<Props> = ({
  devices,
  trapLogs,
  onRefreshLogs,
  onNotify,
}) => {
  const [destinations, setDestinations] = useState<TrapDestination[]>([]);
  const [selectedDeviceId, setSelectedDeviceId] = useState(devices[0]?.id || "");
  const [templates, setTemplates] = useState<TrapTemplate[]>([]);
  const [selectedTplId, setSelectedTplId] = useState("");
  const [editableVbs, setEditableVbs] = useState<TrapVarBind[]>([]);
  const [repeatCount, setRepeatCount] = useState(1);
  const [intervalMs, setIntervalMs] = useState(500);
  const [sending, setSending] = useState(false);

  // Mode: preset vs custom
  const [mode, setMode] = useState<"preset" | "custom">("preset");
  const [customOid, setCustomOid] = useState("1.3.6.1.4.1.99999.0.1");
  const [customVbs, setCustomVbs] = useState<TrapVarBind[]>([
    { oid: "1.3.6.1.4.1.99999.1.1", name: "alertMessage", type: "OctetString", value: "Test custom SNMP trap" },
  ]);

  // Add destination form
  const [showAddDest, setShowAddDest] = useState(false);
  const [newDest, setNewDest] = useState<TrapDestination>({
    id: "",
    name: "My NMS Receiver",
    host: "127.0.0.1",
    port: 162,
    enabled: true,
    version: "v2c",
    pdu_type: "trap",
    community: "public",
    v3_username: "snmpadmin",
    v3_auth_protocol: "SHA",
    v3_auth_key: "AuthPass123!",
    v3_priv_protocol: "AES128",
    v3_priv_key: "PrivPass123!",
  });

  const [logFilter, setLogFilter] = useState<"all" | "outbound" | "inbound">("all");

  const loadDestinations = async () => {
    setDestinations(await api.listDestinations());
  };

  useEffect(() => {
    loadDestinations();
  }, []);

  useEffect(() => {
    if (!selectedDeviceId && devices.length > 0) {
      setSelectedDeviceId(devices[0].id);
    }
  }, [devices, selectedDeviceId]);

  useEffect(() => {
    if (!selectedDeviceId) return;
    api.listTrapTemplates(selectedDeviceId).then((tpls) => {
      setTemplates(tpls);
      if (tpls.length > 0) {
        setSelectedTplId(tpls[0].id);
        setEditableVbs(tpls[0].varbinds);
      } else {
        setSelectedTplId("");
        setEditableVbs([]);
      }
    });
  }, [selectedDeviceId]);

  const handleSelectTpl = (id: string) => {
    setSelectedTplId(id);
    const found = templates.find((t) => t.id === id);
    if (found) setEditableVbs(found.varbinds.map((v) => ({ ...v })));
  };

  const handleFire = async () => {
    if (!selectedDeviceId) return;
    setSending(true);
    try {
      if (mode === "preset" && selectedTplId) {
        const logs = await api.sendTemplateTrap({
          device_id: selectedDeviceId,
          template_id: selectedTplId,
          override_varbinds: editableVbs,
          repeat_count: repeatCount,
          interval_ms: intervalMs,
        });
        onNotify(`Dispatched ${logs.length} trap(s) from ${selectedDeviceId}`);
      } else {
        const logs = await api.sendCustomTrap({
          device_id: selectedDeviceId,
          trap_oid: customOid,
          varbinds: customVbs,
          repeat_count: repeatCount,
          interval_ms: intervalMs,
        });
        onNotify(`Dispatched ${logs.length} custom trap(s)`);
      }
      onRefreshLogs();
    } catch (e) {
      onNotify(`Trap error: ${(e as Error).message}`);
    } finally {
      setSending(false);
    }
  };

  const handleToggleDest = async (d: TrapDestination) => {
    await api.upsertDestination({ ...d, enabled: !d.enabled });
    loadDestinations();
  };

  const handleSaveNewDest = async (e: React.FormEvent) => {
    e.preventDefault();
    const id =
      newDest.id.trim() ||
      `dest-${newDest.host.replace(/[^a-z0-9]/gi, "")}-${newDest.port}-${Date.now().toString().slice(-3)}`;
    await api.upsertDestination({ ...newDest, id });
    setShowAddDest(false);
    loadDestinations();
    onNotify(`Saved trap destination ${newDest.name}`);
  };

  const activeVbs = mode === "preset" ? editableVbs : customVbs;
  const setActiveVbs = mode === "preset" ? setEditableVbs : setCustomVbs;

  const visibleLogs = trapLogs.filter((l) => logFilter === "all" || l.direction === logFilter);

  return (
    <div className="space-y-5">
      {/* Top Row: Trap Destinations */}
      <div className="rounded-xl border border-[#233047] bg-[#111827] p-4 space-y-3">
        <div className="flex items-center justify-between">
          <div>
            <h2 className="text-sm font-semibold text-slate-100 flex items-center gap-2">
              <Radio className="w-4 h-4 text-amber-400" /> Trap & Inform Destinations
            </h2>
            <p className="text-xs text-slate-400">
              Enable one or more NMS receivers (Built-in receiver on UDP 1160 lets you verify traps right here).
            </p>
          </div>
          <button
            onClick={() => setShowAddDest((s) => !s)}
            className="flex items-center gap-1.5 rounded-lg bg-sky-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-sky-500"
          >
            <Plus className="w-3.5 h-3.5" /> Add NMS Target
          </button>
        </div>

        {showAddDest && (
          <form
            onSubmit={handleSaveNewDest}
            className="grid grid-cols-1 md:grid-cols-6 gap-2 rounded-lg border border-sky-500/40 bg-[#0c121e] p-3 text-xs"
          >
            <input
              required
              value={newDest.name}
              onChange={(e) => setNewDest({ ...newDest, name: e.target.value })}
              placeholder="Name (e.g. Zabbix)"
              className="rounded border border-[#2a3954] bg-[#111827] px-2.5 py-1.5 text-slate-100"
            />
            <input
              required
              value={newDest.host}
              onChange={(e) => setNewDest({ ...newDest, host: e.target.value })}
              placeholder="Host / IP"
              className="rounded border border-[#2a3954] bg-[#111827] px-2.5 py-1.5 font-mono text-slate-100"
            />
            <input
              type="number"
              required
              value={newDest.port}
              onChange={(e) => setNewDest({ ...newDest, port: Number(e.target.value) })}
              placeholder="Port (162)"
              className="rounded border border-[#2a3954] bg-[#111827] px-2.5 py-1.5 font-mono text-slate-100"
            />
            <select
              value={newDest.version}
              onChange={(e) => setNewDest({ ...newDest, version: e.target.value as "v2c" | "v3" })}
              className="rounded border border-[#2a3954] bg-[#111827] px-2.5 py-1.5 text-slate-100"
            >
              <option value="v2c">SNMPv2c</option>
              <option value="v3">SNMPv3</option>
            </select>
            {newDest.version === "v2c" ? (
              <input
                value={newDest.community}
                onChange={(e) => setNewDest({ ...newDest, community: e.target.value })}
                placeholder="Community"
                className="rounded border border-[#2a3954] bg-[#111827] px-2.5 py-1.5 font-mono text-slate-100"
              />
            ) : (
              <input
                value={newDest.v3_username}
                onChange={(e) => setNewDest({ ...newDest, v3_username: e.target.value })}
                placeholder="v3 Username"
                className="rounded border border-[#2a3954] bg-[#111827] px-2.5 py-1.5 font-mono text-slate-100"
              />
            )}
            <button
              type="submit"
              className="rounded bg-emerald-600 px-3 py-1.5 font-semibold text-white hover:bg-emerald-500"
            >
              Save Target
            </button>
          </form>
        )}

        <div className="grid grid-cols-1 md:grid-cols-3 gap-2.5">
          {destinations.map((d) => (
            <div
              key={d.id}
              className={`flex items-center justify-between rounded-lg border px-3 py-2.5 text-xs ${
                d.enabled
                  ? "border-emerald-500/40 bg-emerald-950/15"
                  : "border-[#1f2c44] bg-[#0c121e] opacity-70"
              }`}
            >
              <div>
                <div className="font-semibold text-slate-100">{d.name}</div>
                <div className="font-mono text-[11px] text-slate-400">
                  {d.host}:{d.port} · {d.version.toUpperCase()} {d.pdu_type.toUpperCase()}
                </div>
              </div>
              <div className="flex items-center gap-2">
                <button
                  onClick={() => handleToggleDest(d)}
                  className={`rounded px-2 py-1 text-[11px] font-medium ${
                    d.enabled
                      ? "bg-emerald-500/20 text-emerald-300"
                      : "bg-slate-800 text-slate-400"
                  }`}
                >
                  {d.enabled ? "Active" : "Off"}
                </button>
                <button
                  onClick={async () => {
                    await api.deleteDestination(d.id);
                    loadDestinations();
                  }}
                  className="text-slate-500 hover:text-rose-400"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>
          ))}
        </div>
      </div>

      {/* Middle Row: Trap Composer */}
      <div className="rounded-xl border border-[#233047] bg-[#111827] p-4 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <button
              onClick={() => setMode("preset")}
              className={`rounded-lg px-3 py-1.5 text-xs font-semibold ${
                mode === "preset"
                  ? "bg-sky-600 text-white"
                  : "bg-slate-800 text-slate-400 hover:text-slate-200"
              }`}
            >
              Vendor Trap Templates
            </button>
            <button
              onClick={() => setMode("custom")}
              className={`rounded-lg px-3 py-1.5 text-xs font-semibold ${
                mode === "custom"
                  ? "bg-sky-600 text-white"
                  : "bg-slate-800 text-slate-400 hover:text-slate-200"
              }`}
            >
              Custom OID Trap Builder
            </button>
          </div>

          <div className="flex flex-wrap items-center gap-2 text-xs">
            <span className="text-slate-400">Source Device:</span>
            <select
              value={selectedDeviceId}
              onChange={(e) => setSelectedDeviceId(e.target.value)}
              className="rounded-lg border border-[#2a3954] bg-[#0c121e] px-2.5 py-1.5 text-slate-100"
            >
              {devices.map((d) => (
                <option key={d.id} value={d.id}>
                  {d.name} ({d.vendor})
                </option>
              ))}
            </select>
            <span className="text-slate-400 ml-2">Repeat:</span>
            <input
              type="number"
              min={1}
              max={50}
              value={repeatCount}
              onChange={(e) => setRepeatCount(Number(e.target.value))}
              className="w-16 rounded-lg border border-[#2a3954] bg-[#0c121e] px-2 py-1.5 font-mono text-slate-100"
            />
            <span className="text-slate-400">Interval (ms):</span>
            <input
              type="number"
              min={50}
              max={10000}
              value={intervalMs}
              onChange={(e) => setIntervalMs(Number(e.target.value))}
              className="w-20 rounded-lg border border-[#2a3954] bg-[#0c121e] px-2 py-1.5 font-mono text-slate-100"
            />
          </div>
        </div>

        {mode === "preset" ? (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            <div>
              <label className="text-xs text-slate-400">Vendor Notification Template</label>
              <select
                value={selectedTplId}
                onChange={(e) => handleSelectTpl(e.target.value)}
                className="mt-1 w-full rounded-lg border border-[#2a3954] bg-[#0c121e] px-3 py-2 text-sm text-slate-100"
              >
                {templates.map((t) => (
                  <option key={t.id} value={t.id}>
                    [{t.severity.toUpperCase()}] {t.name} (.{t.trap_oid})
                  </option>
                ))}
              </select>
            </div>
            <div className="rounded-lg border border-[#1d293e] bg-[#0c121e] px-3 py-2 text-xs text-slate-400 flex flex-col justify-center">
              {templates.find((t) => t.id === selectedTplId)?.trap_oid && (
                <>
                  <div>
                    MIB: <strong className="text-slate-200">{templates.find((t) => t.id === selectedTplId)?.mib}</strong>
                  </div>
                  <div className="font-mono text-sky-300 mt-0.5">
                    Trap OID: .{templates.find((t) => t.id === selectedTplId)?.trap_oid}
                  </div>
                </>
              )}
            </div>
          </div>
        ) : (
          <div>
            <label className="text-xs text-slate-400">Custom Trap Enterprise / Notification OID</label>
            <input
              value={customOid}
              onChange={(e) => setCustomOid(e.target.value)}
              className="mt-1 w-full rounded-lg border border-[#2a3954] bg-[#0c121e] px-3 py-2 text-sm font-mono text-sky-300"
            />
          </div>
        )}

        {/* Varbinds editor */}
        <div className="space-y-2">
          <div className="flex items-center justify-between">
            <span className="text-xs font-medium text-slate-300">Trap VarBinds (editable payload)</span>
            <button
              onClick={() =>
                setActiveVbs([
                  ...activeVbs,
                  { oid: "1.3.6.1.4.1.99999.1.2", name: "extraVar", type: "OctetString", value: "" },
                ])
              }
              className="text-xs text-sky-400 hover:underline flex items-center gap-1"
            >
              <Plus className="w-3.5 h-3.5" /> Add VarBind
            </button>
          </div>
          {activeVbs.map((vb, i) => (
            <div key={i} className="grid grid-cols-1 md:grid-cols-12 gap-2 text-xs">
              <input
                value={vb.oid}
                onChange={(e) => {
                  const next = [...activeVbs];
                  next[i] = { ...vb, oid: e.target.value };
                  setActiveVbs(next);
                }}
                placeholder="OID"
                className="md:col-span-4 rounded border border-[#2a3954] bg-[#0c121e] px-2.5 py-1.5 font-mono text-sky-300"
              />
              <input
                value={vb.name}
                onChange={(e) => {
                  const next = [...activeVbs];
                  next[i] = { ...vb, name: e.target.value };
                  setActiveVbs(next);
                }}
                placeholder="Symbol"
                className="md:col-span-2 rounded border border-[#2a3954] bg-[#0c121e] px-2.5 py-1.5 text-slate-200"
              />
              <select
                value={vb.type}
                onChange={(e) => {
                  const next = [...activeVbs];
                  next[i] = { ...vb, type: e.target.value as SnmpValueType };
                  setActiveVbs(next);
                }}
                className="md:col-span-2 rounded border border-[#2a3954] bg-[#0c121e] px-2 py-1.5 text-slate-200"
              >
                {VALUE_TYPES.map((t) => (
                  <option key={t} value={t}>
                    {t}
                  </option>
                ))}
              </select>
              <input
                value={String(vb.value)}
                onChange={(e) => {
                  const next = [...activeVbs];
                  next[i] = { ...vb, value: e.target.value };
                  setActiveVbs(next);
                }}
                placeholder="Value"
                className="md:col-span-3 rounded border border-[#2a3954] bg-[#0c121e] px-2.5 py-1.5 font-mono text-emerald-300"
              />
              <button
                onClick={() => setActiveVbs(activeVbs.filter((_, idx) => idx !== i))}
                className="md:col-span-1 flex items-center justify-center rounded border border-[#2a3954] text-slate-400 hover:text-rose-400"
              >
                <Trash2 className="w-3.5 h-3.5" />
              </button>
            </div>
          ))}
        </div>

        <div className="flex justify-end pt-2">
          <button
            onClick={handleFire}
            disabled={sending}
            className="flex items-center gap-2 rounded-lg bg-amber-600 px-5 py-2 text-sm font-semibold text-white hover:bg-amber-500 disabled:opacity-50"
          >
            <Send className="w-4 h-4" />
            {sending
              ? "Sending..."
              : repeatCount > 1
              ? `Fire Burst (${repeatCount}x Traps)`
              : "Send SNMP Trap"}
          </button>
        </div>
      </div>

      {/* Bottom Row: Live Outbound & Built-In Receiver Trap Feed */}
      <div className="rounded-xl border border-[#233047] bg-[#111827] p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-sm font-semibold text-slate-100">
            Live Trap Stream (Outbound Sent & Inbound Built-In Receiver)
          </h3>
          <div className="flex items-center gap-2 text-xs">
            {(["all", "outbound", "inbound"] as const).map((f) => (
              <button
                key={f}
                onClick={() => setLogFilter(f)}
                className={`rounded-md px-2.5 py-1 capitalize ${
                  logFilter === f
                    ? "bg-sky-600 text-white"
                    : "bg-slate-800 text-slate-400 hover:text-slate-200"
                }`}
              >
                {f}
              </button>
            ))}
            <button
              onClick={async () => {
                await api.clearTrapLogs();
                onRefreshLogs();
              }}
              className="rounded-md bg-slate-800 px-2.5 py-1 text-slate-400 hover:text-rose-300"
            >
              Clear
            </button>
          </div>
        </div>

        <div className="max-h-96 overflow-y-auto space-y-2">
          {visibleLogs.length === 0 ? (
            <div className="py-8 text-center text-xs text-slate-500">
              No traps logged yet. Click &quot;Send SNMP Trap&quot; above or trigger a Fault Scenario.
            </div>
          ) : (
            visibleLogs.map((t) => (
              <div
                key={t.id + t.timestamp}
                className={`rounded-lg border p-3 text-xs space-y-1.5 ${
                  t.status === "error"
                    ? "border-rose-500/40 bg-rose-950/20"
                    : "border-[#1d293e] bg-[#0c121e]"
                }`}
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-2">
                    {t.direction === "outbound" ? (
                      <span className="inline-flex items-center gap-1 rounded bg-amber-500/20 px-2 py-0.5 text-[10px] font-semibold text-amber-300">
                        <ArrowUpRight className="w-3 h-3" /> OUTBOUND
                      </span>
                    ) : (
                      <span className="inline-flex items-center gap-1 rounded bg-emerald-500/20 px-2 py-0.5 text-[10px] font-semibold text-emerald-300">
                        <ArrowDownLeft className="w-3 h-3" /> RECEIVED
                      </span>
                    )}
                    <span className="font-semibold text-slate-100">{t.trap_name}</span>
                    <span className="font-mono text-sky-400">.{t.trap_oid}</span>
                    <span className="rounded bg-slate-800 px-1.5 py-0.5 text-[10px] text-slate-300 uppercase">
                      {t.version} {t.pdu_type}
                    </span>
                    {t.security_name && (
                      <span className="rounded bg-slate-800/80 px-1.5 py-0.5 font-mono text-[10px] text-slate-300">
                        {t.security_name}
                        {t.version === "v3" && t.security_level ? ` (${t.security_level})` : ""}
                      </span>
                    )}
                  </div>
                  <div className="text-[11px] text-slate-400">
                    {new Date(t.timestamp).toLocaleTimeString()} ·{" "}
                    <span className={t.status === "error" ? "text-rose-400 font-semibold" : "text-emerald-400"}>
                      {t.status.toUpperCase()}
                    </span>
                  </div>
                </div>
                <div className="text-[11px] text-slate-400 flex flex-wrap items-center gap-x-2">
                  <span>{t.source} → {t.destination}</span>
                  {t.engine_id && (
                    <span className="font-mono text-[10px] text-slate-500">
                      EngineID: {t.engine_id}
                    </span>
                  )}
                  {t.error && <span className="text-rose-400">({t.error})</span>}
                </div>
                {t.varbinds.length > 0 && (
                  <div className="mt-1 rounded bg-[#080c14] p-2 font-mono text-[11px] space-y-0.5">
                    {t.varbinds.map((vb, idx) => (
                      <div key={idx} className="flex gap-2">
                        <span className="text-sky-400">.{vb.oid}</span>
                        <span className="text-slate-500">[{vb.type}]</span>
                        <span className="text-emerald-300 break-all">{vb.value}</span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            ))
          )}
        </div>
      </div>
    </div>
  );
};
