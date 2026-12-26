import React, { useEffect, useMemo, useRef, useState } from "react";
import { Activity, Check, Copy, Minus, Pin, PinOff, Plus, Radio, Sliders } from "lucide-react";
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
    }, 1600);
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

  const pinnedControlCount = useMemo(
    () => device.controls.filter((c) => oidMap.get(c.oid)?.pinned).length,
    [device.controls, oidMap]
  );

  const getVal = (c: ControlDefinition) => {
    if (drafts[c.id] !== undefined) return drafts[c.id];
    return device.control_values[c.id] ?? "";
  };

  const getSliderBounds = (c: ControlDefinition) => {
    const min = c.min_val ?? 0;
    const max = c.max_val ?? 100;
    const step = c.step ?? 1;
    return { min, max, step };
  };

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
            All Quick Controls commit immediately to live SNMP polling responses and pin dynamic gauges.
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
              const justApplied = appliedId === c.id;
              const isHorizontalRow = isFullWidth && c.kind !== "slider";

              const isDynamicJitter =
                c.kind === "slider" &&
                !isPinned &&
                oidMeta?.generator?.kind === "random_walk";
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
                max > min ? Math.max(0, Math.min(100, ((numericVal - min) / (max - min)) * 100)) : 0;

              const isUp = String(current) === String(c.on_value);
              const isDown = String(current) === String(c.off_value);

              const toggleSection = (
                <>
                  <span
                    className={`inline-flex items-center gap-1.5 text-xs font-semibold ${
                      isHorizontalRow ? "min-w-[116px]" : ""
                    } ${isUp ? "text-emerald-400" : "text-rose-400"}`}
                  >
                    <span
                      className={`h-2 w-2 rounded-full ${
                        isUp ? "bg-emerald-400" : "bg-rose-400"
                      }`}
                    />
                    {isUp ? "UP / ONLINE" : "DOWN / OFFLINE"}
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
                      className={`px-3 py-1 rounded-md text-xs font-semibold border transition disabled:opacity-50 ${
                        isUp
                          ? "bg-[#14532d] border-emerald-500/80 text-emerald-200 shadow-sm"
                          : "bg-transparent border-transparent text-slate-400 hover:text-slate-200 hover:bg-white/5"
                      }`}
                    >
                      UP ({String(c.on_value)})
                    </button>
                    <button
                      type="button"
                      aria-pressed={isDown}
                      disabled={isBusy}
                      onClick={() => commit(c, c.off_value)}
                      className={`px-3 py-1 rounded-md text-xs font-semibold border transition disabled:opacity-50 ${
                        isDown
                          ? "bg-rose-950/90 border-rose-500/80 text-rose-200 shadow-sm"
                          : "bg-transparent border-transparent text-slate-400 hover:text-slate-200 hover:bg-white/5"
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

              const numberSection = (
                <div className="flex items-center justify-between gap-2 pt-0.5">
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
                      onClick={() => {
                        const nextVal = clampValue(
                          numericVal - (c.step ?? 1),
                          c.min_val,
                          c.max_val
                        );
                        commit(c, nextVal);
                      }}
                      className="rounded-md p-1.5 text-slate-300 hover:bg-noc-elevated hover:text-white transition disabled:opacity-35 disabled:pointer-events-none"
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
                      onFocus={() => {
                        suppressBlurRef.current.delete(c.id);
                      }}
                      onBlur={(e) => {
                        if (suppressBlurRef.current.delete(c.id) || inFlightRef.current.has(c.id)) {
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
                      onClick={() => {
                        const nextVal = clampValue(
                          numericVal + (c.step ?? 1),
                          c.min_val,
                          c.max_val
                        );
                        commit(c, nextVal);
                      }}
                      className="rounded-md p-1.5 text-slate-300 hover:bg-noc-elevated hover:text-white transition disabled:opacity-35 disabled:pointer-events-none"
                    >
                      <Plus className="w-3.5 h-3.5" />
                    </button>
                  </div>
                  <span className="text-[11px] font-mono text-slate-500">
                    {c.min_val !== undefined && c.max_val !== undefined
                      ? `${c.min_val} – ${c.max_val}${c.unit ? ` ${c.unit}` : ""}`
                      : c.unit || "Enter to commit"}
                  </span>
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
                  onFocus={() => {
                    suppressBlurRef.current.delete(c.id);
                  }}
                  onBlur={(e) => {
                    if (suppressBlurRef.current.delete(c.id) || inFlightRef.current.has(c.id)) {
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
                  } rounded-lg border border-noc-borderStrong bg-noc-surface px-3 py-1.5 text-xs font-mono text-slate-100 focus:border-sky-500`}
                />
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

              const rowSurface = justApplied
                ? "ring-1 ring-emerald-500/70 bg-emerald-950/20 shadow-[0_0_16px_-6px_rgba(16,185,129,0.5)]"
                : isPinned
                ? "bg-amber-950/20 ring-1 ring-amber-500/30"
                : "bg-noc-elevated";

              if (isHorizontalRow) {
                return (
                  <div
                    key={c.id}
                    className={`flex flex-col md:flex-row md:items-center md:justify-between gap-2.5 rounded-lg px-3.5 py-2.5 transition-all duration-300 ${rowSurface}`}
                  >
                    <div className="min-w-0 flex flex-wrap items-center gap-x-3 gap-y-1">
                      <div className="flex items-center gap-1.5 min-w-0">
                        <span className="text-sm font-medium text-slate-100">{displayLabel}</span>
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
                        {justApplied && (
                          <span className="inline-flex items-center gap-1 rounded-full bg-emerald-500/20 border border-emerald-500/45 px-2 py-0.5 text-[10px] font-semibold text-emerald-300 animate-fade-scale-in">
                            <Check className="w-2.5 h-2.5" /> Applied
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
                      {c.kind === "number" && numberSection}
                      {c.kind === "text" && textSection}
                    </div>
                  </div>
                );
              }

              return (
                <div
                  key={c.id}
                  className={`rounded-lg p-3 space-y-2 transition-all duration-300 ${rowSurface}`}
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="text-sm font-medium text-slate-100">{displayLabel}</span>
                        {isPinned && (
                          <span className="inline-flex items-center gap-0.5 rounded bg-amber-500/20 px-1.5 py-0.5 text-[10px] font-medium text-amber-300">
                            <Pin className="w-2.5 h-2.5" /> Pinned
                          </span>
                        )}
                        {isDynamicJitter && (
                          <span
                            title={
                              hasJitterDrift
                                ? `Live SNMP value (${liveOidVal}) is drifting around baseline via random_walk jitter`
                                : "Live SNMP value jitters automatically via random_walk until pinned"
                            }
                            className="inline-flex items-center gap-1 rounded bg-emerald-500/10 border border-emerald-500/30 px-1.5 py-0.5 text-[10px] font-medium text-emerald-300"
                          >
                            <span className="h-1.5 w-1.5 rounded-full bg-emerald-400 animate-pulse" />
                            <Activity className="w-2.5 h-2.5" />
                            Live jitter{hasJitterDrift ? `: ${liveOidVal}` : ""}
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
                        {justApplied && (
                          <span className="inline-flex items-center gap-1 rounded-full bg-emerald-500/20 border border-emerald-500/45 px-2 py-0.5 text-[10px] font-semibold text-emerald-300 animate-fade-scale-in">
                            <Check className="w-2.5 h-2.5" /> Applied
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
                        <div className="inline-flex items-center rounded-md bg-noc-code border border-noc-border focus-within:border-sky-500 focus-within:ring-1 focus-within:ring-sky-500/40 px-1.5 py-0.5">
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
                            onFocus={() => {
                              suppressBlurRef.current.delete(c.id);
                            }}
                            onBlur={(e) => {
                              if (suppressBlurRef.current.delete(c.id) || inFlightRef.current.has(c.id)) {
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
                            className="w-20 bg-transparent text-right font-mono text-xs font-semibold tabular-nums text-slate-100 focus:outline-none focus:ring-0 focus:ring-offset-0 [appearance:textfield] [&::-webkit-outer-spin-button]:appearance-none [&::-webkit-inner-spin-button]:appearance-none"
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
                    <div className="pt-1 space-y-1">
                      <input
                        type="range"
                        aria-label={displayLabel}
                        min={min}
                        max={max}
                        step={step}
                        value={numericVal}
                        disabled={isBusy}
                        style={{
                          background: `linear-gradient(to right, #38bdf8 ${sliderPct}%, #1e293b ${sliderPct}%)`,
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
                    <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                      {toggleSection}
                    </div>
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
