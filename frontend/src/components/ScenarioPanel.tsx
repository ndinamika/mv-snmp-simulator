import React, { useState } from "react";
import { AlertTriangle, CheckCircle2, Flame, Radio, RotateCcw } from "lucide-react";
import type { ScenarioDefinition } from "../api/client";

const SEV_BADGE: Record<string, string> = {
  critical: "bg-rose-500/20 text-rose-300 border-rose-500/40",
  major: "bg-amber-500/20 text-amber-300 border-amber-500/40",
  warning: "bg-yellow-500/20 text-yellow-300 border-yellow-500/40",
  info: "bg-sky-500/20 text-sky-300 border-sky-500/40",
};

interface Props {
  scenarios: ScenarioDefinition[];
  onTrigger: (scenarioId: string, emitTrap: boolean) => Promise<void>;
  onRecover: (scenarioId: string, emitTrap: boolean) => Promise<void>;
  onResetAll: () => Promise<void>;
}

export const ScenarioPanel: React.FC<Props> = ({
  scenarios,
  onTrigger,
  onRecover,
  onResetAll,
}) => {
  const [emitTrap, setEmitTrap] = useState(true);
  const [busyId, setBusyId] = useState<string | null>(null);

  const run = async (id: string, fn: () => Promise<void>) => {
    setBusyId(id);
    try {
      await fn();
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[#233047] bg-[#111827] px-4 py-3">
        <label className="flex items-center gap-2 text-sm text-slate-300 cursor-pointer">
          <input
            type="checkbox"
            checked={emitTrap}
            onChange={(e) => setEmitTrap(e.target.checked)}
            className="rounded border-slate-600 bg-slate-800 text-sky-500"
          />
          <Radio className="w-4 h-4 text-amber-400" />
          Emit coupled SNMP Trap(s) when triggering / recovering scenarios
        </label>

        <button
          onClick={() => run("__reset", onResetAll)}
          disabled={busyId !== null}
          className="flex items-center gap-1.5 rounded-lg border border-slate-600 bg-slate-800 px-3 py-1.5 text-xs font-medium text-slate-200 hover:bg-slate-700 disabled:opacity-50"
        >
          <RotateCcw className="w-3.5 h-3.5" />
          Reset All OIDs to Baseline
        </button>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        {scenarios.map((sc) => (
          <div
            key={sc.id}
            className={`rounded-xl border p-4 transition-all ${
              sc.active
                ? "border-rose-500/60 bg-rose-950/20"
                : "border-[#233047] bg-[#111827]"
            }`}
          >
            <div className="flex items-start justify-between gap-2">
              <div>
                <div className="flex items-center gap-2">
                  <span
                    className={`rounded border px-2 py-0.5 text-[10px] font-semibold uppercase ${
                      SEV_BADGE[sc.severity] || SEV_BADGE.info
                    }`}
                  >
                    {sc.severity}
                  </span>
                  <span className="text-xs text-slate-400">{sc.category}</span>
                </div>
                <h4 className="mt-1.5 text-base font-semibold text-slate-100">{sc.name}</h4>
              </div>
              {sc.active && (
                <span className="flex items-center gap-1 rounded-full bg-rose-500/20 px-2.5 py-0.5 text-xs font-medium text-rose-300">
                  <AlertTriangle className="w-3.5 h-3.5" /> Active
                </span>
              )}
            </div>

            <p className="mt-2 text-xs leading-relaxed text-slate-400">{sc.description}</p>

            <div className="mt-4 flex items-center justify-between gap-2 pt-3 border-t border-[#1e2a40]">
              <div className="text-[11px] text-slate-500">
                {sc.trap_template_id ? (
                  <span>Trap: <code className="text-amber-300">{sc.trap_template_id}</code></span>
                ) : (
                  <span>Polling state mutation only</span>
                )}
              </div>

              <div className="flex gap-2">
                {sc.active ? (
                  <button
                    disabled={busyId === sc.id}
                    onClick={() => run(sc.id, () => onRecover(sc.id, emitTrap))}
                    className="flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-emerald-500 disabled:opacity-50"
                  >
                    <CheckCircle2 className="w-3.5 h-3.5" /> Recover
                  </button>
                ) : (
                  <button
                    disabled={busyId === sc.id}
                    onClick={() => run(sc.id, () => onTrigger(sc.id, emitTrap))}
                    className="flex items-center gap-1.5 rounded-lg bg-rose-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-rose-500 disabled:opacity-50"
                  >
                    <Flame className="w-3.5 h-3.5" /> Inject Fault
                  </button>
                )}
              </div>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
};
