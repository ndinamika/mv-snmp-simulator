import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  ArrowDownLeft,
  ArrowUpRight,
  Check,
  ChevronDown,
  ChevronRight,
  Copy,
  Eye,
  EyeOff,
  Loader2,
  Pause,
  Pencil,
  Play,
  Plus,
  Radio,
  Search,
  Send,
  Trash2,
  X,
} from "lucide-react";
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
import type { ConfirmDialogOptions } from "./ConfirmDialog";
import { copyToClipboard } from "../utils/snmpCli";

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

const AUTH_PROTOCOLS: SnmpV3User["auth_protocol"][] = [
  "NONE",
  "MD5",
  "SHA",
  "SHA224",
  "SHA256",
  "SHA384",
  "SHA512",
];

const PRIV_PROTOCOLS: SnmpV3User["priv_protocol"][] = [
  "NONE",
  "DES",
  "AES128",
  "AES192",
  "AES256",
];

function getTrapStatusBadge(t: TrapLogEntry): {
  label: string;
  textClass: string;
  cardClass: string;
} {
  if (t.status === "error") {
    if (t.direction === "outbound" && t.pdu_type === "inform") {
      return {
        label: "FAILED (NO ACK)",
        textClass: "text-amber-300",
        cardClass: "border-amber-500/45 bg-amber-950/20",
      };
    }
    return {
      label: "ERROR",
      textClass: "text-rose-400",
      cardClass: "border-rose-500/40 bg-rose-950/20",
    };
  }
  if (t.direction === "outbound" && t.status === "sent") {
    if (t.pdu_type === "inform") {
      return {
        label: "CONFIRMED (INFORM ACK)",
        textClass: "text-emerald-400",
        cardClass: "border-emerald-500/30 bg-noc-inset",
      };
    }
    return {
      label: "SENT (UDP TRAP)",
      textClass: "text-sky-300",
      cardClass: "border-noc-border/80 bg-noc-inset",
    };
  }
  return {
    label: t.status.toUpperCase(),
    textClass: "text-emerald-400",
    cardClass: "border-noc-border/80 bg-noc-inset",
  };
}

function emptyDest(): TrapDestination {
  return {
    id: "",
    name: "",
    host: "127.0.0.1",
    port: 162,
    enabled: true,
    version: "v2c",
    pdu_type: "trap",
    community: "public",
    v3_username: "snmpadmin",
    v3_auth_protocol: "SHA",
    v3_auth_key: "",
    v3_priv_protocol: "AES128",
    v3_priv_key: "",
  };
}

interface Props {
  devices: DeviceSummary[];
  activeDeviceId?: string | null;
  trapLogs: TrapLogEntry[];
  onRefreshLogs: () => void;
  onNotify: (msg: string) => void;
  onRequestConfirm?: (opts: ConfirmDialogOptions, action: () => Promise<void>) => void;
}

