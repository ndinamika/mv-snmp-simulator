import React, { useState } from "react";
import { AlertTriangle, Check, CheckCircle2, Copy, Flame, Radio, RotateCcw } from "lucide-react";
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
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  const run = async (id: string, fn: () => Promise<void>) => {
    setBusyId(id);
    try {
      await fn();
    } finally {
      setBusyId(null);
    }
  };

  const copyOid = async (key: string, oid: string) => {
    try {
      await navigator.clipboard.writeText(oid);
      setCopiedKey(key);
      setTimeout(() => setCopiedKey((cur) => (cur === key ? null : cur)), 1500);
    } catch {
      // Clipboard API may be unavailable in insecure contexts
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
        {scenarios.map((sc) => {
          const actions = sc.actions ?? [];
          const hasOids = actions.length > 0 || Boolean(sc.trap_oid) || Boolean(sc.recovery_trap_oid);

          return (
            <div
              key={sc.id}
              className={`flex flex-col justify-between rounded-xl border p-4 transition-all ${
                sc.active
                  ? "border-rose-500/60 bg-rose-950/20"
                  : "border-[#233047] bg-[#111827]"
              }`}
            >
              <div>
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

                {hasOids && (
                  <div className="mt-3 rounded-lg border border-[#1d293e] bg-[#0c121e] p-2.5 space-y-1.5">
                    <div className="text-[10px] font-semibold uppercase tracking-wider text-slate-500">
                      OIDs Used
                    </div>

                    {actions.map((act, idx) => {
                      const copyKey = `${sc.id}:act:${idx}`;
                      const valueText =
                        act.rate_per_sec != null
                          ? `${String(act.value)} (${act.rate_per_sec.toLocaleString()}/s)`
                          : String(act.value);
                      return (
                        <div
                          key={`${act.oid}-${idx}`}
                          className="flex flex-wrap items-center justify-between gap-x-2 gap-y-0.5 text-[11px]"
                        >
                          <div className="flex items-center gap-1.5 min-w-0">
                            <span className="shrink-0 rounded bg-sky-500/15 border border-sky-500/30 px-1.5 py-0.5 text-[9px] font-semibold uppercase text-sky-300">
                              POLL
                            </span>
                            <code className="font-mono text-sky-300 break-all">.{act.oid}</code>
                            <button
                              type="button"
                              onClick={() => copyOid(copyKey, act.oid)}
                              title={`Copy OID ${act.oid}`}
                              className="shrink-0 rounded p-0.5 text-slate-500 hover:bg-slate-800 hover:text-slate-200"
                            >
                              {copiedKey === copyKey ? (
                                <Check className="w-3 h-3 text-emerald-400" />
                              ) : (
                                <Copy className="w-3 h-3" />
                              )}
                            </button>
                            {act.name && (
                              <span className="text-slate-400 truncate" title={act.mib ? `${act.mib}::${act.name}` : act.name}>
                                {act.name}
                              </span>
                            )}
                          </div>
                          <span
                            className="font-mono text-rose-300 max-w-[180px] truncate"
                            title={valueText}
                          >
                            → {valueText}
                          </span>
                        </div>
                      );
                    })}

                    {sc.trap_oid && (
                      <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-0.5 text-[11px]">
                        <div className="flex items-center gap-1.5 min-w-0">
                          <span className="shrink-0 rounded bg-amber-500/15 border border-amber-500/30 px-1.5 py-0.5 text-[9px] font-semibold uppercase text-amber-300">
                            TRAP
                          </span>
                          <code className="font-mono text-amber-300 break-all">.{sc.trap_oid}</code>
                          <button
                            type="button"
                            onClick={() => copyOid(`${sc.id}:trap`, sc.trap_oid!)}
                            title={`Copy Trap OID ${sc.trap_oid}`}
                            className="shrink-0 rounded p-0.5 text-slate-500 hover:bg-slate-800 hover:text-slate-200"
                          >
                            {copiedKey === `${sc.id}:trap` ? (
                              <Check className="w-3 h-3 text-emerald-400" />
                            ) : (
                              <Copy className="w-3 h-3" />
                            )}
                          </button>
                        </div>
                        {sc.trap_template_id && (
                          <span className="font-mono text-slate-400 truncate">
                            {sc.trap_template_id}
                          </span>
                        )}
                      </div>
                    )}

                    {sc.recovery_trap_oid && (
                      <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-0.5 text-[11px]">
                        <div className="flex items-center gap-1.5 min-w-0">
                          <span className="shrink-0 rounded bg-emerald-500/15 border border-emerald-500/30 px-1.5 py-0.5 text-[9px] font-semibold uppercase text-emerald-300">
                            RECV
                          </span>
                          <code className="font-mono text-emerald-300 break-all">
                            .{sc.recovery_trap_oid}
                          </code>
                          <button
                            type="button"
                            onClick={() => copyOid(`${sc.id}:recv`, sc.recovery_trap_oid!)}
                            title={`Copy Recovery Trap OID ${sc.recovery_trap_oid}`}
                            className="shrink-0 rounded p-0.5 text-slate-500 hover:bg-slate-800 hover:text-slate-200"
                          >
                            {copiedKey === `${sc.id}:recv` ? (
                              <Check className="w-3 h-3 text-emerald-400" />
                            ) : (
                              <Copy className="w-3 h-3" />
                            )}
                          </button>
                        </div>
                        {sc.recovery_trap_template_id && (
                          <span className="font-mono text-slate-400 truncate">
                            {sc.recovery_trap_template_id}
                          </span>
                        )}
                      </div>
                    )}
                  </div>
                )}
              </div>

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
          );
        })}
      </div>
    </div>
  );
};
