import React, { useEffect, useState } from "react";
import { ArrowDownLeft, ArrowUpRight, Plus, Radio, Send, Trash2 } from "lucide-react";
import {
  api,
  type DeviceSummary,
  type SnmpV3User,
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

interface EditableVarBind extends TrapVarBind {
  _rowId: string;
}

function withRowIds(vbs: TrapVarBind[]): EditableVarBind[] {
  return vbs.map((vb, i) => ({ ...vb, _rowId: `vb-${Date.now()}-${i}` }));
}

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
  const [confirmDeleteDestId, setConfirmDeleteDestId] = useState<string | null>(null);
  const [selectedDeviceId, setSelectedDeviceId] = useState(devices[0]?.id || "");
  const [templates, setTemplates] = useState<TrapTemplate[]>([]);
  const [selectedTplId, setSelectedTplId] = useState("");
  const [editableVbs, setEditableVbs] = useState<EditableVarBind[]>([]);
  const [repeatCount, setRepeatCount] = useState(1);
  const [intervalMs, setIntervalMs] = useState(500);
  const [sending, setSending] = useState(false);

  // Mode: preset vs custom
  const [mode, setMode] = useState<"preset" | "custom">("preset");
  const [customOid, setCustomOid] = useState("1.3.6.1.4.1.99999.0.1");
  const [customVbs, setCustomVbs] = useState<EditableVarBind[]>(() =>
    withRowIds([
      {
        oid: "1.3.6.1.4.1.99999.1.1",
        name: "alertMessage",
        type: "OctetString",
        value: "Test custom SNMP trap",
      },
    ])
  );

  // Add destination form
  const [showAddDest, setShowAddDest] = useState(false);
  const [destError, setDestError] = useState<string | null>(null);
  const [newDest, setNewDest] = useState<TrapDestination>({
    id: "",
    name: "NMS Receiver",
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
    try {
      setDestinations(await api.listDestinations());
    } catch {
      // Handled gracefully if offline
    }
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
    let cancelled = false;
    api
      .listTrapTemplates(selectedDeviceId)
      .then((tpls) => {
        if (cancelled) return;
        setTemplates(tpls);
        if (tpls.length > 0) {
          setSelectedTplId(tpls[0].id);
          setEditableVbs(withRowIds(tpls[0].varbinds));
        } else {
          setSelectedTplId("");
          setEditableVbs([]);
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [selectedDeviceId]);

  const handleSelectTpl = (id: string) => {
    setSelectedTplId(id);
    const found = templates.find((t) => t.id === id);
    if (found) setEditableVbs(withRowIds(found.varbinds));
  };

  const handleFire = async () => {
    if (!selectedDeviceId) return;
    setSending(true);
    try {
      if (mode === "preset" && selectedTplId) {
        const logs = await api.sendTemplateTrap({
          device_id: selectedDeviceId,
          template_id: selectedTplId,
          override_varbinds: editableVbs.map(({ _rowId: _, ...rest }) => rest),
          repeat_count: repeatCount,
          interval_ms: intervalMs,
        });
        onNotify(`Dispatched ${logs.length} trap${logs.length === 1 ? "" : "s"} from ${selectedDeviceId}`);
      } else {
        const logs = await api.sendCustomTrap({
          device_id: selectedDeviceId,
          trap_oid: customOid,
          varbinds: customVbs.map(({ _rowId: _, ...rest }) => rest),
          repeat_count: repeatCount,
          interval_ms: intervalMs,
        });
        onNotify(`Dispatched ${logs.length} custom trap${logs.length === 1 ? "" : "s"}`);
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
    setDestError(null);
    if (!newDest.name.trim() || !newDest.host.trim()) {
      setDestError("Provide both a destination name and host IP or hostname.");
      return;
    }
    const id =
      newDest.id.trim() ||
      `dest-${newDest.host.replace(/[^a-z0-9]/gi, "")}-${newDest.port}-${Date.now().toString().slice(-3)}`;
    try {
      await api.upsertDestination({ ...newDest, id });
      setShowAddDest(false);
      await loadDestinations();
      onNotify(`Saved trap destination "${newDest.name}"`);
    } catch (err) {
      setDestError((err as Error).message || "Unable to save destination.");
    }
  };

  const activeVbs = mode === "preset" ? editableVbs : customVbs;
  const setActiveVbs = mode === "preset" ? setEditableVbs : setCustomVbs;
  const selectedTemplate = templates.find((t) => t.id === selectedTplId);
  const visibleLogs = trapLogs.filter((l) => logFilter === "all" || l.direction === logFilter);

  return (
    <div className="space-y-6">
      {/* Trap Destinations */}
      <section className="surface-panel p-5 space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2 className="text-base font-semibold text-slate-100 flex items-center gap-2">
              <Radio className="w-4 h-4 text-amber-400" aria-hidden="true" />
              Trap and inform destinations
            </h2>
            <p className="text-[13px] text-slate-400 mt-0.5">
              Enable one or more NMS receivers. The built-in receiver on UDP 1160 verifies traps locally.
            </p>
          </div>
          <button
            type="button"
            onClick={() => {
              setDestError(null);
              setShowAddDest((s) => !s);
            }}
            aria-expanded={showAddDest}
            className="btn btn-secondary"
          >
            <Plus className="w-4 h-4" aria-hidden="true" />
            <span>{showAddDest ? "Close form" : "Add destination"}</span>
          </button>
        </div>

        {showAddDest && (
          <form
            onSubmit={handleSaveNewDest}
            className="rounded-xl border border-[var(--border-strong)] bg-noc-inset p-4 space-y-4"
          >
            {destError && (
              <div
                role="alert"
                className="rounded-lg border border-rose-500/40 bg-rose-950/30 px-3 py-2 text-sm text-rose-200"
              >
                {destError}
              </div>
            )}

            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-6 gap-3">
              <div className="lg:col-span-2">
                <label htmlFor="dest-name" className="field-label">
                  Destination name
                </label>
                <input
                  id="dest-name"
                  required
                  value={newDest.name}
                  onChange={(e) => setNewDest({ ...newDest, name: e.target.value })}
                  placeholder="Zabbix Primary"
                  className="input-field"
                />
              </div>
              <div className="lg:col-span-2">
                <label htmlFor="dest-host" className="field-label">
                  Host or IP
                </label>
                <input
                  id="dest-host"
                  required
                  value={newDest.host}
                  onChange={(e) => setNewDest({ ...newDest, host: e.target.value })}
                  placeholder="127.0.0.1"
                  className="input-field font-mono"
                />
              </div>
              <div>
                <label htmlFor="dest-port" className="field-label">
                  UDP port
                </label>
                <input
                  id="dest-port"
                  type="number"
                  inputMode="numeric"
                  min={1}
                  max={65535}
                  required
                  value={newDest.port}
                  onChange={(e) => setNewDest({ ...newDest, port: Number(e.target.value) })}
                  className="input-field font-mono tabular-nums"
                />
              </div>
              <div>
                <label htmlFor="dest-pdu" className="field-label">
                  PDU type
                </label>
                <select
                  id="dest-pdu"
                  value={newDest.pdu_type}
                  onChange={(e) =>
                    setNewDest({ ...newDest, pdu_type: e.target.value as "trap" | "inform" })
                  }
                  className="input-field"
                >
                  <option value="trap">TRAP</option>
                  <option value="inform">INFORM</option>
                </select>
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-6 gap-3">
              <div>
                <label htmlFor="dest-version" className="field-label">
                  SNMP version
                </label>
                <select
                  id="dest-version"
                  value={newDest.version}
                  onChange={(e) =>
                    setNewDest({ ...newDest, version: e.target.value as "v2c" | "v3" })
                  }
                  className="input-field"
                >
                  <option value="v2c">SNMPv2c</option>
                  <option value="v3">SNMPv3</option>
                </select>
              </div>

              {newDest.version === "v2c" ? (
                <div className="sm:col-span-2">
                  <label htmlFor="dest-comm" className="field-label">
                    Community string
                  </label>
                  <input
                    id="dest-comm"
                    value={newDest.community}
                    onChange={(e) => setNewDest({ ...newDest, community: e.target.value })}
                    className="input-field font-mono"
                  />
                </div>
              ) : (
                <>
                  <div>
                    <label htmlFor="dest-v3-user" className="field-label">
                      USM username
                    </label>
                    <input
                      id="dest-v3-user"
                      value={newDest.v3_username}
                      onChange={(e) => setNewDest({ ...newDest, v3_username: e.target.value })}
                      className="input-field font-mono"
                    />
                  </div>
                  <div>
                    <label htmlFor="dest-v3-authp" className="field-label">
                      Auth protocol
                    </label>
                    <select
                      id="dest-v3-authp"
                      value={newDest.v3_auth_protocol}
                      onChange={(e) =>
                        setNewDest({
                          ...newDest,
                          v3_auth_protocol: e.target.value as SnmpV3User["auth_protocol"],
                        })
                      }
                      className="input-field"
                    >
                      {["NONE", "MD5", "SHA", "SHA256", "SHA512"].map((p) => (
                        <option key={p} value={p}>
                          {p}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label htmlFor="dest-v3-authk" className="field-label">
                      Auth key
                    </label>
                    <input
                      id="dest-v3-authk"
                      type="password"
                      value={newDest.v3_auth_key}
                      onChange={(e) => setNewDest({ ...newDest, v3_auth_key: e.target.value })}
                      className="input-field font-mono"
                    />
                  </div>
                  <div>
                    <label htmlFor="dest-v3-privp" className="field-label">
                      Priv protocol
                    </label>
                    <select
                      id="dest-v3-privp"
                      value={newDest.v3_priv_protocol}
                      onChange={(e) =>
                        setNewDest({
                          ...newDest,
                          v3_priv_protocol: e.target.value as SnmpV3User["priv_protocol"],
                        })
                      }
                      className="input-field"
                    >
                      {["NONE", "DES", "AES128", "AES192", "AES256"].map((p) => (
                        <option key={p} value={p}>
                          {p}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label htmlFor="dest-v3-privk" className="field-label">
                      Priv key
                    </label>
                    <input
                      id="dest-v3-privk"
                      type="password"
                      value={newDest.v3_priv_key}
                      onChange={(e) => setNewDest({ ...newDest, v3_priv_key: e.target.value })}
                      className="input-field font-mono"
                    />
                  </div>
                </>
              )}
            </div>

            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setShowAddDest(false)}
                className="btn btn-secondary"
              >
                Cancel
              </button>
              <button type="submit" className="btn btn-primary">
                Save destination
              </button>
            </div>
          </form>
        )}

        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-3">
          {destinations.map((d) => (
            <div
              key={d.id}
              className={`flex items-center justify-between gap-3 rounded-lg border px-3.5 py-3 ${
                d.enabled
                  ? "border-emerald-500/35 bg-emerald-950/15"
                  : "border-[var(--border-subtle)] bg-noc-inset opacity-80"
              }`}
            >
              <div className="min-w-0">
                <div className="text-sm font-medium text-slate-100 truncate">{d.name}</div>
                <div className="font-mono tabular-nums text-xs text-slate-400 truncate mt-0.5">
                  {d.host}:{d.port} · {d.version.toUpperCase()} {d.pdu_type.toUpperCase()}
                </div>
              </div>
              <div className="flex items-center gap-1.5 shrink-0">
                <button
                  type="button"
                  onClick={() => handleToggleDest(d)}
                  aria-pressed={d.enabled}
                  className={`btn min-h-[34px] px-2.5 text-xs ${
                    d.enabled ? "btn-success-subtle" : "btn-secondary"
                  }`}
                >
                  {d.enabled ? "Active" : "Off"}
                </button>
                {confirmDeleteDestId === d.id ? (
                  <button
                    type="button"
                    onClick={async () => {
                      await api.deleteDestination(d.id);
                      setConfirmDeleteDestId(null);
                      loadDestinations();
                    }}
                    className="btn btn-danger min-h-[34px] px-2.5 text-xs"
                  >
                    Confirm
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={() => setConfirmDeleteDestId(d.id)}
                    aria-label={`Delete destination ${d.name}`}
                    title="Delete destination"
                    className="btn-icon hover:text-rose-300"
                  >
                    <Trash2 className="w-4 h-4" aria-hidden="true" />
                  </button>
                )}
              </div>
            </div>
          ))}
        </div>
      </section>

      {/* Trap Composer */}
      <section className="surface-panel p-5 space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div role="tablist" aria-label="Trap composer mode" className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              role="tab"
              aria-selected={mode === "preset"}
              onClick={() => setMode("preset")}
              className={`filter-chip ${mode === "preset" ? "filter-chip-active" : ""}`}
            >
              Vendor trap templates
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={mode === "custom"}
              onClick={() => setMode("custom")}
              className={`filter-chip ${mode === "custom" ? "filter-chip-active" : ""}`}
            >
              Custom OID builder
            </button>
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-12 gap-4 items-end">
          <div className="lg:col-span-5">
            <label htmlFor="trap-source-dev" className="field-label">
              Source device
            </label>
            <select
              id="trap-source-dev"
              value={selectedDeviceId}
              onChange={(e) => setSelectedDeviceId(e.target.value)}
              className="input-field"
            >
              {devices.map((d) => (
                <option key={d.id} value={d.id}>
                  {d.name} ({d.vendor})
                </option>
              ))}
            </select>
          </div>

          <div className="lg:col-span-3">
            <label htmlFor="trap-repeat" className="field-label">
              Repeat count (1–50)
            </label>
            <input
              id="trap-repeat"
              type="number"
              inputMode="numeric"
              min={1}
              max={50}
              value={repeatCount}
              onChange={(e) => setRepeatCount(Math.max(1, Math.min(50, Number(e.target.value) || 1)))}
              className="input-field font-mono tabular-nums"
            />
          </div>

          <div className="lg:col-span-4">
            <label htmlFor="trap-interval" className="field-label">
              Burst interval (ms)
            </label>
            <input
              id="trap-interval"
              type="number"
              inputMode="numeric"
              min={50}
              max={10000}
              value={intervalMs}
              onChange={(e) => setIntervalMs(Number(e.target.value) || 50)}
              className="input-field font-mono tabular-nums"
            />
          </div>
        </div>

        {mode === "preset" ? (
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 items-end">
            <div>
              <label htmlFor="trap-tpl" className="field-label">
                Vendor notification template
              </label>
              <select
                id="trap-tpl"
                value={selectedTplId}
                onChange={(e) => handleSelectTpl(e.target.value)}
                className="input-field"
              >
                {templates.map((t) => (
                  <option key={t.id} value={t.id}>
                    [{t.severity.toUpperCase()}] {t.name} (.{t.trap_oid})
                  </option>
                ))}
              </select>
            </div>
            {selectedTemplate && (
              <div className="rounded-lg border border-[var(--border-subtle)] bg-noc-inset px-3.5 py-2.5 text-xs space-y-1">
                <div className="text-slate-400">
                  MIB: <strong className="text-slate-100">{selectedTemplate.mib}</strong>
                </div>
                <div className="font-mono text-sky-300 break-all">
                  Trap OID: .{selectedTemplate.trap_oid}
                </div>
              </div>
            )}
          </div>
        ) : (
          <div>
            <label htmlFor="custom-trap-oid" className="field-label">
              Custom trap notification OID
            </label>
            <input
              id="custom-trap-oid"
              value={customOid}
              onChange={(e) => setCustomOid(e.target.value)}
              className="input-field font-mono text-sky-300"
            />
          </div>
        )}

        {/* Varbinds editor */}
        <div className="space-y-3 pt-2 border-t border-[var(--border-subtle)]">
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-sm font-medium text-slate-200">VarBind payload</h3>
            <button
              type="button"
              onClick={() =>
                setActiveVbs([
                  ...activeVbs,
                  {
                    _rowId: `vb-${Date.now()}-${activeVbs.length}`,
                    oid: "1.3.6.1.4.1.99999.1.2",
                    name: "extraVar",
                    type: "OctetString",
                    value: "",
                  },
                ])
              }
              className="btn btn-secondary min-h-[34px] px-3 text-xs"
            >
              <Plus className="w-3.5 h-3.5" aria-hidden="true" />
              <span>Add VarBind</span>
            </button>
          </div>

          <div className="space-y-3">
            {activeVbs.map((vb) => (
              <div key={vb._rowId} className="grid grid-cols-1 md:grid-cols-12 gap-2.5 items-end">
                <div className="md:col-span-4">
                  <label htmlFor={`vb-oid-${vb._rowId}`} className="field-label">
                    OID
                  </label>
                  <input
                    id={`vb-oid-${vb._rowId}`}
                    value={vb.oid}
                    onChange={(e) =>
                      setActiveVbs(
                        activeVbs.map((row) =>
                          row._rowId === vb._rowId ? { ...row, oid: e.target.value } : row
                        )
                      )
                    }
                    className="input-field font-mono text-sky-300"
                  />
                </div>
                <div className="md:col-span-2">
                  <label htmlFor={`vb-sym-${vb._rowId}`} className="field-label">
                    Symbol
                  </label>
                  <input
                    id={`vb-sym-${vb._rowId}`}
                    value={vb.name}
                    onChange={(e) =>
                      setActiveVbs(
                        activeVbs.map((row) =>
                          row._rowId === vb._rowId ? { ...row, name: e.target.value } : row
                        )
                      )
                    }
                    className="input-field"
                  />
                </div>
                <div className="md:col-span-2">
                  <label htmlFor={`vb-type-${vb._rowId}`} className="field-label">
                    Type
                  </label>
                  <select
                    id={`vb-type-${vb._rowId}`}
                    value={vb.type}
                    onChange={(e) =>
                      setActiveVbs(
                        activeVbs.map((row) =>
                          row._rowId === vb._rowId
                            ? { ...row, type: e.target.value as SnmpValueType }
                            : row
                        )
                      )
                    }
                    className="input-field"
                  >
                    {VALUE_TYPES.map((t) => (
                      <option key={t} value={t}>
                        {t}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="md:col-span-3">
                  <label htmlFor={`vb-val-${vb._rowId}`} className="field-label">
                    Value
                  </label>
                  <input
                    id={`vb-val-${vb._rowId}`}
                    value={String(vb.value)}
                    onChange={(e) =>
                      setActiveVbs(
                        activeVbs.map((row) =>
                          row._rowId === vb._rowId ? { ...row, value: e.target.value } : row
                        )
                      )
                    }
                    className="input-field font-mono text-emerald-300"
                  />
                </div>
                <div className="md:col-span-1 flex justify-end">
                  <button
                    type="button"
                    onClick={() => setActiveVbs(activeVbs.filter((row) => row._rowId !== vb._rowId))}
                    aria-label={`Remove VarBind ${vb.name || vb.oid}`}
                    title="Remove VarBind"
                    className="btn-icon border border-[var(--border-strong)] hover:text-rose-300"
                  >
                    <Trash2 className="w-4 h-4" aria-hidden="true" />
                  </button>
                </div>
              </div>
            ))}
          </div>
        </div>

        <div className="flex justify-end pt-2">
          <button
            type="button"
            onClick={handleFire}
            disabled={sending || !selectedDeviceId}
            className="btn btn-primary w-full sm:w-auto"
          >
            <Send className="w-4 h-4" aria-hidden="true" />
            <span>
              {sending
                ? "Sending…"
                : repeatCount > 1
                ? `Send burst (${repeatCount} traps)`
                : "Send SNMP trap"}
            </span>
          </button>
        </div>
      </section>

      {/* Trap Stream (clean 2-level divide-y list) */}
      <section className="surface-panel overflow-hidden">
        <div className="px-5 py-4 border-b border-[var(--border-subtle)] flex flex-wrap items-center justify-between gap-3">
          <h2 className="text-base font-semibold text-slate-100">Trap stream</h2>
          <div className="flex flex-wrap items-center gap-2">
            {(["all", "outbound", "inbound"] as const).map((f) => (
              <button
                key={f}
                type="button"
                aria-pressed={logFilter === f}
                onClick={() => setLogFilter(f)}
                className={`filter-chip capitalize ${logFilter === f ? "filter-chip-active" : ""}`}
              >
                {f}
              </button>
            ))}
            <button
              type="button"
              onClick={async () => {
                await api.clearTrapLogs();
                onRefreshLogs();
              }}
              className="btn btn-secondary min-h-[34px] px-3 text-xs"
            >
              Clear stream
            </button>
          </div>
        </div>

        <div className="max-h-[420px] overflow-y-auto divide-y divide-[var(--border-subtle)]">
          {visibleLogs.length === 0 ? (
            <div className="py-10 px-4 text-center text-sm text-slate-400">
              No traps logged yet. Send a trap from the composer or trigger a fault scenario.
            </div>
          ) : (
            visibleLogs.map((t) => (
              <div
                key={`${t.id}-${t.timestamp}-${t.direction}`}
                className={`px-5 py-3.5 text-[13px] space-y-2 ${
                  t.status === "error" ? "bg-rose-950/15" : ""
                }`}
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-2">
                    {t.direction === "outbound" ? (
                      <span className="inline-flex items-center gap-1 rounded bg-amber-500/15 px-2 py-0.5 text-xs font-medium text-amber-300">
                        <ArrowUpRight className="w-3.5 h-3.5" aria-hidden="true" />
                        Outbound
                      </span>
                    ) : (
                      <span className="inline-flex items-center gap-1 rounded bg-emerald-500/15 px-2 py-0.5 text-xs font-medium text-emerald-300">
                        <ArrowDownLeft className="w-3.5 h-3.5" aria-hidden="true" />
                        Received
                      </span>
                    )}
                    <span className="font-semibold text-slate-100">{t.trap_name}</span>
                    <span className="font-mono text-xs text-sky-300">.{t.trap_oid}</span>
                    <span className="rounded bg-noc-inset border border-[var(--border-subtle)] px-2 py-0.5 text-xs font-mono text-slate-300 uppercase">
                      {t.version} {t.pdu_type}
                    </span>
                    {t.security_name && (
                      <span className="font-mono text-xs text-slate-400">
                        {t.security_name}
                        {t.version === "v3" && t.security_level ? ` (${t.security_level})` : ""}
                      </span>
                    )}
                  </div>
                  <div className="text-xs font-mono tabular-nums text-slate-400">
                    {new Date(t.timestamp).toLocaleTimeString()} ·{" "}
                    <span
                      className={
                        t.status === "error"
                          ? "text-rose-300 font-semibold"
                          : "text-emerald-300 font-medium"
                      }
                    >
                      {t.status}
                    </span>
                  </div>
                </div>

                <div className="text-xs text-slate-400 flex flex-wrap items-center gap-x-3 gap-y-1">
                  <span className="font-mono">
                    {t.source} → {t.destination}
                  </span>
                  {t.engine_id && <span className="font-mono">EngineID: {t.engine_id}</span>}
                  {t.error && <span className="text-rose-300">{t.error}</span>}
                </div>

                {t.varbinds.length > 0 && (
                  <div className="rounded-lg bg-noc-inset px-3 py-2 font-mono text-xs space-y-1">
                    {t.varbinds.map((vb, idx) => (
                      <div key={`${vb.oid}-${idx}`} className="flex flex-wrap gap-x-2.5 gap-y-0.5">
                        <span className="text-sky-300">.{vb.oid}</span>
                        <span className="text-slate-400">[{vb.type}]</span>
                        <span className="text-emerald-300 break-all">{vb.value}</span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            ))
          )}
        </div>
      </section>
    </div>
  );
};
