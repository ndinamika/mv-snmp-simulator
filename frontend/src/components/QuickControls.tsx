import React, { useEffect, useMemo, useRef, useState } from "react";
import { Activity, Check, Copy, ListTree, Minus, Pin, PinOff, Plus, Radio } from "lucide-react";
import type { ControlDefinition, DeviceDetail, OidEntry } from "../api/client";
import { copyToClipboard } from "../utils/snmpCli";

interface Props {
  device: DeviceDetail;
  oids?: OidEntry[];
  onUpdateControl: (controlId: string, value: unknown, emitTrap: boolean) => Promise<void>;
  onUnpinOid?: (oid: string) => Promise<void>;
  onUnpinAll?: (oidsToUnpin: string[]) => Promise<void>;
  onOpenOids?: () => void;
}

export const QuickControls: React.FC<Props> = ({
  device,
  oids = [],
  onUpdateControl,
  onUnpinOid,
  onUnpinAll,
  onOpenOids,
}) => {
  const [emitTrapOnToggle, setEmitTrapOnToggle] = useState(true);
  const [drafts, setDrafts] = useState<Record<string, unknown>>({});
  const [textDrafts, setTextDrafts] = useState<Record<string, string>>({});
  const [busyId, setBusyId] = useState<string | null>(null);
  const [appliedId, setAppliedId] = useState<string | null>(null);
  const [copiedOid, setCopiedOid] = useState<string | null>(null);
  const appliedTimerRef = useRef<number | null>(null);
  const inFlightRef = useRef<Set<string>>(new Set());
  const suppressBlurRef = useRef<Set<string>>(new Set());

  useEffect(() => {
    return () => {
      if (appliedTimerRef.current !== null) {
        window.clearTimeout(appliedTimerRef.current);
      }
    };
  }, []);

  const flashApplied = (id: string) => {
    setAppliedId(id);
    if (appliedTimerRef.current !== null) {
      window.clearTimeout(appliedTimerRef.current);
    }
    appliedTimerRef.current = window.setTimeout(() => {
      setAppliedId((cur) => (cur === id ? null : cur));
      appliedTimerRef.current = null;
    }, 1500);
  };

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

  const pinnedControlOids = useMemo(
    () => device.controls.filter((c) => oidMap.get(c.oid)?.pinned).map((c) => c.oid),
    [device.controls, oidMap]
  );

  const getVal = (c: ControlDefinition) => {
    if (drafts[c.id] !== undefined) return drafts[c.id];
    return device.control_values[c.id] ?? "";
  };

  const getSliderBounds = (c: ControlDefinition) => ({
    min: c.min_val ?? 0,
    max: c.max_val ?? 100,
    step: c.step ?? 1,
  });

  const clampValue = (val: number, min?: number | null, max?: number | null) => {
    let next = val;
    if (min !== undefined && min !== null) next = Math.max(min, next);
    if (max !== undefined && max !== null) next = Math.min(max, next);
    return next;
  };

  const clearDraft = (id: string) => {
    setDrafts((prev) => {
      if (!(id in prev)) return prev;
      const next = { ...prev };
      delete next[id];
      return next;
    });
  };

  const clearTextDraft = (id: string) => {
    setTextDrafts((prev) => {
      if (!(id in prev)) return prev;
      const next = { ...prev };
      delete next[id];
      return next;
    });
  };

  const commit = async (c: ControlDefinition, val: unknown) => {
    if (inFlightRef.current.has(c.id)) return;
    inFlightRef.current.add(c.id);
    setBusyId(c.id);
    setDrafts((prev) => ({ ...prev, [c.id]: val }));
    try {
      await onUpdateControl(c.id, val, emitTrapOnToggle);
      flashApplied(c.id);
    } catch (err) {
      // eslint-disable-next-line no-console
      console.error(`Failed updating control ${c.id}:`, err);
    } finally {
      inFlightRef.current.delete(c.id);
      clearDraft(c.id);
      clearTextDraft(c.id);
      setBusyId((cur) => (cur === c.id ? null : cur));
    }
  };

  const commitNumericInput = async (c: ControlDefinition, raw: string, fallback: number) => {
    const trimmed = raw.trim();
    if (!trimmed) {
      clearTextDraft(c.id);
      clearDraft(c.id);
      return;
    }
    const parsed = Number(trimmed);
    if (!Number.isFinite(parsed)) {
      clearTextDraft(c.id);
      clearDraft(c.id);
      return;
    }
    const clamped = clampValue(parsed, c.min_val, c.max_val);
    if (clamped === Number(device.control_values[c.id] ?? fallback) && drafts[c.id] === undefined) {
      clearTextDraft(c.id);
      return;
    }
    await commit(c, clamped);
  };

  const handleUnpin = async (c: ControlDefinition) => {
    if (!onUnpinOid) return;
    setBusyId(c.id);
    try {
      await onUnpinOid(c.oid);
      clearDraft(c.id);
      clearTextDraft(c.id);
      flashApplied(c.id);
    } catch (err) {
      // eslint-disable-next-line no-console
      console.error(`Failed unpinning OID ${c.oid}:`, err);
    } finally {
      setBusyId(null);
    }
  };

  const handleCopyOid = async (oid: string) => {
    if (await copyToClipboard(oid)) {
      setCopiedOid(oid);
      setTimeout(() => setCopiedOid((cur) => (cur === oid ? null : cur)), 1400);
    }
  };

  if (device.controls.length === 0) {
    return (
      <div className="noc-card p-8 text-center space-y-3">
        <p className="text-sm text-slate-300">
          No quick controls are defined in this YAML profile.
        </p>
        <p className="text-xs text-slate-500">
          Use the OIDs &amp; Poll tab to inspect or override any OID directly.
        </p>
        {onOpenOids && (
          <button
            type="button"
            onClick={onOpenOids}
            className="inline-flex items-center gap-1.5 rounded-lg bg-sky-600 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-sky-500 transition"
          >
            <ListTree className="w-3.5 h-3.5" /> Browse OIDs
          </button>
        )}
      </div>
    );
  }

  const groups = Object.entries(grouped);

  return (
    <div className="space-y-4">
      {/* Compact Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-3 text-xs">
        <div className="flex flex-wrap items-center gap-2 text-slate-400">
          <span>Changes apply live to SNMP responses and pin dynamic gauges.</span>
          {pinnedControlOids.length > 0 && (
            <span className="inline-flex items-center gap-1 rounded-full bg-amber-500/15 border border-amber-500/35 px-2 py-0.5 text-[11px] font-medium text-amber-300">
              <Pin className="w-3 h-3" /> {pinnedControlOids.length} pinned
            </span>
          )}
          {pinnedControlOids.length > 0 && onUnpinAll && (
            <button
              type="button"
              disabled={busyId !== null}
              onClick={async () => {
                setBusyId("__unpin_all");
                try {
                  await onUnpinAll(pinnedControlOids);
                } finally {
                  setBusyId(null);
                }
              }}
              className="inline-flex items-center gap-1 rounded-md border border-amber-500/35 bg-amber-500/10 px-2 py-0.5 text-[11px] font-medium text-amber-300 hover:bg-amber-500/20 transition disabled:opacity-50"
            >
              <PinOff className="w-3 h-3" /> Unpin All
            </button>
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
          Send trap on status toggles
        </label>
      </div>

      {/* Grouped Controls */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 items-start">
        {groups.map(([group, controls], groupIdx) => {
          const isFullWidth = groups.length % 2 === 1 && groupIdx === groups.length - 1;
          return (
            <div
              key={group}
              className={`noc-card p-4 space-y-2.5 ${isFullWidth ? "lg:col-span-2" : ""}`}
            >
              <div className="flex items-center justify-between pb-1">
                <h2 className="text-xs font-semibold uppercase tracking-wider text-slate-400">
                  {group}
                </h2>
                <span className="text-[11px] font-mono text-slate-500">{controls.length}</span>
              </div>

              {controls.map((c) => {
                const current = getVal(c);
                const oidMeta = oidMap.get(c.oid);
                const isPinned = Boolean(oidMeta?.pinned);
                const hasCoupledTrap = Boolean(c.on_trap_id || c.off_trap_id);
                const isBusy = busyId === c.id;
                const justApplied = appliedId === c.id;
                const isHorizontalRow = isFullWidth && c.kind !== "slider";

                const isDynamicJitter =
                  c.kind === "slider" && !isPinned && oidMeta?.generator?.kind === "random_walk";
                const liveOidVal = oidMeta ? Number(oidMeta.value) : Number(current);
                const targetBaselineVal = Number(current);
                const hasJitterDrift =
                  isDynamicJitter &&
                  Number.isFinite(liveOidVal) &&
                  Number.isFinite(targetBaselineVal) &&
                  liveOidVal !== targetBaselineVal;
                const displayLabel =
                  isDynamicJitter && c.id === "total_clients"
                    ? "Target Client Baseline"
                    : c.label;

                const numericVal = Number(current) || 0;
                const { min, max, step } = getSliderBounds(c);
                const sliderPct =
                  max > min
                    ? Math.max(0, Math.min(100, ((numericVal - min) / (max - min)) * 100))
                    : 0;

                const isUp = String(current) === String(c.on_value);
                const isDown = String(current) === String(c.off_value);

                const toggleSection = (
                  <div className="flex items-center gap-2.5">
                    <span
                      className={`inline-flex items-center gap-1.5 text-xs font-medium ${
                        isUp ? "text-emerald-400" : "text-rose-400"
                      }`}
                    >
                      <span
                        className={`h-2 w-2 rounded-full ${
                          isUp ? "bg-emerald-400" : "bg-rose-400"
                        }`}
                      />
                      {isUp ? "UP" : "DOWN"}
                    </span>
                    <div
                      role="group"
                      aria-label={`${c.label} state`}
                      className="inline-flex items-center rounded-lg border border-noc-borderStrong bg-noc-surface p-0.5 gap-0.5"
                    >
                      <button
                        type="button"
                        aria-pressed={isUp}
                        disabled={isBusy}
                        onClick={() => commit(c, c.on_value)}
                        className={`px-2.5 py-1 rounded-md text-xs font-semibold transition disabled:opacity-50 ${
                          isUp
                            ? "bg-emerald-600/30 text-emerald-200 border border-emerald-500/60"
                            : "border border-transparent text-slate-400 hover:text-slate-200"
                        }`}
                      >
                        UP
                      </button>
                      <button
                        type="button"
                        aria-pressed={isDown}
                        disabled={isBusy}
                        onClick={() => commit(c, c.off_value)}
                        className={`px-2.5 py-1 rounded-md text-xs font-semibold transition disabled:opacity-50 ${
                          isDown
                            ? "bg-rose-600/30 text-rose-200 border border-rose-500/60"
                            : "border border-transparent text-slate-400 hover:text-slate-200"
                        }`}
                      >
                        DOWN
                      </button>
                    </div>
                  </div>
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

                const numberSection = (
                  <div className="flex items-center justify-between gap-2">
                    <div className="inline-flex items-center rounded-lg border border-noc-borderStrong bg-noc-surface p-0.5">
                      <button
                        type="button"
                        aria-label={`Decrease ${c.label}`}
                        disabled={
                          isBusy ||
                          (c.min_val !== undefined &&
                            c.min_val !== null &&
                            numericVal <= c.min_val)
                        }
                        onClick={() =>
                          commit(c, clampValue(numericVal - (c.step ?? 1), c.min_val, c.max_val))
                        }
                        className="rounded-md p-1.5 text-slate-300 hover:bg-noc-elevated hover:text-white transition disabled:opacity-35"
                      >
                        <Minus className="w-3.5 h-3.5" />
                      </button>
                      <input
                        type="number"
                        aria-label={c.label}
                        min={c.min_val ?? undefined}
                        max={c.max_val ?? undefined}
                        step={c.step ?? 1}
                        value={textDrafts[c.id] ?? String(numericVal)}
                        disabled={isBusy}
                        onChange={(e) =>
                          setTextDrafts((prev) => ({ ...prev, [c.id]: e.target.value }))
                        }
                        onFocus={() => suppressBlurRef.current.delete(c.id)}
                        onBlur={(e) => {
                          if (
                            suppressBlurRef.current.delete(c.id) ||
                            inFlightRef.current.has(c.id)
                          ) {
                            return;
                          }
                          commitNumericInput(c, e.target.value, numericVal);
                        }}
                        onKeyDown={(e) => {
                          if (e.key === "Enter") {
                            e.preventDefault();
                            suppressBlurRef.current.add(c.id);
                            commitNumericInput(c, e.currentTarget.value, numericVal);
                            e.currentTarget.blur();
                          } else if (e.key === "Escape") {
                            e.preventDefault();
                            clearTextDraft(c.id);
                            clearDraft(c.id);
                          }
                        }}
                        className="w-20 bg-noc-code border-x border-noc-border/80 px-2 py-1 text-center text-xs font-mono font-semibold tabular-nums text-slate-100 focus:outline-none [appearance:textfield] [&::-webkit-outer-spin-button]:appearance-none [&::-webkit-inner-spin-button]:appearance-none"
                      />
                      <button
                        type="button"
                        aria-label={`Increase ${c.label}`}
                        disabled={
                          isBusy ||
                          (c.max_val !== undefined &&
                            c.max_val !== null &&
                            numericVal >= c.max_val)
                        }
                        onClick={() =>
                          commit(c, clampValue(numericVal + (c.step ?? 1), c.min_val, c.max_val))
                        }
                        className="rounded-md p-1.5 text-slate-300 hover:bg-noc-elevated hover:text-white transition disabled:opacity-35"
                      >
                        <Plus className="w-3.5 h-3.5" />
                      </button>
                    </div>
                    {c.unit && <span className="text-[11px] font-mono text-slate-500">{c.unit}</span>}
                  </div>
                );

                const textSection = (
                  <input
                    type="text"
                    aria-label={c.label}
                    value={textDrafts[c.id] ?? String(current)}
                    disabled={isBusy}
                    onChange={(e) =>
                      setTextDrafts((prev) => ({ ...prev, [c.id]: e.target.value }))
                    }
                    onFocus={() => suppressBlurRef.current.delete(c.id)}
                    onBlur={(e) => {
                      if (
                        suppressBlurRef.current.delete(c.id) ||
                        inFlightRef.current.has(c.id)
                      ) {
                        return;
                      }
                      const nextText = e.target.value;
                      if (nextText !== String(device.control_values[c.id] ?? "")) {
                        commit(c, nextText);
                      } else {
                        clearTextDraft(c.id);
                      }
                    }}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") {
                        e.preventDefault();
                        suppressBlurRef.current.add(c.id);
                        commit(c, e.currentTarget.value);
                        e.currentTarget.blur();
                      } else if (e.key === "Escape") {
                        clearTextDraft(c.id);
                        clearDraft(c.id);
                      }
                    }}
                    className={`${
                      isHorizontalRow ? "w-48" : "w-full"
                    } rounded-lg border border-noc-borderStrong bg-noc-inset px-3 py-1.5 text-xs font-mono text-slate-100 focus:border-sky-500`}
                  />
                );

                const unpinButton = isPinned && onUnpinOid && (
                  <button
                    type="button"
                    disabled={isBusy}
                    onClick={() => handleUnpin(c)}
                    title="Unpin OID & resume live telemetry"
                    className="inline-flex items-center gap-1 rounded-md border border-amber-500/35 bg-amber-500/10 px-2 py-0.5 text-[10px] font-medium text-amber-300 hover:bg-amber-500/20 transition disabled:opacity-50"
                  >
                    <PinOff className="w-3 h-3" /> Unpin
                  </button>
                );

                const rowSurface = justApplied
                  ? "border-emerald-500/50 bg-emerald-950/20"
                  : isPinned
                  ? "border-amber-500/30 bg-amber-950/15"
                  : "border-noc-border/70 bg-noc-inset/70";

                if (isHorizontalRow) {
                  return (
                    <div
                      key={c.id}
                      className={`flex flex-col md:flex-row md:items-center md:justify-between gap-2.5 rounded-lg border px-3.5 py-2.5 transition-colors ${rowSurface}`}
                    >
                      <div className="min-w-0 flex flex-wrap items-center gap-x-2.5 gap-y-1">
                        <span className="text-sm font-medium text-slate-100">{displayLabel}</span>
                        {hasCoupledTrap && (
                          <span
                            title="Can emit an SNMP trap when toggled"
                            className="inline-flex items-center gap-0.5 text-[10px] text-amber-300/85"
                          >
                            <Radio className="w-3 h-3" />
                          </span>
                        )}
                        {justApplied && (
                          <span className="inline-flex items-center gap-0.5 text-[10px] font-semibold text-emerald-300">
                            <Check className="w-3 h-3" /> Saved
                          </span>
                        )}
                        <button
                          type="button"
                          onClick={() => handleCopyOid(c.oid)}
                          title="Copy OID"
                          className="inline-flex items-center gap-1 text-[11px] font-mono text-slate-500 hover:text-sky-300 transition"
                        >
                          <span>.{c.oid}</span>
                          {copiedOid === c.oid ? (
                            <Check className="w-3 h-3 text-emerald-400" />
                          ) : (
                            <Copy className="w-2.5 h-2.5 opacity-60" />
                          )}
                        </button>
                      </div>

                      <div className="flex flex-wrap items-center gap-2 shrink-0">
                        {unpinButton}
                        {c.kind === "toggle" && toggleSection}
                        {c.kind === "select" && selectSection}
                        {c.kind === "number" && numberSection}
                        {c.kind === "text" && textSection}
                      </div>
                    </div>
                  );
                }

                return (
                  <div
                    key={c.id}
                    className={`rounded-lg border p-3 space-y-2 transition-colors ${rowSurface}`}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="text-sm font-medium text-slate-100">{displayLabel}</span>
                          {isDynamicJitter && (
                            <span
                              title={
                                hasJitterDrift
                                  ? `Live SNMP value (${liveOidVal}) jitters around baseline`
                                  : "Live SNMP value jitters automatically until pinned"
                              }
                              className="inline-flex items-center gap-1 rounded bg-emerald-500/10 px-1.5 py-px text-[10px] text-emerald-300"
                            >
                              <Activity className="w-2.5 h-2.5" />
                              {hasJitterDrift ? `Live ${liveOidVal}` : "Live"}
                            </span>
                          )}
                          {hasCoupledTrap && (
                            <span
                              title="Can emit an SNMP trap when toggled"
                              className="text-amber-400/85"
                            >
                              <Radio className="w-3 h-3" />
                            </span>
                          )}
                          {justApplied && (
                            <span className="inline-flex items-center gap-0.5 text-[10px] font-semibold text-emerald-300">
                              <Check className="w-3 h-3" /> Saved
                            </span>
                          )}
                        </div>

                        <div className="mt-0.5 flex flex-wrap items-center gap-2">
                          <button
                            type="button"
                            onClick={() => handleCopyOid(c.oid)}
                            title="Copy OID"
                            className="inline-flex items-center gap-1 text-[11px] font-mono text-slate-500 hover:text-sky-300 transition"
                          >
                            <span>.{c.oid}</span>
                            {copiedOid === c.oid ? (
                              <Check className="w-3 h-3 text-emerald-400" />
                            ) : (
                              <Copy className="w-2.5 h-2.5 opacity-60" />
                            )}
                          </button>
                          {c.description && (
                            <span className="text-[11px] text-slate-400 truncate max-w-xs">
                              {c.description}
                            </span>
                          )}
                        </div>
                      </div>

                      <div className="flex items-center gap-1.5 shrink-0">
                        {c.kind === "slider" && (
                          <div className="inline-flex items-center rounded-md bg-noc-code border border-noc-border focus-within:border-sky-500 px-1.5 py-0.5">
                            <input
                              type="number"
                              aria-label={`${displayLabel} value`}
                              min={min}
                              max={max}
                              step={step}
                              disabled={isBusy}
                              value={textDrafts[c.id] ?? String(numericVal)}
                              onChange={(e) => {
                                const raw = e.target.value;
                                setTextDrafts((prev) => ({ ...prev, [c.id]: raw }));
                                const parsed = Number(raw);
                                if (raw.trim() !== "" && Number.isFinite(parsed)) {
                                  setDrafts((prev) => ({
                                    ...prev,
                                    [c.id]: clampValue(parsed, c.min_val, c.max_val),
                                  }));
                                }
                              }}
                              onFocus={() => suppressBlurRef.current.delete(c.id)}
                              onBlur={(e) => {
                                if (
                                  suppressBlurRef.current.delete(c.id) ||
                                  inFlightRef.current.has(c.id)
                                ) {
                                  return;
                                }
                                commitNumericInput(c, e.target.value, numericVal);
                              }}
                              onKeyDown={(e) => {
                                if (e.key === "Enter") {
                                  e.preventDefault();
                                  suppressBlurRef.current.add(c.id);
                                  commitNumericInput(c, e.currentTarget.value, numericVal);
                                  e.currentTarget.blur();
                                } else if (e.key === "Escape") {
                                  e.preventDefault();
                                  clearTextDraft(c.id);
                                  clearDraft(c.id);
                                }
                              }}
                              className="w-16 bg-transparent text-right font-mono text-xs font-semibold tabular-nums text-slate-100 focus:outline-none [appearance:textfield] [&::-webkit-outer-spin-button]:appearance-none [&::-webkit-inner-spin-button]:appearance-none"
                            />
                            {c.unit && (
                              <span className="ml-1 font-mono text-[11px] text-slate-400 select-none">
                                {c.unit}
                              </span>
                            )}
                          </div>
                        )}
                        {unpinButton}
                      </div>
                    </div>

                    {c.kind === "slider" && (
                      <div className="pt-0.5 space-y-1">
                        <input
                          type="range"
                          aria-label={displayLabel}
                          min={min}
                          max={max}
                          step={step}
                          value={numericVal}
                          disabled={isBusy}
                          style={{
                            background: `linear-gradient(to right, rgb(var(--noc-accent)) ${sliderPct}%, rgb(var(--noc-border)) ${sliderPct}%)`,
                          }}
                          onChange={(e) => {
                            const val = Number(e.target.value);
                            setDrafts((prev) => ({ ...prev, [c.id]: val }));
                            clearTextDraft(c.id);
                          }}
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
                          className="w-full h-1.5 rounded-full appearance-none accent-sky-400 cursor-pointer disabled:opacity-50"
                        />
                        <div className="flex justify-between font-mono text-[10px] text-slate-500 tabular-nums">
                          <span>
                            {min}
                            {c.unit ? ` ${c.unit}` : ""}
                          </span>
                          <span>
                            {max}
                            {c.unit ? ` ${c.unit}` : ""}
                          </span>
                        </div>
                      </div>
                    )}

                    {c.kind === "toggle" && (
                      <div className="flex justify-end pt-0.5">{toggleSection}</div>
                    )}
                    {c.kind === "select" && selectSection}
                    {c.kind === "number" && numberSection}
                    {c.kind === "text" && textSection}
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