export const TrapStudio: React.FC<Props> = ({
  devices,
  activeDeviceId,
  trapLogs,
  onRefreshLogs,
  onNotify,
  onRequestConfirm,
}) => {
  const [destinations, setDestinations] = useState<TrapDestination[]>([]);
  const [receiverStatus, setReceiverStatus] = useState<{
    running: boolean;
    port: number;
    enabled: boolean;
  } | null>(null);

  const [selectedDeviceId, setSelectedDeviceId] = useState(
    activeDeviceId || devices[0]?.id || ""
  );
  const [templates, setTemplates] = useState<TrapTemplate[]>([]);
  const [selectedTplId, setSelectedTplId] = useState("");
  const [editableVbs, setEditableVbs] = useState<TrapVarBind[]>([]);
  const [repeatCount, setRepeatCount] = useState(1);
  const [intervalMs, setIntervalMs] = useState(500);
  const [sending, setSending] = useState(false);
  const [testingDestId, setTestingDestId] = useState<string | null>(null);
  const [selectedDestIds, setSelectedDestIds] = useState<string[]>([]);
  const destSelectionInitRef = useRef(false);

  // Composer mode
  const [mode, setMode] = useState<"preset" | "custom">("preset");
  const [customOid, setCustomOid] = useState("1.3.6.1.4.1.99999.0.1");
  const [customVbs, setCustomVbs] = useState<TrapVarBind[]>([
    {
      oid: "1.3.6.1.4.1.99999.1.1",
      name: "alertMessage",
      type: "OctetString",
      value: "Test custom SNMP trap",
    },
  ]);

  // Add / Edit destination modal
  const [showDestModal, setShowDestModal] = useState(false);
  const [editingDestId, setEditingDestId] = useState<string | null>(null);
  const [destDraft, setDestDraft] = useState<TrapDestination>(emptyDest());
  const [revealAuthKey, setRevealAuthKey] = useState(false);
  const [revealPrivKey, setRevealPrivKey] = useState(false);

  // Stream filters, pause & row expand state
  const [logFilter, setLogFilter] = useState<"all" | "outbound" | "inbound">("all");
  const [streamSearch, setStreamSearch] = useState("");
  const [streamPaused, setStreamPaused] = useState(false);
  const [pausedSnapshot, setPausedSnapshot] = useState<TrapLogEntry[]>([]);
  const [expandedLogs, setExpandedLogs] = useState<Record<string, boolean>>({});
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  const loadDestinations = async () => {
    try {
      const list = await api.listDestinations();
      setDestinations(list);
      setSelectedDestIds((prev) => {
        if (!destSelectionInitRef.current) {
          destSelectionInitRef.current = true;
          return list.filter((d) => d.enabled).map((d) => d.id);
        }
        const validIds = new Set(list.map((d) => d.id));
        return prev.filter((id) => validIds.has(id));
      });
    } catch (err) {
      onNotify(`Failed loading trap destinations: ${(err as Error).message}`);
    }
  };

  useEffect(() => {
    loadDestinations().catch(() => {});
    api
      .trapReceiverStatus()
      .then(setReceiverStatus)
      .catch(() => {});
  }, []);

  useEffect(() => {
    if (!showDestModal) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setShowDestModal(false);
        setEditingDestId(null);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [showDestModal]);

  useEffect(() => {
    if (activeDeviceId && devices.some((d) => d.id === activeDeviceId)) {
      setSelectedDeviceId(activeDeviceId);
    } else if (!selectedDeviceId && devices.length > 0) {
      setSelectedDeviceId(devices[0].id);
    }
  }, [activeDeviceId, devices, selectedDeviceId]);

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
          setEditableVbs(tpls[0].varbinds.map((v) => ({ ...v })));
        } else {
          setSelectedTplId("");
          setEditableVbs([]);
        }
      })
      .catch((err) => {
        if (!cancelled) {
          onNotify(`Failed loading trap templates: ${(err as Error).message}`);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [selectedDeviceId]);

  const activeDestinations = useMemo(
    () => destinations.filter((d) => d.enabled),
    [destinations]
  );

  const selectedDestinations = useMemo(
    () => destinations.filter((d) => selectedDestIds.includes(d.id)),
    [destinations, selectedDestIds]
  );

  const toggleSelectedDest = (id: string) => {
    setSelectedDestIds((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]
    );
  };

  const handleSelectTpl = (id: string) => {
    setSelectedTplId(id);
    const found = templates.find((t) => t.id === id);
    if (found) setEditableVbs(found.varbinds.map((v) => ({ ...v })));
  };

  const handleFire = async () => {
    if (!selectedDeviceId) return;
    if (selectedDestinations.length === 0) {
      onNotify("Error: Select at least one trap target before sending.");
      return;
    }
    const targetIds = selectedDestinations.map((d) => d.id);
    const targetSummary =
      selectedDestinations.length === 1
        ? selectedDestinations[0].name
        : `${targetIds.length} targets`;
    setSending(true);
    try {
      if (mode === "preset" && selectedTplId) {
        const logs = await api.sendTemplateTrap({
          device_id: selectedDeviceId,
          template_id: selectedTplId,
          destination_ids: targetIds,
          override_varbinds: editableVbs,
          repeat_count: repeatCount,
          interval_ms: intervalMs,
        });
        onNotify(
          `Dispatched ${logs.length} trap(s) from ${selectedDeviceId} to ${targetSummary}`
        );
      } else {
        const logs = await api.sendCustomTrap({
          device_id: selectedDeviceId,
          trap_oid: customOid,
          varbinds: customVbs,
          destination_ids: targetIds,
          repeat_count: repeatCount,
          interval_ms: intervalMs,
        });
        onNotify(`Dispatched ${logs.length} custom trap(s) to ${targetSummary}`);
      }
      onRefreshLogs();
    } catch (e) {
      onNotify(`Trap error: ${(e as Error).message}`);
    } finally {
      setSending(false);
    }
  };

  const handleTestSingleTarget = async (dest: TrapDestination) => {
    if (!selectedDeviceId) {
      onNotify("Error: Select a source device first.");
      return;
    }
    setTestingDestId(dest.id);
    try {
      let logs: TrapLogEntry[];
      if (selectedTplId) {
        logs = await api.sendTemplateTrap({
          device_id: selectedDeviceId,
          template_id: selectedTplId,
          destination_ids: [dest.id],
          repeat_count: 1,
          interval_ms: 50,
        });
      } else {
        logs = await api.sendCustomTrap({
          device_id: selectedDeviceId,
          trap_oid: "1.3.6.1.4.1.99999.0.1",
          varbinds: [
            {
              oid: "1.3.6.1.4.1.99999.1.1",
              name: "testMessage",
              type: "OctetString",
              value: `NetSim test trap from ${selectedDeviceId}`,
            },
          ],
          destination_ids: [dest.id],
          repeat_count: 1,
          interval_ms: 50,
        });
      }
      const err = logs.find((l) => l.status === "error");
      if (err) {
        onNotify(`Test trap error (${dest.name}): ${err.error || "failed"}`);
      } else {
        onNotify(`Sent test trap to ${dest.name} (${dest.host}:${dest.port})`);
      }
      onRefreshLogs();
    } catch (e) {
      onNotify(`Test trap error (${dest.name}): ${(e as Error).message}`);
    } finally {
      setTestingDestId((cur) => (cur === dest.id ? null : cur));
    }
  };

  const handleToggleDest = async (d: TrapDestination) => {
    try {
      await api.upsertDestination({ ...d, enabled: !d.enabled });
      loadDestinations();
    } catch (e) {
      onNotify(`Target update failed: ${(e as Error).message}`);
    }
  };

  const openNewDestModal = () => {
    setEditingDestId(null);
    setDestDraft(emptyDest());
    setRevealAuthKey(false);
    setRevealPrivKey(false);
    setShowDestModal(true);
  };

  const openEditDestModal = (d: TrapDestination) => {
    setEditingDestId(d.id);
    setDestDraft({ ...d });
    setRevealAuthKey(false);
    setRevealPrivKey(false);
    setShowDestModal(true);
  };

  const handleSaveDest = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      const id =
        editingDestId ||
        destDraft.id.trim() ||
        `dest-${destDraft.host.replace(/[^a-z0-9]/gi, "")}-${destDraft.port}-${Date.now()
          .toString()
          .slice(-3)}`;
      const payload: TrapDestination = {
        ...destDraft,
        id,
        v3_priv_protocol:
          destDraft.v3_auth_protocol === "NONE" ? "NONE" : destDraft.v3_priv_protocol,
      };
      await api.upsertDestination(payload);
      if (!editingDestId && payload.enabled) {
        setSelectedDestIds((prev) => (prev.includes(id) ? prev : [...prev, id]));
      }
      setShowDestModal(false);
      setEditingDestId(null);
      loadDestinations();
      onNotify(
        editingDestId ? `Updated target ${payload.name}` : `Saved trap destination ${payload.name}`
      );
    } catch (err) {
      onNotify(`Failed to save target: ${(err as Error).message}`);
    }
  };

  const handleTogglePause = () => {
    if (!streamPaused) {
      setPausedSnapshot(trapLogs);
      setStreamPaused(true);
    } else {
      setStreamPaused(false);
    }
  };

  const activeLogsSource = streamPaused ? pausedSnapshot : trapLogs;
  const pausedBufferedCount = streamPaused
    ? Math.max(0, trapLogs.length - pausedSnapshot.length)
    : 0;

  const outboundCount = useMemo(
    () => activeLogsSource.filter((l) => l.direction === "outbound").length,
    [activeLogsSource]
  );
  const inboundCount = useMemo(
    () => activeLogsSource.filter((l) => l.direction === "inbound").length,
    [activeLogsSource]
  );

  const visibleLogs = useMemo(() => {
    const q = streamSearch.trim().toLowerCase();
    return activeLogsSource.filter((l) => {
      if (logFilter !== "all" && l.direction !== logFilter) return false;
      if (!q) return true;
      const vbs = l.varbinds.map((v) => `${v.oid} ${v.name} ${v.value}`).join(" ");
      const hay = `${l.trap_name} ${l.trap_oid} ${l.source} ${l.destination} ${l.version} ${l.pdu_type} ${l.security_name ?? ""} ${vbs}`.toLowerCase();
      return hay.includes(q);
    });
  }, [activeLogsSource, logFilter, streamSearch]);

  const activeVbs = mode === "preset" ? editableVbs : customVbs;
  const setActiveVbs = mode === "preset" ? setEditableVbs : setCustomVbs;
  const selectedTpl = templates.find((t) => t.id === selectedTplId);

  const handleCopy = async (key: string, text: string, msg: string) => {
    if (await copyToClipboard(text)) {
      setCopiedKey(key);
      onNotify(msg);
      setTimeout(() => setCopiedKey((cur) => (cur === key ? null : cur)), 1400);
    }
  };

  return (
    <div className="space-y-4">
      {/* Page Header */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-3">
          <div>
            <h1 className="text-xl font-bold tracking-tight text-white">SNMP Trap &amp; Inform Studio</h1>
            <p className="text-xs text-slate-400 mt-0.5">
              Manage NMS trap targets, send vendor or custom notifications, and inspect live trap traffic.
            </p>
          </div>
          {receiverStatus && (
            <span
              className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-[11px] font-medium ${
                receiverStatus.running
                  ? "border-emerald-500/35 bg-emerald-500/10 text-emerald-300"
                  : "border-rose-500/40 bg-rose-500/15 text-rose-300"
              }`}
            >
              <span
                className={`h-1.5 w-1.5 rounded-full ${
                  receiverStatus.running ? "bg-emerald-400" : "bg-rose-400"
                }`}
              />
              Built-in Receiver UDP :{receiverStatus.port}{" "}
              {receiverStatus.running ? "Listening" : "Stopped"}
            </span>
          )}
        </div>

        <button
          type="button"
          onClick={openNewDestModal}
          className="inline-flex items-center gap-1.5 rounded-lg bg-sky-600 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-sky-500 transition"
        >
          <Plus className="w-3.5 h-3.5" /> Add NMS Target
        </button>
      </div>

      {/* Compact Destinations Strip */}
      <div className="noc-card p-3.5 space-y-2.5">
        <div className="flex items-center justify-between text-xs">
          <span className="font-semibold text-slate-200 flex items-center gap-1.5">
            <Radio className="w-3.5 h-3.5 text-amber-400" />
            Trap Destinations ({activeDestinations.length}/{destinations.length} active)
          </span>
        </div>

        {destinations.length === 0 ? (
          <div className="rounded-lg border border-dashed border-noc-border bg-noc-inset/60 py-5 text-center text-xs text-slate-500">
            No NMS trap targets configured yet. Click &quot;Add NMS Target&quot; to begin.
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 2xl:grid-cols-3 gap-2.5">
            {destinations.map((d) => (
              <div
                key={d.id}
                title={`${d.name} — ${d.host}:${d.port} (${d.version.toUpperCase()} ${d.pdu_type.toUpperCase()})`}
                className={`flex flex-wrap items-center justify-between gap-2 rounded-lg border px-3 py-2 text-xs transition ${
                  d.enabled
                    ? "border-emerald-500/35 bg-emerald-950/15"
                    : "border-noc-border bg-noc-inset opacity-80"
                }`}
              >
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="font-semibold text-slate-100 leading-snug break-words">
                      {d.name}
                    </span>
                    <span
                      className={`shrink-0 rounded px-1.5 py-px font-mono text-[10px] font-semibold uppercase ${
                        d.version === "v3"
                          ? "bg-sky-500/15 text-sky-300 border border-sky-500/30"
                          : "bg-slate-700/70 text-slate-300 border border-slate-600/50"
                      }`}
                    >
                      {d.version}
                    </span>
                  </div>
                  <div className="font-mono text-[11px] text-slate-400 break-all mt-0.5">
                    {d.host}:{d.port} · {d.pdu_type.toUpperCase()}
                    {d.version === "v3" && d.v3_username ? ` · ${d.v3_username}` : ""}
                  </div>
                </div>
                <div className="flex items-center gap-1 shrink-0">
                  <button
                    type="button"
                    onClick={() => handleToggleDest(d)}
                    title="Enable/disable for automatic fault & threshold traps"
                    className={`rounded-md px-2 py-1 text-[11px] font-medium transition ${
                      d.enabled
                        ? "bg-emerald-500/20 text-emerald-300 hover:bg-emerald-500/30"
                        : "bg-slate-800 text-slate-400 hover:text-slate-200"
                    }`}
                  >
                    {d.enabled ? "Active" : "Off"}
                  </button>
                  <button
                    type="button"
                    disabled={testingDestId === d.id || !selectedDeviceId}
                    onClick={() => handleTestSingleTarget(d)}
                    title={`Send one test trap to ${d.name}`}
                    className="inline-flex items-center gap-1 rounded-md border border-noc-borderStrong bg-noc-surface px-2 py-1 text-[11px] font-medium text-amber-300 hover:border-amber-500/45 transition disabled:opacity-50"
                  >
                    {testingDestId === d.id ? (
                      <Loader2 className="w-3 h-3 animate-spin" />
                    ) : (
                      <Send className="w-3 h-3" />
                    )}
                    Test
                  </button>
                  <button
                    type="button"
                    onClick={() => openEditDestModal(d)}
                    title={`Edit ${d.name}`}
                    className="rounded p-1 text-slate-400 hover:bg-white/5 hover:text-sky-300 transition"
                  >
                    <Pencil className="w-3.5 h-3.5" />
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      const doDelete = async () => {
                        await api.deleteDestination(d.id);
                        loadDestinations();
                        onNotify(`Deleted trap target ${d.name}`);
                      };
                      if (onRequestConfirm) {
                        onRequestConfirm(
                          {
                            title: `Delete trap destination "${d.name}"?`,
                            description: `Outbound SNMP traps and informs will no longer be delivered to ${d.host}:${d.port}.`,
                            confirmLabel: "Delete Target",
                            variant: "danger",
                          },
                          doDelete
                        );
                      } else {
                        doDelete();
                      }
                    }}
                    title="Delete destination"
                    className="rounded p-1 text-slate-500 hover:bg-rose-500/10 hover:text-rose-400 transition"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Main Split: Composer (Left) + Live Stream (Right) */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-4 items-start">
        <div className="xl:col-span-7 noc-card p-4 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2.5">
            <div className="inline-flex items-center rounded-lg border border-noc-border bg-noc-inset p-0.5 text-xs">
              <button
                type="button"
                onClick={() => setMode("preset")}
                className={`rounded-md px-3 py-1.5 font-medium transition ${
                  mode === "preset" ? "bg-sky-600 text-white" : "text-slate-400 hover:text-slate-200"
                }`}
              >
                Vendor Templates
              </button>
              <button
                type="button"
                onClick={() => setMode("custom")}
                className={`rounded-md px-3 py-1.5 font-medium transition ${
                  mode === "custom" ? "bg-sky-600 text-white" : "text-slate-400 hover:text-slate-200"
                }`}
              >
                Custom OID
              </button>
            </div>

            <div className="flex items-center gap-2 text-xs">
              <label className="text-slate-400">Source:</label>
              <select
                aria-label="Source device"
                value={selectedDeviceId}
                onChange={(e) => setSelectedDeviceId(e.target.value)}
                className="rounded-lg border border-noc-borderStrong bg-noc-inset px-2.5 py-1.5 text-slate-100 min-w-[200px]"
              >
                {devices.map((d) => (
                  <option key={d.id} value={d.id}>
                    {d.name} ({d.vendor})
                  </option>
                ))}
              </select>
            </div>
          </div>

          {mode === "preset" ? (
            <div className="space-y-2">
              <select
                aria-label="Vendor notification template"
                value={selectedTplId}
                onChange={(e) => handleSelectTpl(e.target.value)}
                className="w-full rounded-lg border border-noc-borderStrong bg-noc-inset px-3 py-2 text-xs text-slate-100"
              >
                {templates.map((t) => (
                  <option key={t.id} value={t.id}>
                    [{t.severity.toUpperCase()}] {t.name} (.{t.trap_oid})
                  </option>
                ))}
              </select>
              {selectedTpl && (
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-noc-border/80 bg-noc-inset px-3 py-2 text-xs">
                  <span className="text-slate-400 truncate">
                    <strong className="font-mono text-slate-200">{selectedTpl.mib}</strong>
                    {selectedTpl.description ? ` — ${selectedTpl.description}` : ""}
                  </span>
                  <button
                    type="button"
                    onClick={() =>
                      handleCopy("tpl:oid", selectedTpl.trap_oid, `Copied .${selectedTpl.trap_oid}`)
                    }
                    className="inline-flex items-center gap-1 font-mono text-slate-300 hover:text-sky-300"
                  >
                    .{selectedTpl.trap_oid}
                    {copiedKey === "tpl:oid" ? (
                      <Check className="w-3 h-3 text-emerald-400" />
                    ) : (
                      <Copy className="w-3 h-3 text-slate-500" />
                    )}
                  </button>
                </div>
              )}
            </div>
          ) : (
            <div>
              <label className="text-xs font-medium text-slate-400">
                Notification / Enterprise OID
              </label>
              <input
                value={customOid}
                onChange={(e) => setCustomOid(e.target.value)}
                className="mt-1 w-full rounded-lg border border-noc-borderStrong bg-noc-inset px-3 py-2 text-xs font-mono text-slate-100"
              />
            </div>
          )}

          {/* VarBinds */}
          <div className="space-y-2">
            <div className="flex items-center justify-between text-xs">
              <span className="font-medium text-slate-300">VarBinds ({activeVbs.length})</span>
              <button
                type="button"
                onClick={() =>
                  setActiveVbs([
                    ...activeVbs,
                    {
                      oid: "1.3.6.1.4.1.99999.1.2",
                      name: "extraVar",
                      type: "OctetString",
                      value: "",
                    },
                  ])
                }
                className="inline-flex items-center gap-1 text-sky-400 hover:text-sky-300"
              >
                <Plus className="w-3.5 h-3.5" /> Add VarBind
              </button>
            </div>
            {activeVbs.map((vb, i) => (
              <div key={i} className="grid grid-cols-1 md:grid-cols-12 gap-1.5 text-xs">
                <input
                  value={vb.oid}
                  onChange={(e) => {
                    const next = [...activeVbs];
                    next[i] = { ...vb, oid: e.target.value };
                    setActiveVbs(next);
                  }}
                  placeholder="OID"
                  className="md:col-span-4 rounded-lg border border-noc-borderStrong bg-noc-inset px-2 py-1.5 font-mono text-slate-200"
                />
                <input
                  value={vb.name}
                  onChange={(e) => {
                    const next = [...activeVbs];
                    next[i] = { ...vb, name: e.target.value };
                    setActiveVbs(next);
                  }}
                  placeholder="Symbol"
                  className="md:col-span-2 rounded-lg border border-noc-borderStrong bg-noc-inset px-2 py-1.5 text-slate-200"
                />
                <select
                  value={vb.type}
                  onChange={(e) => {
                    const next = [...activeVbs];
                    next[i] = { ...vb, type: e.target.value as SnmpValueType };
                    setActiveVbs(next);
                  }}
                  className="md:col-span-2 rounded-lg border border-noc-borderStrong bg-noc-inset px-2 py-1.5 text-slate-200"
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
                  className="md:col-span-3 rounded-lg border border-noc-borderStrong bg-noc-inset px-2 py-1.5 font-mono text-emerald-300"
                />
                <button
                  type="button"
                  onClick={() => setActiveVbs(activeVbs.filter((_, idx) => idx !== i))}
                  title="Remove varbind"
                  className="md:col-span-1 flex items-center justify-center rounded-lg border border-noc-borderStrong bg-noc-inset text-slate-400 hover:text-rose-400"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              </div>
            ))}
          </div>

          {/* Target Selection */}
          <div className="space-y-2 pt-3 border-t border-noc-border text-xs">
            <div className="flex items-center justify-between">
              <span className="font-medium text-slate-300">
                Send To ({selectedDestinations.length}/{destinations.length})
              </span>
              {destinations.length > 1 && (
                <div className="flex items-center gap-2 text-[11px]">
                  <button
                    type="button"
                    onClick={() =>
                      setSelectedDestIds(destinations.filter((d) => d.enabled).map((d) => d.id))
                    }
                    className="text-sky-400 hover:underline"
                  >
                    Active
                  </button>
                  <button
                    type="button"
                    onClick={() => setSelectedDestIds(destinations.map((d) => d.id))}
                    className="text-sky-400 hover:underline"
                  >
                    All
                  </button>
                  <button
                    type="button"
                    onClick={() => setSelectedDestIds([])}
                    className="text-slate-400 hover:text-slate-200 hover:underline"
                  >
                    None
                  </button>
                </div>
              )}
            </div>

            <div className="flex flex-wrap gap-1.5">
              {destinations.map((d) => {
                const checked = selectedDestIds.includes(d.id);
                const isOnlySelected = checked && selectedDestIds.length === 1;
                return (
                  <div
                    key={d.id}
                    className={`inline-flex items-center rounded-lg border text-[11px] transition ${
                      checked
                        ? "border-amber-500/45 bg-amber-500/15 text-amber-100"
                        : "border-noc-border bg-noc-inset text-slate-400 hover:text-slate-200"
                    }`}
                  >
                    <label
                      className="inline-flex items-center gap-1.5 px-2.5 py-1 cursor-pointer select-none"
                      title={
                        d.enabled
                          ? `${d.name} — ${d.host}:${d.port} (${d.version.toUpperCase()} ${d.pdu_type.toUpperCase()})`
                          : `${d.name} — ${d.host}:${d.port} (${d.version.toUpperCase()} ${d.pdu_type.toUpperCase()}) — globally Off for automatic traps; check to target on this manual send`
                      }
                    >
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={() => toggleSelectedDest(d.id)}
                        className="rounded border-noc-borderStrong bg-noc-surface text-amber-500"
                      />
                      <span className="font-medium leading-snug">{d.name}</span>
                      <span className="font-mono text-[10px] opacity-75 shrink-0">
                        {d.version.toUpperCase()} :{d.port}
                      </span>
                      {!d.enabled && (
                        <span className="rounded bg-slate-800/90 px-1 py-px text-[9px] uppercase tracking-wide text-slate-400">
                          off
                        </span>
                      )}
                    </label>
                    {destinations.length > 1 && (
                      <button
                        type="button"
                        onClick={() => setSelectedDestIds([d.id])}
                        title={`Target only ${d.name} on this send`}
                        className={`border-l px-1.5 py-1 text-[10px] font-medium transition ${
                          isOnlySelected
                            ? "border-amber-500/35 text-amber-300"
                            : "border-noc-border/70 text-slate-500 hover:text-sky-300"
                        }`}
                      >
                        Only
                      </button>
                    )}
                  </div>
                );
              })}
            </div>
          </div>

          {/* Burst & Send Footer */}
          <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-noc-border/70">
            <div className="flex items-center gap-2 text-xs">
              <span className="text-slate-400">Repeat:</span>
              <input
                type="number"
                aria-label="Repeat count"
                min={1}
                max={50}
                value={repeatCount}
                onChange={(e) => setRepeatCount(Number(e.target.value))}
                className="w-16 rounded-lg border border-noc-borderStrong bg-noc-inset px-2 py-1 font-mono text-slate-100"
              />
              <span className="text-slate-400">Interval (ms):</span>
              <input
                type="number"
                aria-label="Interval ms"
                min={50}
                max={10000}
                value={intervalMs}
                onChange={(e) => setIntervalMs(Number(e.target.value))}
                className="w-20 rounded-lg border border-noc-borderStrong bg-noc-inset px-2 py-1 font-mono text-slate-100"
              />
            </div>

            <div className="flex items-center gap-3">
              {selectedDestinations.length === 0 && (
                <span className="inline-flex items-center gap-1 text-xs text-amber-400">
                  <AlertTriangle className="w-3.5 h-3.5" /> Select a target
                </span>
              )}
              <button
                type="button"
                onClick={handleFire}
                disabled={sending || selectedDestinations.length === 0}
                title={
                  selectedDestinations.length > 0
                    ? `Send to: ${selectedDestinations.map((d) => `${d.name} (${d.host}:${d.port})`).join(", ")}`
                    : "Select at least one target"
                }
                className="inline-flex items-center gap-2 rounded-lg bg-amber-600 px-4 py-2 text-xs font-semibold text-white hover:bg-amber-500 transition disabled:opacity-50"
              >
                <Send className="w-3.5 h-3.5 shrink-0" />
                <span className="truncate max-w-[240px]">
                  {sending
                    ? "Sending..."
                    : repeatCount > 1
                    ? selectedDestinations.length === 1
                      ? `Send Burst (${repeatCount}x) → ${selectedDestinations[0].name}`
                      : `Send Burst (${repeatCount}x · ${selectedDestinations.length} targets)`
                    : selectedDestinations.length === 1
                    ? `Send Trap → ${selectedDestinations[0].name}`
                    : selectedDestinations.length > 1
                    ? `Send Trap (${selectedDestinations.length} targets)`
                    : "Send Trap"}
                </span>
              </button>
            </div>
          </div>
        </div>

        {/* Live Trap Stream */}
        <div className="xl:col-span-5 noc-card p-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-sm font-semibold text-slate-100">Live Trap Stream</h2>
            <div className="flex items-center gap-1.5 text-xs">
              <button
                type="button"
                onClick={handleTogglePause}
                className={`inline-flex items-center gap-1 rounded-lg border px-2.5 py-1 text-[11px] font-medium transition ${
                  streamPaused
                    ? "border-amber-500/50 bg-amber-500/20 text-amber-200"
                    : "border-noc-borderStrong bg-noc-inset text-slate-300 hover:text-white"
                }`}
              >
                {streamPaused ? (
                  <>
                    <Play className="w-3 h-3 fill-current" />
                    Resume{pausedBufferedCount > 0 ? ` (+${pausedBufferedCount})` : ""}
                  </>
                ) : (
                  <>
                    <Pause className="w-3 h-3" /> Pause
                  </>
                )}
              </button>
              <button
                type="button"
                onClick={async () => {
                  await api.clearTrapLogs();
                  setPausedSnapshot([]);
                  onRefreshLogs();
                }}
                className="rounded-lg border border-noc-borderStrong bg-noc-inset px-2.5 py-1 text-[11px] text-slate-400 hover:text-rose-300 transition"
              >
                Clear
              </button>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 text-xs">
            <div className="relative flex-1 min-w-[140px]">
              <Search className="w-3.5 h-3.5 text-slate-500 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                value={streamSearch}
                onChange={(e) => setStreamSearch(e.target.value)}
                placeholder="Filter traps, OID, IP..."
                className="w-full rounded-lg border border-noc-borderStrong bg-noc-inset pl-8 pr-7 py-1 text-xs text-slate-100 placeholder:text-slate-500"
              />
              {streamSearch && (
                <button
                  type="button"
                  onClick={() => setStreamSearch("")}
                  className="absolute right-2 top-1/2 -translate-y-1/2 text-slate-500 hover:text-slate-200"
                >
                  <X className="w-3 h-3" />
                </button>
              )}
            </div>

            <div className="inline-flex items-center rounded-lg border border-noc-border bg-noc-inset p-0.5 text-[11px]">
              {(
                [
                  { id: "all", label: "All", count: activeLogsSource.length },
                  { id: "outbound", label: "Out", count: outboundCount },
                  { id: "inbound", label: "In", count: inboundCount },
                ] as const
              ).map((f) => (
                <button
                  key={f.id}
                  type="button"
                  onClick={() => setLogFilter(f.id)}
                  className={`rounded-md px-2 py-0.5 font-medium transition ${
                    logFilter === f.id
                      ? "bg-sky-600 text-white"
                      : "text-slate-400 hover:text-slate-200"
                  }`}
                >
                  {f.label} <span className="font-mono text-[10px] opacity-80">{f.count}</span>
                </button>
              ))}
            </div>
          </div>

          <div className="max-h-[520px] overflow-y-auto space-y-2 pr-0.5">
            {visibleLogs.length === 0 ? (
              <div className="py-12 text-center text-xs text-slate-500">
                No traps logged yet. Send a trap on the left or inject a fault scenario.
              </div>
            ) : (
              visibleLogs.map((t) => {
                const rowKey = `${t.id}:${t.timestamp}:${t.direction}`;
                const expanded = Boolean(expandedLogs[rowKey]);
                const destHostPort = (t.destination || "").split(" ")[0] || t.destination;
                const endpointLabel =
                  t.direction === "outbound" ? destHostPort : t.source || destHostPort;
                const statusBadge = getTrapStatusBadge(t);

                return (
                  <div
                    key={rowKey}
                    className={`rounded-lg border text-xs ${statusBadge.cardClass}`}
                  >
                    <button
                      type="button"
                      onClick={() =>
                        setExpandedLogs((prev) => ({ ...prev, [rowKey]: !expanded }))
                      }
                      className="w-full text-left p-2.5 space-y-1 hover:bg-noc-elevated/40 rounded-lg transition"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-1.5 min-w-0">
                          {expanded ? (
                            <ChevronDown className="w-3.5 h-3.5 shrink-0 text-slate-500" />
                          ) : (
                            <ChevronRight className="w-3.5 h-3.5 shrink-0 text-slate-500" />
                          )}
                          {t.direction === "outbound" ? (
                            <span className="shrink-0 inline-flex items-center gap-0.5 rounded bg-amber-500/20 px-1.5 py-0.5 text-[10px] font-semibold text-amber-300">
                              <ArrowUpRight className="w-3 h-3" /> OUT
                            </span>
                          ) : (
                            <span className="shrink-0 inline-flex items-center gap-0.5 rounded bg-emerald-500/20 px-1.5 py-0.5 text-[10px] font-semibold text-emerald-300">
                              <ArrowDownLeft className="w-3 h-3" /> IN
                            </span>
                          )}
                          <span className="font-semibold text-slate-100 truncate">
                            {t.trap_name}
                          </span>
                        </div>
                        <span className="shrink-0 font-mono text-[10px] text-slate-400 tabular-nums">
                          {new Date(t.timestamp).toLocaleTimeString([], { hour12: false })}
                        </span>
                      </div>

                      <div className="flex flex-wrap items-center justify-between gap-1.5 pl-5 text-[11px]">
                        <div className="flex items-center gap-1.5 min-w-0">
                          <span className="font-mono text-slate-400 truncate">.{t.trap_oid}</span>
                          {endpointLabel && (
                            <span className="shrink-0 rounded bg-noc-code px-1.5 py-px font-mono text-[10px] text-sky-300">
                              {t.direction === "outbound" ? "→ " : "← "}
                              {endpointLabel}
                            </span>
                          )}
                        </div>
                        <span className={`text-[10px] font-semibold ${statusBadge.textClass}`}>
                          {statusBadge.label}
                        </span>
                      </div>
                    </button>

                    {expanded && (
                      <div className="border-t border-noc-border/70 px-3 py-2.5 space-y-2 text-[11px]">
                        <div className="flex flex-wrap items-center justify-between gap-2 text-slate-400 font-mono">
                          <span>
                            {t.source} → {t.destination}
                          </span>
                          <span className="uppercase">
                            {t.version} {t.pdu_type}
                          </span>
                        </div>
                        {t.error && <div className="text-rose-400">{t.error}</div>}
                        {t.varbinds.length > 0 && (
                          <div className="rounded bg-noc-code border border-noc-border/60 p-2 font-mono text-[11px] space-y-1">
                            {t.varbinds.map((vb, idx) => (
                              <div key={idx} className="flex flex-wrap gap-x-2">
                                <span className="text-slate-200">.{vb.oid}</span>
                                <span className="text-slate-500">[{vb.type}]</span>
                                <span className="text-emerald-300 break-all">{vb.value}</span>
                              </div>
                            ))}
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                );
              })
            )}
          </div>
        </div>
      </div>

      {/* Add / Edit NMS Target Modal */}
      {showDestModal && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 backdrop-blur-[2px] p-4"
          onClick={() => {
            setShowDestModal(false);
            setEditingDestId(null);
          }}
        >
          <form
            role="dialog"
            aria-modal="true"
            aria-labelledby="dest-modal-title"
            onClick={(e) => e.stopPropagation()}
            onSubmit={handleSaveDest}
            className="animate-fade-scale-in w-full max-w-2xl rounded-xl border border-noc-borderStrong bg-noc-surface p-5 shadow-2xl space-y-4 text-xs"
          >
            <div className="flex items-center justify-between">
              <h3 id="dest-modal-title" className="text-base font-semibold text-white">
                {editingDestId ? `Edit Trap Target (${editingDestId})` : "Add NMS Trap Target"}
              </h3>
              <button
                type="button"
                onClick={() => {
                  setShowDestModal(false);
                  setEditingDestId(null);
                }}
                aria-label="Close modal"
                className="rounded-lg p-1 text-slate-400 hover:bg-noc-elevated hover:text-white"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-6 gap-3">
              <div className="lg:col-span-2">
                <label className="text-slate-400 font-medium">Target Name</label>
                <input
                  required
                  autoFocus
                  value={destDraft.name}
                  onChange={(e) => setDestDraft({ ...destDraft, name: e.target.value })}
                  placeholder="e.g. Zabbix / SolarWinds"
                  className="mt-1 w-full rounded-lg border border-noc-borderStrong bg-noc-inset px-2.5 py-1.5 text-slate-100"
                />
              </div>
              <div>
                <label className="text-slate-400 font-medium">Host / IP</label>
                <input
                  required
                  value={destDraft.host}
                  onChange={(e) => setDestDraft({ ...destDraft, host: e.target.value })}
                  className="mt-1 w-full rounded-lg border border-noc-borderStrong bg-noc-inset px-2.5 py-1.5 font-mono text-slate-100"
                />
              </div>
              <div>
                <label className="text-slate-400 font-medium">UDP Port</label>
                <input
                  type="number"
                  min={1}
                  max={65535}
                  required
                  value={destDraft.port}
                  onChange={(e) => setDestDraft({ ...destDraft, port: Number(e.target.value) })}
                  className="mt-1 w-full rounded-lg border border-noc-borderStrong bg-noc-inset px-2.5 py-1.5 font-mono text-slate-100"
                />
              </div>
              <div>
                <label className="text-slate-400 font-medium">Version</label>
                <select
                  value={destDraft.version}
                  onChange={(e) =>
                    setDestDraft({ ...destDraft, version: e.target.value as "v2c" | "v3" })
                  }
                  className="mt-1 w-full rounded-lg border border-noc-borderStrong bg-noc-inset px-2.5 py-1.5 text-slate-100"
                >
                  <option value="v2c">SNMPv2c</option>
                  <option value="v3">SNMPv3</option>
                </select>
              </div>
              <div>
                <label className="text-slate-400 font-medium">PDU Type</label>
                <select
                  value={destDraft.pdu_type}
                  onChange={(e) =>
                    setDestDraft({ ...destDraft, pdu_type: e.target.value as "trap" | "inform" })
                  }
                  className="mt-1 w-full rounded-lg border border-noc-borderStrong bg-noc-inset px-2.5 py-1.5 text-slate-100"
                >
                  <option value="trap">TRAP</option>
                  <option value="inform">INFORM (ACK)</option>
                </select>
              </div>
            </div>

            {destDraft.version === "v2c" ? (
              <div className="max-w-xs">
                <label className="text-slate-400 font-medium">SNMPv2c Community</label>
                <input
                  value={destDraft.community}
                  onChange={(e) => setDestDraft({ ...destDraft, community: e.target.value })}
                  className="mt-1 w-full rounded-lg border border-noc-borderStrong bg-noc-inset px-2.5 py-1.5 font-mono text-slate-100"
                />
              </div>
            ) : (
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-2.5 pt-2 border-t border-noc-border">
                <div>
                  <label className="text-slate-400">v3 Username</label>
                  <input
                    required
                    value={destDraft.v3_username}
                    onChange={(e) => setDestDraft({ ...destDraft, v3_username: e.target.value })}
                    className="mt-1 w-full rounded-lg border border-noc-borderStrong bg-noc-inset px-2.5 py-1.5 font-mono text-slate-100"
                  />
                </div>
                <div>
                  <label className="text-slate-400">Auth Protocol</label>
                  <select
                    value={destDraft.v3_auth_protocol}
                    onChange={(e) => {
                      const auth = e.target.value as SnmpV3User["auth_protocol"];
                      setDestDraft({
                        ...destDraft,
                        v3_auth_protocol: auth,
                        v3_priv_protocol: auth === "NONE" ? "NONE" : destDraft.v3_priv_protocol,
                      });
                    }}
                    className="mt-1 w-full rounded-lg border border-noc-borderStrong bg-noc-inset px-2.5 py-1.5 text-slate-100"
                  >
                    {AUTH_PROTOCOLS.map((p) => (
                      <option key={p} value={p}>
                        {p}
                      </option>
                    ))}
                  </select>
                </div>
                <div className={destDraft.v3_auth_protocol === "NONE" ? "opacity-45" : ""}>
                  <label className="text-slate-400">Auth Key</label>
                  <div className="mt-1 flex items-center gap-1">
                    <input
                      type={
                        revealAuthKey && destDraft.v3_auth_key !== "********" ? "text" : "password"
                      }
                      disabled={destDraft.v3_auth_protocol === "NONE"}
                      required={destDraft.v3_auth_protocol !== "NONE"}
                      value={destDraft.v3_auth_key}
                      onChange={(e) => {
                        const val = e.target.value;
                        if (val === "********") setRevealAuthKey(false);
                        setDestDraft({ ...destDraft, v3_auth_key: val });
                      }}
                      className="min-w-0 flex-1 rounded-lg border border-noc-borderStrong bg-noc-inset px-2 py-1.5 font-mono text-slate-100"
                    />
                    <button
                      type="button"
                      disabled={
                        destDraft.v3_auth_protocol === "NONE" ||
                        destDraft.v3_auth_key === "********"
                      }
                      onClick={() => setRevealAuthKey((v) => !v)}
                      className="rounded-lg border border-noc-borderStrong bg-noc-inset p-1.5 text-slate-400 hover:text-white disabled:opacity-35"
                    >
                      {revealAuthKey && destDraft.v3_auth_key !== "********" ? (
                        <EyeOff className="w-3.5 h-3.5" />
                      ) : (
                        <Eye className="w-3.5 h-3.5" />
                      )}
                    </button>
                  </div>
                </div>
                <div className={destDraft.v3_auth_protocol === "NONE" ? "opacity-45" : ""}>
                  <label className="text-slate-400">Priv Protocol</label>
                  <select
                    disabled={destDraft.v3_auth_protocol === "NONE"}
                    value={destDraft.v3_priv_protocol}
                    onChange={(e) =>
                      setDestDraft({
                        ...destDraft,
                        v3_priv_protocol: e.target.value as SnmpV3User["priv_protocol"],
                      })
                    }
                    className="mt-1 w-full rounded-lg border border-noc-borderStrong bg-noc-inset px-2.5 py-1.5 text-slate-100"
                  >
                    {PRIV_PROTOCOLS.map((p) => (
                      <option key={p} value={p}>
                        {p}
                      </option>
                    ))}
                  </select>
                </div>
                <div
                  className={
                    destDraft.v3_auth_protocol === "NONE" || destDraft.v3_priv_protocol === "NONE"
                      ? "opacity-45"
                      : ""
                  }
                >
                  <label className="text-slate-400">Priv Key</label>
                  <div className="mt-1 flex items-center gap-1">
                    <input
                      type={
                        revealPrivKey && destDraft.v3_priv_key !== "********" ? "text" : "password"
                      }
                      disabled={
                        destDraft.v3_auth_protocol === "NONE" ||
                        destDraft.v3_priv_protocol === "NONE"
                      }
                      required={
                        destDraft.v3_auth_protocol !== "NONE" &&
                        destDraft.v3_priv_protocol !== "NONE"
                      }
                      value={destDraft.v3_priv_key}
                      onChange={(e) => {
                        const val = e.target.value;
                        if (val === "********") setRevealPrivKey(false);
                        setDestDraft({ ...destDraft, v3_priv_key: val });
                      }}
                      className="min-w-0 flex-1 rounded-lg border border-noc-borderStrong bg-noc-inset px-2 py-1.5 font-mono text-slate-100"
                    />
                    <button
                      type="button"
                      disabled={
                        destDraft.v3_auth_protocol === "NONE" ||
                        destDraft.v3_priv_protocol === "NONE" ||
                        destDraft.v3_priv_key === "********"
                      }
                      onClick={() => setRevealPrivKey((v) => !v)}
                      className="rounded-lg border border-noc-borderStrong bg-noc-inset p-1.5 text-slate-400 hover:text-white disabled:opacity-35"
                    >
                      {revealPrivKey && destDraft.v3_priv_key !== "********" ? (
                        <EyeOff className="w-3.5 h-3.5" />
                      ) : (
                        <Eye className="w-3.5 h-3.5" />
                      )}
                    </button>
                  </div>
                </div>
              </div>
            )}

            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => {
                  setShowDestModal(false);
                  setEditingDestId(null);
                }}
                className="rounded-lg border border-noc-borderStrong bg-noc-inset px-3.5 py-2 font-medium text-slate-300 hover:text-white"
              >
                Cancel
              </button>
              <button
                type="submit"
                className="rounded-lg bg-sky-600 px-4 py-2 font-semibold text-white hover:bg-sky-500 transition"
              >
                {editingDestId ? "Update Target" : "Save Target"}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
};
