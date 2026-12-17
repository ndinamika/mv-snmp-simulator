import React, { useState } from "react";
import { Radio, Sliders } from "lucide-react";
import type { ControlDefinition, DeviceDetail } from "../api/client";

interface Props {
  device: DeviceDetail;
  onUpdateControl: (controlId: string, value: unknown, emitTrap: boolean) => Promise<void>;
}

export const QuickControls: React.FC<Props> = ({ device, onUpdateControl }) => {
  const [emitTrapOnToggle, setEmitTrapOnToggle] = useState(true);
  const [drafts, setDrafts] = useState<Record<string, unknown>>({});

  const grouped = device.controls.reduce<Record<string, ControlDefinition[]>>((acc, c) => {
    (acc[c.group] ||= []).push(c);
    return acc;
  }, {});

  const getVal = (c: ControlDefinition) => {
    if (drafts[c.id] !== undefined) return drafts[c.id];
    return device.control_values[c.id] ?? "";
  };

  const commit = async (c: ControlDefinition, val: unknown) => {
    setDrafts((prev) => ({ ...prev, [c.id]: val }));
    try {
      await onUpdateControl(c.id, val, emitTrapOnToggle);
    } finally {
      setDrafts((prev) => {
        const next = { ...prev };
        delete next[c.id];
        return next;
      });
    }
  };

  if (device.controls.length === 0) {
    return (
      <div className="surface-panel p-8 text-center text-sm text-slate-300">
        No quick controls are defined in this YAML profile. Use the OID browser tab to edit any OID directly.
      </div>
    );
  }

  return (
    <div className="space-y-5">
      <div className="surface-panel flex flex-wrap items-center justify-between gap-3 px-4 py-3.5">
        <div className="flex items-center gap-2.5 text-sm text-slate-300">
          <Sliders className="w-4 h-4 shrink-0 text-sky-400" aria-hidden="true" />
          <span>Edits update live SNMP responses immediately and pin dynamic gauges.</span>
        </div>
        <label className="flex items-center gap-2.5 text-[13px] text-slate-200 cursor-pointer select-none min-h-[36px]">
          <input
            type="checkbox"
            checked={emitTrapOnToggle}
            onChange={(e) => setEmitTrapOnToggle(e.target.checked)}
            className="h-4 w-4 rounded border-slate-500 bg-noc-inset text-sky-400 accent-sky-400"
          />
          <Radio className="w-4 h-4 text-amber-400 shrink-0" aria-hidden="true" />
          <span>Auto-send SNMP trap on status toggles</span>
        </label>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
        {Object.entries(grouped).map(([group, controls]) => (
          <section key={group} className="surface-panel overflow-hidden">
            <div className="px-5 py-3.5 border-b border-[var(--border-subtle)] bg-noc-rail/50">
              <h2 className="text-sm font-semibold text-sky-300">{group}</h2>
            </div>

            <div className="divide-y divide-[var(--border-subtle)]">
              {controls.map((c) => {
                const current = getVal(c);
                const inputId = `ctrl-${device.id}-${c.id}`;
                return (
                  <div key={c.id} className="px-5 py-4 space-y-3">
                    <div className="flex items-start justify-between gap-3">
                      <div className="min-w-0">
                        <label
                          htmlFor={c.kind === "toggle" ? undefined : inputId}
                          className="text-sm font-medium text-slate-100 block"
                        >
                          {c.label}
                        </label>
                        <div className="text-xs font-mono text-slate-400 break-all mt-0.5">
                          .{c.oid}
                        </div>
                      </div>
                      {c.kind === "slider" && (
                        <span className="font-mono tabular-nums text-sm font-semibold text-sky-300 shrink-0">
                          {String(current)}
                          {c.unit ? ` ${c.unit}` : ""}
                        </span>
                      )}
                    </div>

                    {c.kind === "slider" && (
                      <input
                        id={inputId}
                        type="range"
                        min={c.min_val ?? 0}
                        max={c.max_val ?? 100}
                        step={c.step ?? 1}
                        value={Number(current) || 0}
                        aria-valuetext={`${String(current)}${c.unit ? ` ${c.unit}` : ""}`}
                        onChange={(e) =>
                          setDrafts((prev) => ({ ...prev, [c.id]: Number(e.target.value) }))
                        }
                        onMouseUp={(e) => commit(c, Number((e.target as HTMLInputElement).value))}
                        onTouchEnd={(e) => commit(c, Number((e.target as HTMLInputElement).value))}
                        onKeyUp={(e) => {
                          if (
                            ["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Home", "End", "PageUp", "PageDown"].includes(
                              e.key
                            )
                          ) {
                            commit(c, Number((e.target as HTMLInputElement).value));
                          }
                        }}
                        className="w-full h-2 accent-sky-400 cursor-pointer"
                      />
                    )}

                    {c.kind === "toggle" && (
                      <div className="flex flex-wrap items-center justify-between gap-3 pt-0.5">
                        <span
                          className={`inline-flex items-center gap-1.5 text-[13px] font-medium ${
                            String(current) === String(c.on_value)
                              ? "text-emerald-300"
                              : "text-rose-300"
                          }`}
                        >
                          <span
                            className={`h-2 w-2 rounded-full ${
                              String(current) === String(c.on_value)
                                ? "bg-emerald-400"
                                : "bg-rose-400"
                            }`}
                            aria-hidden="true"
                          />
                          {String(current) === String(c.on_value) ? "Up / Online" : "Down / Offline"}
                        </span>
                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            aria-pressed={String(current) === String(c.on_value)}
                            onClick={() => commit(c, c.on_value)}
                            className={`btn ${
                              String(current) === String(c.on_value)
                                ? "btn-success-subtle"
                                : "btn-secondary"
                            }`}
                          >
                            Up ({String(c.on_value)})
                          </button>
                          <button
                            type="button"
                            aria-pressed={String(current) === String(c.off_value)}
                            onClick={() => commit(c, c.off_value)}
                            className={`btn ${
                              String(current) === String(c.off_value)
                                ? "btn-danger-subtle"
                                : "btn-secondary"
                            }`}
                          >
                            Down ({String(c.off_value)})
                          </button>
                        </div>
                      </div>
                    )}

                    {c.kind === "select" && (
                      <select
                        id={inputId}
                        value={String(current)}
                        onChange={(e) => {
                          const opt = c.options.find((o) => String(o.value) === e.target.value);
                          commit(c, opt ? opt.value : e.target.value);
                        }}
                        className="input-field"
                      >
                        {c.options.map((opt) => (
                          <option key={String(opt.value)} value={String(opt.value)}>
                            {opt.label}
                          </option>
                        ))}
                      </select>
                    )}

                    {(c.kind === "number" || c.kind === "text") && (
                      <div className="flex gap-2">
                        <input
                          id={inputId}
                          type={c.kind === "number" ? "number" : "text"}
                          value={String(current)}
                          onChange={(e) =>
                            setDrafts((prev) => ({
                              ...prev,
                              [c.id]: c.kind === "number" ? Number(e.target.value) : e.target.value,
                            }))
                          }
                          onKeyDown={(e) => {
                            if (e.key === "Enter") commit(c, current);
                          }}
                          className="input-field font-mono flex-1"
                        />
                        <button
                          type="button"
                          onClick={() => commit(c, current)}
                          className="btn btn-primary"
                        >
                          Apply
                        </button>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </section>
        ))}
      </div>
    </div>
  );
};
