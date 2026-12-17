import React, { useState } from "react";
import { AlertTriangle, Check, CheckCircle2, Copy, Flame, Radio, RotateCcw } from "lucide-react";
import type { ScenarioDefinition } from "../api/client";

const SEV_BADGE: Record<string, string> = {
  critical: "bg-rose-500/15 text-rose-300 border-rose-500/35",
  major: "bg-amber-500/15 text-amber-300 border-amber-500/35",
  warning: "bg-yellow-500/15 text-yellow-200 border-yellow-500/35",
  info: "bg-sky-500/15 text-sky-300 border-sky-500/35",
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
      setTimeout(() => setCopiedKey((cur) => (cur === key ? null : cur)), 1600);
    } catch {
      // Clipboard API may be unavailable in insecure contexts
    }
  };

  return (
    <div className="space-y-5">
      <div className="surface-panel flex flex-wrap items-center justify-between gap-3 px-4 py-3.5">
        <label className="flex items-center gap-2.5 text-sm text-slate-200 cursor-pointer select-none min-h-[36px]">
          <input
            type="checkbox"
            checked={emitTrap}
            onChange={(e) => setEmitTrap(e.target.checked)}
            className="h-4 w-4 rounded border-slate-500 bg-noc-inset accent-sky-400"
          />
          <Radio className="w-4 h-4 text-amber-400 shrink-0" aria-hidden="true" />
          <span>Emit coupled SNMP traps on fault trigger and recovery</span>
        </label>

        <button
          type="button"
          onClick={() => run("__reset", onResetAll)}
          disabled={busyId !== null}
          className="btn btn-secondary"
        >
          <RotateCcw className="w-4 h-4" aria-hidden="true" />
          <span>Reset all OIDs to baseline</span>
        </button>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
        {scenarios.map((sc) => {
          const actions = sc.actions ?? [];
          const hasOids = actions.length > 0 || Boolean(sc.trap_oid) || Boolean(sc.recovery_trap_oid);

          return (
            <article
              key={sc.id}
              className={`flex flex-col justify-between rounded-xl border p-5 transition-colors duration-150 ${
                sc.active
                  ? "border-rose-500/45 border-l-2 border-l-rose-400 bg-rose-950/15"
                  : "border-[var(--border-subtle)] bg-noc-surface"
              }`}
            >
              <div>
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <span
                        className={`rounded-md border px-2 py-0.5 text-xs font-medium capitalize ${
                          SEV_BADGE[sc.severity] || SEV_BADGE.info
                        }`}
                      >
                        {sc.severity}
                      </span>
                      <span className="text-[13px] text-slate-400">{sc.category}</span>
                    </div>
                    <h3 className="mt-2 text-base font-semibold text-slate-100">{sc.name}</h3>
                  </div>
                  {sc.active && (
                    <span className="inline-flex items-center gap-1.5 rounded-md bg-rose-500/15 border border-rose-500/35 px-2.5 py-1 text-xs font-medium text-rose-200 shrink-0">
                      <AlertTriangle className="w-3.5 h-3.5" aria-hidden="true" />
                      Active
                    </span>
                  )}
                </div>

                <p className="mt-2 text-[13px] leading-relaxed text-slate-300">{sc.description}</p>

                {hasOids && (
                  <div className="mt-4 pt-3.5 border-t border-[var(--border-subtle)] space-y-2">
                    <div className="text-xs font-medium text-slate-400">Affected OIDs</div>

                    <div className="space-y-1.5">
                      {actions.map((act, idx) => {
                        const copyKey = `${sc.id}:act:${idx}`;
                        const valueText =
                          act.rate_per_sec != null
                            ? `${String(act.value)} (${act.rate_per_sec.toLocaleString()}/s)`
                            : String(act.value);
                        return (
                          <div
                            key={`${act.oid}-${idx}`}
                            className="flex items-center justify-between gap-3 text-xs"
                          >
                            <div className="flex items-center gap-1.5 min-w-0 flex-1">
                              <span className="shrink-0 rounded bg-sky-500/15 px-1.5 py-0.5 font-medium text-sky-300">
                                Poll
                              </span>
                              <code className="font-mono text-sky-200 truncate" title={`.${act.oid}`}>
                                .{act.oid}
                              </code>
                              <button
                                type="button"
                                onClick={() => copyOid(copyKey, act.oid)}
                                aria-label={`Copy OID ${act.oid}`}
                                title={`Copy OID ${act.oid}`}
                                className="inline-flex h-8 w-8 items-center justify-center rounded-md text-slate-400 hover:bg-noc-hover hover:text-slate-100 transition-colors shrink-0"
                              >
                                {copiedKey === copyKey ? (
                                  <Check className="w-3.5 h-3.5 text-emerald-400" aria-hidden="true" />
                                ) : (
                                  <Copy className="w-3.5 h-3.5" aria-hidden="true" />
                                )}
                              </button>
                              {act.name && (
                                <span
                                  className="text-slate-400 truncate hidden sm:inline"
                                  title={act.mib ? `${act.mib}::${act.name}` : act.name}
                                >
                                  {act.name}
                                </span>
                              )}
                            </div>
                            <span
                              className="shrink-0 font-mono text-rose-300 max-w-[160px] truncate"
                              title={valueText}
                            >
                              → {valueText}
                            </span>
                          </div>
                        );
                      })}

                      {sc.trap_oid && (
                        <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                          <div className="flex items-center gap-1.5 min-w-0">
                            <span className="shrink-0 rounded bg-amber-500/15 px-1.5 py-0.5 font-medium text-amber-300">
                              Trap
                            </span>
                            <code className="font-mono text-amber-200 break-all">.{sc.trap_oid}</code>
                            <button
                              type="button"
                              onClick={() => copyOid(`${sc.id}:trap`, sc.trap_oid!)}
                              aria-label={`Copy trap OID ${sc.trap_oid}`}
                              title={`Copy trap OID ${sc.trap_oid}`}
                              className="inline-flex h-8 w-8 items-center justify-center rounded-md text-slate-400 hover:bg-noc-hover hover:text-slate-100 transition-colors shrink-0"
                            >
                              {copiedKey === `${sc.id}:trap` ? (
                                <Check className="w-3.5 h-3.5 text-emerald-400" aria-hidden="true" />
                              ) : (
                                <Copy className="w-3.5 h-3.5" aria-hidden="true" />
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
                        <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                          <div className="flex items-center gap-1.5 min-w-0">
                            <span className="shrink-0 rounded bg-emerald-500/15 px-1.5 py-0.5 font-medium text-emerald-300">
                              Recovery
                            </span>
                            <code className="font-mono text-emerald-200 break-all">
                              .{sc.recovery_trap_oid}
                            </code>
                            <button
                              type="button"
                              onClick={() => copyOid(`${sc.id}:recv`, sc.recovery_trap_oid!)}
                              aria-label={`Copy recovery trap OID ${sc.recovery_trap_oid}`}
                              title={`Copy recovery trap OID ${sc.recovery_trap_oid}`}
                              className="inline-flex h-8 w-8 items-center justify-center rounded-md text-slate-400 hover:bg-noc-hover hover:text-slate-100 transition-colors shrink-0"
                            >
                              {copiedKey === `${sc.id}:recv` ? (
                                <Check className="w-3.5 h-3.5 text-emerald-400" aria-hidden="true" />
                              ) : (
                                <Copy className="w-3.5 h-3.5" aria-hidden="true" />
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
                  </div>
                )}
              </div>

              <div className="mt-5 flex flex-wrap items-center justify-between gap-3 pt-4 border-t border-[var(--border-subtle)]">
                <div className="text-xs text-slate-400">
                  {sc.trap_template_id ? (
                    <span>
                      Trap template: <code className="text-amber-300">{sc.trap_template_id}</code>
                    </span>
                  ) : (
                    <span>Polling state mutation only</span>
                  )}
                </div>

                <div>
                  {sc.active ? (
                    <button
                      type="button"
                      disabled={busyId === sc.id}
                      onClick={() => run(sc.id, () => onRecover(sc.id, emitTrap))}
                      className="btn btn-success-subtle"
                    >
                      <CheckCircle2 className="w-4 h-4" aria-hidden="true" />
                      <span>{busyId === sc.id ? "Recovering…" : "Recover scenario"}</span>
                    </button>
                  ) : (
                    <button
                      type="button"
                      disabled={busyId === sc.id}
                      onClick={() => run(sc.id, () => onTrigger(sc.id, emitTrap))}
                      className="btn btn-danger"
                    >
                      <Flame className="w-4 h-4" aria-hidden="true" />
                      <span>{busyId === sc.id ? "Injecting…" : "Inject fault"}</span>
                    </button>
                  )}
                </div>
              </div>
            </article>
          );
        })}
      </div>
    </div>
  );
};
