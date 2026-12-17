import React, { useState } from "react";
import { Sliders, Radio } from "lucide-react";
import type { ControlDefinition, DeviceDetail } from "../api/client";

interface Props {
  device: DeviceDetail;
  onUpdateControl: (controlId: string, value: unknown, emitTrap: boolean) => Promise<void>;
}

export const QuickControls: React.FC<Props> = ({ device, onUpdateControl }) => {
  const [emitTrapOnToggle, setEmitTrapOnToggle] = useState(true);
  const [drafts, setDrafts] = useState<Record<string, unknown>>({});

  // Group controls by group name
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
    await onUpdateControl(c.id, val, emitTrapOnToggle);
    setDrafts((prev) => {
      const next = { ...prev };
      delete next[c.id];
      return next;
    });
  };

  if (device.controls.length === 0) {
    return (
      <div className="rounded-xl border border-[#233047] bg-[#111827] p-8 text-center text-slate-400">
        No quick controls defined in this YAML profile. Use the OID Browser tab to edit any OID directly.
      </div>
    );
  }

  return (
    <div className="space-y-5">
      <div className="flex items-center justify-between rounded-xl border border-[#233047] bg-[#111827] px-4 py-3">
        <div className="flex items-center gap-2 text-sm text-slate-300">
          <Sliders className="w-4 h-4 text-sky-400" />
          <span>Changes apply immediately to live SNMP polling responses and pin dynamic gauges.</span>
        </div>
        <label className="flex items-center gap-2 text-xs text-slate-300 cursor-pointer select-none">
          <input
            type="checkbox"
            checked={emitTrapOnToggle}
            onChange={(e) => setEmitTrapOnToggle(e.target.checked)}
            className="rounded border-slate-600 bg-slate-800 text-sky-500 focus:ring-sky-500"
          />
          <Radio className="w-3.5 h-3.5 text-amber-400" />
          Auto-send SNMP Trap on status toggles
        </label>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        {Object.entries(grouped).map(([group, controls]) => (
          <div
            key={group}
            className="rounded-xl border border-[#233047] bg-[#111827] p-4 space-y-4"
          >
            <h3 className="text-xs font-semibold uppercase tracking-wider text-sky-400">
              {group}
            </h3>

            {controls.map((c) => {
              const current = getVal(c);
              return (
                <div
                  key={c.id}
                  className="rounded-lg bg-[#0c121e] border border-[#1d293e] p-3 space-y-2"
                >
                  <div className="flex items-center justify-between gap-2">
                    <div>
                      <div className="text-sm font-medium text-slate-100">{c.label}</div>
                      <div className="text-[11px] font-mono text-slate-500">{c.oid}</div>
                    </div>
                    {c.kind === "slider" && (
                      <span className="font-mono text-sm font-semibold text-sky-300">
                        {String(current)} {c.unit}
                      </span>
                    )}
                  </div>

                  {c.kind === "slider" && (
                    <input
                      type="range"
                      min={c.min_val ?? 0}
                      max={c.max_val ?? 100}
                      step={c.step ?? 1}
                      value={Number(current) || 0}
                      onChange={(e) =>
                        setDrafts((prev) => ({ ...prev, [c.id]: Number(e.target.value) }))
                      }
                      onMouseUp={(e) => commit(c, Number((e.target as HTMLInputElement).value))}
                      onTouchEnd={(e) => commit(c, Number((e.target as HTMLInputElement).value))}
                      className="w-full accent-sky-400 cursor-pointer"
                    />
                  )}

                  {c.kind === "toggle" && (
                    <div className="flex items-center justify-between pt-1">
                      <span
                        className={`text-xs font-semibold ${
                          String(current) === String(c.on_value)
                            ? "text-emerald-400"
                            : "text-rose-400"
                        }`}
                      >
                        {String(current) === String(c.on_value) ? "UP / ONLINE" : "DOWN / OFFLINE"}
                      </span>
                      <div className="flex gap-2">
                        <button
                          onClick={() => commit(c, c.on_value)}
                          className={`px-3 py-1 rounded-md text-xs font-medium border transition ${
                            String(current) === String(c.on_value)
                              ? "bg-emerald-500/20 border-emerald-500/50 text-emerald-300"
                              : "bg-slate-800 border-slate-700 text-slate-400 hover:text-slate-200"
                          }`}
                        >
                          UP ({String(c.on_value)})
                        </button>
                        <button
                          onClick={() => commit(c, c.off_value)}
                          className={`px-3 py-1 rounded-md text-xs font-medium border transition ${
                            String(current) === String(c.off_value)
                              ? "bg-rose-500/20 border-rose-500/50 text-rose-300"
                              : "bg-slate-800 border-slate-700 text-slate-400 hover:text-slate-200"
                          }`}
                        >
                          DOWN ({String(c.off_value)})
                        </button>
                      </div>
                    </div>
                  )}

                  {c.kind === "select" && (
                    <select
                      value={String(current)}
                      onChange={(e) => {
                        const opt = c.options.find((o) => String(o.value) === e.target.value);
                        commit(c, opt ? opt.value : e.target.value);
                      }}
                      className="w-full rounded-lg border border-[#2a3954] bg-[#111827] px-3 py-1.5 text-sm text-slate-100 focus:border-sky-500 focus:outline-none"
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
                        type={c.kind === "number" ? "number" : "text"}
                        value={String(current)}
                        onChange={(e) =>
                          setDrafts((prev) => ({
                            ...prev,
                            [c.id]: c.kind === "number" ? Number(e.target.value) : e.target.value,
                          }))
                        }
                        className="flex-1 rounded-lg border border-[#2a3954] bg-[#111827] px-3 py-1.5 text-sm font-mono text-slate-100 focus:border-sky-500 focus:outline-none"
                      />
                      <button
                        onClick={() => commit(c, current)}
                        className="rounded-lg bg-sky-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-sky-500"
                      >
                        Apply
                      </button>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        ))}
      </div>
    </div>
  );
};
