import React, { useMemo, useState } from "react";
import { Check, Copy, Pin, PinOff, Radio, RotateCcw, Sliders } from "lucide-react";
import type { ControlDefinition, DeviceDetail, OidEntry } from "../api/client";
import { copyToClipboard } from "../utils/snmpCli";

interface Props {
  device: DeviceDetail;
  oids?: OidEntry[];
  onUpdateControl: (controlId: string, value: unknown, emitTrap: boolean) => Promise<void>;
  onUnpinOid?: (oid: string) => Promise<void>;
}

export const QuickControls: React.FC<Props> = ({
  device,
  oids = [],
  onUpdateControl,
  onUnpinOid,
}) => {
  const [emitTrapOnToggle, setEmitTrapOnToggle] = useState(true);
  const [drafts, setDrafts] = useState<Record<string, unknown>>({});
  const [busyId, setBusyId] = useState<string | null>(null);
  const [copiedOid, setCopiedOid] = useState<string | null>(null);

  const oidMap = useMemo(() => {
    const map = new Map<string, OidEntry>();
    for (const entry of oids) {
      map.set(entry.oid, entry);
    }
    return map;
  }, [oids]);

  const grouped = useMemo(
    () =>
      device.controls.reduce<Record<string, ControlDefinition[]>>((acc, c) => {
        (acc[c.group] ||= []).push(c);
        return acc;
      }, {}),
    [device.controls]
  );

  const pinnedControlCount = useMemo(
    () => device.controls.filter((c) => oidMap.get(c.oid)?.pinned).length,
    [device.controls, oidMap]
  );

  const getVal = (c: ControlDefinition) => {
    if (drafts[c.id] !== undefined) return drafts[c.id];
    return device.control_values[c.id] ?? "";
  };

  const isDirty = (c: ControlDefinition) =>
    drafts[c.id] !== undefined && String(drafts[c.id]) !== String(device.control_values[c.id] ?? "");

  const clearDraft = (id: string) => {
    setDrafts((prev) => {
      if (!(id in prev)) return prev;
      const next = { ...prev };
      delete next[id];
      return next;
    });
  };

  const commit = async (c: ControlDefinition, val: unknown) => {
    setBusyId(c.id);
    setDrafts((prev) => ({ ...prev, [c.id]: val }));
    try {
      await onUpdateControl(c.id, val, emitTrapOnToggle);
    } finally {
      clearDraft(c.id);
      setBusyId(null);
    }
  };

  const handleUnpin = async (c: ControlDefinition) => {
    if (!onUnpinOid) return;
    setBusyId(c.id);
    try {
      await onUnpinOid(c.oid);
      clearDraft(c.id);
    } finally {
      setBusyId(null);
    }
  };

  const handleCopyOid = async (oid: string) => {
    const ok = await copyToClipboard(oid);
    if (ok) {
      setCopiedOid(oid);
      setTimeout(() => setCopiedOid((cur) => (cur === oid ? null : cur)), 1400);
    }
  };

  if (device.controls.length === 0) {
    return (
      <div className="rounded-xl bg-noc-surface p-8 text-center text-sm text-slate-400">
        No quick controls defined in this YAML profile. Use the OID Browser tab to edit any OID directly.
      </div>
    );
  }

  const groups = Object.entries(grouped);

  return (
    <div className="space-y-4">
      {/* Control Strip */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl bg-noc-surface px-4 py-3">
        <div className="flex flex-wrap items-center gap-2.5 text-xs text-slate-300">
          <Sliders className="w-4 h-4 text-slate-400 shrink-0" />
          <span>
            Changes apply immediately to live SNMP polling responses and pin dynamic gauges.
          </span>
          {pinnedControlCount > 0 && (
            <span className="inline-flex items-center gap-1 rounded-full bg-amber-500/15 px-2 py-0.5 text-[11px] font-medium text-amber-300">
              <Pin className="w-3 h-3" /> {pinnedControlCount} pinned
            </span>
          )}
        </div>

        <label className="flex items-center gap-2 text-xs text-slate-300 cursor-pointer select-none">
          <input
            type="checkbox"
            checked={emitTrapOnToggle}
            onChange={(e) => setEmitTrapOnToggle(e.target.checked)}
            className="rounded border-noc-borderStrong bg-noc-inset text-sky-500 focus:ring-sky-500"
          />
          <Radio className="w-3.5 h-3.5 text-amber-400" />
          Auto-send SNMP Trap on status toggles
        </label>
      </div>

      {/* Grouped Controls */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 items-start">
        {groups.map(([group, controls], groupIdx) => {
          const isFullWidth = groups.length % 2 === 1 && groupIdx === groups.length - 1;
          return (
          <div
            key={group}
            className={`rounded-xl bg-noc-surface p-4 space-y-2.5 ${
              isFullWidth ? "lg:col-span-2" : ""
            }`}
          >
            <div className="flex items-center justify-between">
              <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-300">
                {group}
              </h3>
              <span className="text-[10px] font-mono text-slate-500">
                {controls.length} control{controls.length === 1 ? "" : "s"}
              </span>
            </div>

            {controls.map((c) => {
              const current = getVal(c);
              const oidMeta = oidMap.get(c.oid);
              const isPinned = Boolean(oidMeta?.pinned);
              const hasBaselineDiff =
                oidMeta !== undefined && String(current) !== String(oidMeta.baseline_value);
              const hasCoupledTrap = Boolean(c.on_trap_id || c.off_trap_id);
              const isBusy = busyId === c.id;
              const dirty = isDirty(c);
              const isOn = String(current) === String(c.on_value);
              const isHorizontalRow = isFullWidth && c.kind !== "slider";

              const toggleSection = (
                <>
                  <span
                    className={`inline-flex items-center gap-1.5 text-xs font-semibold ${
                      isHorizontalRow ? "min-w-[116px]" : ""
                    } ${isOn ? "text-emerald-400" : "text-rose-400"}`}
                  >
                    <span
                      className={`h-2 w-2 rounded-full ${
                        isOn ? "bg-emerald-400" : "bg-rose-400"
                      }`}
                    />
                    {isOn ? "UP / ONLINE" : "DOWN / OFFLINE"}
                  </span>
                  <div className="flex gap-1.5">
                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={() => commit(c, c.on_value)}
                      className={`px-3 py-1 rounded-md text-xs font-medium border transition disabled:opacity-50 ${
                        isOn
                          ? "bg-emerald-500/20 border-emerald-500/50 text-emerald-300"
                          : "bg-noc-surface border-noc-borderStrong text-slate-400 hover:text-slate-200"
                      }`}
                    >
                      UP ({String(c.on_value)})
                    </button>
                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={() => commit(c, c.off_value)}
                      className={`px-3 py-1 rounded-md text-xs font-medium border transition disabled:opacity-50 ${
                        String(current) === String(c.off_value)
                          ? "bg-rose-500/20 border-rose-500/50 text-rose-300"
                          : "bg-noc-surface border-noc-borderStrong text-slate-400 hover:text-slate-200"
                      }`}
                    >
                      DOWN ({String(c.off_value)})
                    </button>
                  </div>
                </>
              );

              const selectSection = (
                <select
                  aria-label={c.label}
                  value={String(current)}
                  disabled={isBusy}
                  onChange={(e) => {
                    const opt = c.options.find((o) => String(o.value) === e.target.value);
                    commit(c, opt ? opt.value : e.target.value);
                  }}
                  className={`${
                    isHorizontalRow ? "min-w-[200px]" : "w-full"
                  } rounded-lg border border-noc-borderStrong bg-noc-inset px-3 py-1.5 text-xs text-slate-100 focus:border-sky-500 disabled:opacity-50`}
                >
                  {c.options.map((opt) => (
                    <option key={String(opt.value)} value={String(opt.value)}>
                      {opt.label}
                    </option>
                  ))}
                </select>
              );

              const inputSection = (
                <div className="flex items-center gap-2">
                  <input
                    type={c.kind === "number" ? "number" : "text"}
                    aria-label={c.label}
                    value={String(current)}
                    disabled={isBusy}
                    onChange={(e) =>
                      setDrafts((prev) => ({
                        ...prev,
                        [c.id]: c.kind === "number" ? Number(e.target.value) : e.target.value,
                      }))
                    }
                    onKeyDown={(e) => {
                      if (e.key === "Enter") {
                        e.preventDefault();
                        commit(c, current);
                      } else if (e.key === "Escape") {
                        clearDraft(c.id);
                      }
                    }}
                    className={`${
                      isHorizontalRow
                        ? c.kind === "number"
                          ? "w-28"
                          : "w-48"
                        : "flex-1"
                    } rounded-lg border border-noc-borderStrong bg-noc-inset px-3 py-1.5 text-xs font-mono text-slate-100 focus:border-sky-500`}
                  />
                  {dirty && (
                    <button
                      type="button"
                      onClick={() => clearDraft(c.id)}
                      title="Discard draft"
                      className="rounded-lg border border-noc-borderStrong bg-noc-surface p-1.5 text-slate-400 hover:text-white transition"
                    >
                      <RotateCcw className="w-3.5 h-3.5" />
                    </button>
                  )}
                  <button
                    type="button"
                    disabled={isBusy}
                    onClick={() => commit(c, current)}
                    className={`rounded-lg px-3 py-1.5 text-xs font-semibold transition disabled:opacity-50 ${
                      dirty
                        ? "bg-sky-600 text-white hover:bg-sky-500"
                        : "bg-noc-surface border border-noc-borderStrong text-slate-300 hover:text-white"
                    }`}
                  >
                    Apply
                  </button>
                </div>
              );

              const unpinButton = isPinned && onUnpinOid && (
                <button
                  type="button"
                  disabled={isBusy}
                  onClick={() => handleUnpin(c)}
                  title="Unpin OID & resume live telemetry"
                  className={`inline-flex items-center gap-1 rounded-md border border-amber-500/35 bg-amber-500/10 px-2 ${
                    isHorizontalRow ? "py-1" : "py-0.5"
                  } text-[10px] font-medium text-amber-300 hover:bg-amber-500/20 transition disabled:opacity-50`}
                >
                  <PinOff className="w-3 h-3" /> Unpin
                </button>
              );

              const rowSurface = isPinned
                ? "bg-amber-950/20 ring-1 ring-amber-500/30"
                : "bg-noc-elevated";

              if (isHorizontalRow) {
                return (
                  <div
                    key={c.id}
                    className={`flex flex-col md:flex-row md:items-center md:justify-between gap-2.5 rounded-lg px-3.5 py-2.5 transition ${rowSurface}`}
                  >
                    <div className="min-w-0 flex flex-wrap items-center gap-x-3 gap-y-1">
                      <div className="flex items-center gap-1.5 min-w-0">
                        <span className="text-sm font-medium text-slate-100">{c.label}</span>
                        {isPinned && (
                          <span className="inline-flex items-center gap-0.5 rounded bg-amber-500/20 px-1.5 py-0.5 text-[10px] font-medium text-amber-300">
                            <Pin className="w-2.5 h-2.5" /> Pinned
                          </span>
                        )}
                        {hasCoupledTrap && (
                          <span
                            title="Toggling this control can emit a coupled SNMP trap"
                            className="inline-flex items-center gap-0.5 rounded bg-noc-surface border border-noc-borderStrong px-1.5 py-0.5 text-[10px] text-slate-300"
                          >
                            <Radio className="w-2.5 h-2.5 text-amber-400" /> Trap
                          </span>
                        )}
                      </div>

                      <button
                        type="button"
                        onClick={() => handleCopyOid(c.oid)}
                        title="Copy OID"
                        className="inline-flex items-center gap-1 text-[11px] font-mono text-slate-400 hover:text-sky-300 transition"
                      >
                        <span>.{c.oid}</span>
                        {copiedOid === c.oid ? (
                          <Check className="w-3 h-3 text-emerald-400" />
                        ) : (
                          <Copy className="w-2.5 h-2.5 opacity-70" />
                        )}
                      </button>

                      {isPinned && hasBaselineDiff && oidMeta && (
                        <span className="text-[10px] font-mono text-slate-500">
                          baseline: <span className="text-slate-400">{String(oidMeta.baseline_value)}</span>
                        </span>
                      )}
                      {c.description && (
                        <span className="text-[11px] text-slate-400 truncate max-w-md">
                          {c.description}
                        </span>
                      )}
                    </div>

                    <div className="flex flex-wrap items-center gap-2.5 shrink-0">
                      {unpinButton}
                      {c.kind === "toggle" && toggleSection}
                      {c.kind === "select" && selectSection}
                      {(c.kind === "number" || c.kind === "text") && inputSection}
                    </div>
                  </div>
                );
              }

              return (
                <div key={c.id} className={`rounded-lg p-3 space-y-2 transition ${rowSurface}`}>
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="text-sm font-medium text-slate-100">{c.label}</span>
                        {isPinned && (
                          <span className="inline-flex items-center gap-0.5 rounded bg-amber-500/20 px-1.5 py-0.5 text-[10px] font-medium text-amber-300">
                            <Pin className="w-2.5 h-2.5" /> Pinned
                          </span>
                        )}
                        {hasCoupledTrap && (
                          <span
                            title="Toggling this control can emit a coupled SNMP trap"
                            className="inline-flex items-center gap-0.5 rounded bg-noc-surface border border-noc-borderStrong px-1.5 py-0.5 text-[10px] text-slate-300"
                          >
                            <Radio className="w-2.5 h-2.5 text-amber-400" /> Trap
                          </span>
                        )}
                      </div>

                      <div className="mt-0.5 flex flex-wrap items-center gap-2">
                        <button
                          type="button"
                          onClick={() => handleCopyOid(c.oid)}
                          title="Copy OID"
                          className="inline-flex items-center gap-1 text-[11px] font-mono text-slate-400 hover:text-sky-300 transition"
                        >
                          <span>.{c.oid}</span>
                          {copiedOid === c.oid ? (
                            <Check className="w-3 h-3 text-emerald-400" />
                          ) : (
                            <Copy className="w-2.5 h-2.5 opacity-70" />
                          )}
                        </button>
                        {isPinned && hasBaselineDiff && oidMeta && (
                          <span className="text-[10px] font-mono text-slate-500">
                            baseline: <span className="text-slate-400">{String(oidMeta.baseline_value)}</span>
                          </span>
                        )}
                      </div>

                      {c.description && (
                        <p className="mt-1 text-[11px] leading-relaxed text-slate-400">
                          {c.description}
                        </p>
                      )}
                    </div>

                    <div className="flex items-center gap-1.5 shrink-0">
                      {c.kind === "slider" && (
                        <span className="rounded-md bg-noc-code border border-noc-border px-2 py-0.5 font-mono text-xs font-semibold tabular-nums text-slate-100">
                          {String(current)}
                          {c.unit ? ` ${c.unit}` : ""}
                        </span>
                      )}
                      {unpinButton}
                    </div>
                  </div>

                  {c.kind === "slider" && (
                    <div className="pt-1 space-y-1">
                      <input
                        type="range"
                        aria-label={c.label}
                        min={c.min_val ?? 0}
                        max={c.max_val ?? 100}
                        step={c.step ?? 1}
                        value={Number(current) || 0}
                        disabled={isBusy}
                        onChange={(e) =>
                          setDrafts((prev) => ({ ...prev, [c.id]: Number(e.target.value) }))
                        }
                        onMouseUp={(e) => commit(c, Number((e.target as HTMLInputElement).value))}
                        onTouchEnd={(e) => commit(c, Number((e.target as HTMLInputElement).value))}
                        onKeyUp={(e) => {
                          if (
                            [
                              "ArrowLeft",
                              "ArrowRight",
                              "ArrowUp",
                              "ArrowDown",
                              "Home",
                              "End",
                              "PageUp",
                              "PageDown",
                            ].includes(e.key)
                          ) {
                            commit(c, Number((e.target as HTMLInputElement).value));
                          }
                        }}
                        className="w-full accent-sky-400 cursor-pointer disabled:opacity-50"
                      />
                      <div className="flex justify-between font-mono text-[10px] text-slate-500 tabular-nums">
                        <span>
                          {c.min_val ?? 0}
                          {c.unit ? ` ${c.unit}` : ""}
                        </span>
                        <span>
                          {c.max_val ?? 100}
                          {c.unit ? ` ${c.unit}` : ""}
                        </span>
                      </div>
                    </div>
                  )}

                  {c.kind === "toggle" && (
                    <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                      {toggleSection}
                    </div>
                  )}

                  {c.kind === "select" && selectSection}

                  {(c.kind === "number" || c.kind === "text") && inputSection}
                </div>
              );
            })}
          </div>
          );
        })}
      </div>
    </div>
  );
};
