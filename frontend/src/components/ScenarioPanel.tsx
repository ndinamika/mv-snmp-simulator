import React, { useMemo, useState } from "react";
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Copy,
  Flame,
  Radio,
  RotateCcw,
  Search,
  X,
} from "lucide-react";
import type { ScenarioDefinition } from "../api/client";
import { copyToClipboard } from "../utils/snmpCli";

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

  // Filters & OID disclosure state
  const [search, setSearch] = useState("");
  const [activeOnly, setActiveOnly] = useState(false);
  const [severityFilter, setSeverityFilter] = useState<string>("all");
  const [expandedMap, setExpandedMap] = useState<Record<string, boolean>>({});

  const activeScenarios = useMemo(() => scenarios.filter((s) => s.active), [scenarios]);

  const severitiesPresent = useMemo(() => {
    const order = ["critical", "major", "warning", "info"];
    const present = new Set(scenarios.map((s) => s.severity));
    return order.filter((sev) => present.has(sev as ScenarioDefinition["severity"]));
  }, [scenarios]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return [...scenarios]
      .filter((sc) => {
        if (activeOnly && !sc.active) return false;
        if (severityFilter !== "all" && sc.severity !== severityFilter) return false;
        if (q) {
          const oidsText = [
            ...(sc.actions ?? []).map((a) => `${a.oid} ${a.name ?? ""} ${a.mib ?? ""}`),
            sc.trap_oid ?? "",
            sc.recovery_trap_oid ?? "",
          ].join(" ");
          const hay = `${sc.name} ${sc.category} ${sc.description} ${sc.id} ${oidsText}`.toLowerCase();
          if (!hay.includes(q)) return false;
        }
        return true;
      })
      .sort((a, b) => Number(b.active) - Number(a.active));
  }, [scenarios, search, activeOnly, severityFilter]);

  const run = async (id: string, fn: () => Promise<void>) => {
    setBusyId(id);
    try {
      await fn();
    } finally {
      setBusyId(null);
    }
  };

  const handleRecoverAllActive = async () => {
    if (activeScenarios.length === 0) return;
    await run("__recover_all", async () => {
      for (const sc of activeScenarios) {
        await onRecover(sc.id, emitTrap);
      }
    });
  };

  const copyOid = async (key: string, oid: string) => {
    const ok = await copyToClipboard(oid);
    if (ok) {
      setCopiedKey(key);
      setTimeout(() => setCopiedKey((cur) => (cur === key ? null : cur)), 1500);
    }
  };

  const isOidsExpanded = (sc: ScenarioDefinition) => {
    if (sc.id in expandedMap) return expandedMap[sc.id];
    const totalItems =
      (sc.actions?.length ?? 0) + (sc.trap_oid ? 1 : 0) + (sc.recovery_trap_oid ? 1 : 0);
    return totalItems <= 3;
  };

  const toggleAllOids = (expand: boolean) => {
    const next: Record<string, boolean> = {};
    for (const sc of scenarios) {
      next[sc.id] = expand;
    }
    setExpandedMap(next);
  };

  const anyCollapsed = filtered.some((sc) => !isOidsExpanded(sc));

  return (
    <div className="space-y-4">
      {/* Active Faults Alert Banner */}
      {activeScenarios.length > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-rose-500/45 bg-rose-950/25 px-4 py-3">
          <div className="flex items-center gap-2.5 text-xs">
            <AlertTriangle className="w-4 h-4 text-rose-400 shrink-0" />
            <div>
              <span className="font-semibold text-rose-200">
                {activeScenarios.length} active fault scenario
                {activeScenarios.length === 1 ? "" : "s"} injected:
              </span>{" "}
              <span className="text-rose-300/90">
                {activeScenarios.map((s) => s.name).join(" · ")}
              </span>
            </div>
          </div>
          <button
            type="button"
            disabled={busyId !== null}
            onClick={handleRecoverAllActive}
            className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-emerald-500 transition disabled:opacity-50"
          >
            <CheckCircle2 className="w-3.5 h-3.5" />
            {busyId === "__recover_all" ? "Recovering..." : "Recover All Active"}
          </button>
        </div>
      )}

      {/* Top Controls + Filter Toolbar */}
      <div className="rounded-xl border border-noc-border bg-noc-surface p-3.5 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <label className="flex items-center gap-2 text-xs text-slate-300 cursor-pointer select-none">
            <input
              type="checkbox"
              checked={emitTrap}
              onChange={(e) => setEmitTrap(e.target.checked)}
              className="rounded border-slate-600 bg-slate-800 text-sky-500"
            />
            <Radio className="w-3.5 h-3.5 text-amber-400" />
            Emit coupled SNMP Trap(s) on trigger / recovery
          </label>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => toggleAllOids(anyCollapsed)}
              className="rounded-lg border border-noc-borderStrong bg-noc-inset px-2.5 py-1.5 text-xs font-medium text-slate-300 hover:bg-noc-elevated hover:text-white transition"
            >
              {anyCollapsed ? "Expand All OIDs" : "Collapse All OIDs"}
            </button>
            <button
              type="button"
              onClick={() => run("__reset", onResetAll)}
              disabled={busyId !== null}
              className="inline-flex items-center gap-1.5 rounded-lg border border-noc-borderStrong bg-noc-inset px-3 py-1.5 text-xs font-medium text-slate-200 hover:bg-noc-elevated transition disabled:opacity-50"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              Reset All OIDs to Baseline
            </button>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2.5 pt-2 border-t border-noc-border/70 text-xs">
          <div className="relative flex-1 min-w-[200px]">
            <Search className="w-3.5 h-3.5 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Filter scenarios by name, category, or OID..."
              className="w-full rounded-lg border border-noc-borderStrong bg-noc-inset pl-8 pr-7 py-1.5 text-xs text-slate-100 placeholder:text-slate-500 focus:border-sky-500"
            />
            {search && (
              <button
                type="button"
                onClick={() => setSearch("")}
                aria-label="Clear scenario search"
                className="absolute right-2 top-1/2 -translate-y-1/2 text-slate-500 hover:text-slate-200"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            )}
          </div>

          <button
            type="button"
            onClick={() => setActiveOnly((v) => !v)}
            className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-medium transition ${
              activeOnly
                ? "border-rose-500/50 bg-rose-500/20 text-rose-200"
                : "border-noc-border bg-noc-inset text-slate-400 hover:text-slate-200"
            }`}
          >
            <AlertTriangle className="w-3 h-3" />
            Active Only ({activeScenarios.length})
          </button>

          <div className="flex flex-wrap items-center gap-1">
            {["all", ...severitiesPresent].map((sev) => (
              <button
                key={sev}
                type="button"
                onClick={() => setSeverityFilter(sev)}
                className={`rounded-md px-2.5 py-1 text-[11px] font-medium capitalize transition ${
                  severityFilter === sev
                    ? "bg-sky-600 text-white"
                    : "bg-noc-inset border border-noc-border text-slate-400 hover:text-slate-200"
                }`}
              >
                {sev}
              </button>
            ))}
          </div>
        </div>
      </div>

      {/* Scenario Cards */}
      {filtered.length === 0 ? (
        <div className="rounded-xl border border-dashed border-noc-borderStrong bg-noc-surface/60 px-6 py-10 text-center space-y-2">
          <p className="text-sm font-medium text-slate-200">No scenarios match your filters</p>
          <button
            type="button"
            onClick={() => {
              setSearch("");
              setActiveOnly(false);
              setSeverityFilter("all");
            }}
            className="text-xs text-sky-400 hover:underline"
          >
            Clear scenario filters
          </button>
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {filtered.map((sc) => {
            const actions = sc.actions ?? [];
            const hasOids =
              actions.length > 0 || Boolean(sc.trap_oid) || Boolean(sc.recovery_trap_oid);
            const expanded = isOidsExpanded(sc);
            const trapCount = (sc.trap_oid ? 1 : 0) + (sc.recovery_trap_oid ? 1 : 0);

            return (
              <div
                key={sc.id}
                className={`flex flex-col justify-between rounded-xl border p-4 transition-all ${
                  sc.active
                    ? "border-rose-500/60 bg-rose-950/20 shadow-[0_0_24px_-12px_rgba(244,63,94,0.45)]"
                    : "border-noc-border bg-noc-surface hover:border-noc-borderStrong"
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
                      <h4 className="mt-1.5 text-sm font-semibold text-slate-100">{sc.name}</h4>
                    </div>
                    {sc.active && (
                      <span className="inline-flex items-center gap-1 rounded-full bg-rose-500/20 border border-rose-500/35 px-2.5 py-0.5 text-[11px] font-semibold text-rose-300 shrink-0">
                        <AlertTriangle className="w-3 h-3" /> Active
                      </span>
                    )}
                  </div>

                  <p className="mt-2 text-xs leading-relaxed text-slate-400">{sc.description}</p>

                  {hasOids && (
                    <div className="mt-3 rounded-lg border border-noc-border/80 bg-noc-inset overflow-hidden">
                      <button
                        type="button"
                        onClick={() =>
                          setExpandedMap((prev) => ({ ...prev, [sc.id]: !expanded }))
                        }
                        className="w-full flex items-center justify-between px-2.5 py-1.5 text-[10px] font-semibold uppercase tracking-wider text-slate-400 hover:bg-noc-elevated/50 hover:text-slate-200 transition"
                      >
                        <span className="flex items-center gap-1.5">
                          {expanded ? (
                            <ChevronDown className="w-3.5 h-3.5 text-slate-500" />
                          ) : (
                            <ChevronRight className="w-3.5 h-3.5 text-slate-500" />
                          )}
                          OIDs Used
                        </span>
                        <span className="font-mono text-[10px] font-normal normal-case text-slate-500">
                          {actions.length} poll{actions.length === 1 ? "" : "s"}
                          {trapCount > 0 ? ` · ${trapCount} trap${trapCount === 1 ? "" : "s"}` : ""}
                        </span>
                      </button>

                      {expanded && (
                        <div className="border-t border-noc-border/70 px-2.5 py-2 space-y-1.5">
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
                                  <code className="font-mono text-sky-300 break-all">
                                    .{act.oid}
                                  </code>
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
                                    <span
                                      className="text-slate-400 truncate"
                                      title={act.mib ? `${act.mib}::${act.name}` : act.name}
                                    >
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
                                <code className="font-mono text-amber-300 break-all">
                                  .{sc.trap_oid}
                                </code>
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
                  )}
                </div>

                <div className="mt-4 flex items-center justify-between gap-2 pt-3 border-t border-noc-border">
                  <div className="flex items-center gap-1.5 text-[11px] text-slate-500">
                    {sc.trap_template_id ? (
                      <>
                        <Radio className="w-3 h-3 text-amber-400" />
                        <span>
                          {emitTrap ? "Will emit coupled trap" : "Coupled trap muted"}
                        </span>
                      </>
                    ) : (
                      <span>Polling state mutation only</span>
                    )}
                  </div>

                  <div className="flex gap-2">
                    {sc.active ? (
                      <button
                        type="button"
                        disabled={busyId === sc.id}
                        onClick={() => run(sc.id, () => onRecover(sc.id, emitTrap))}
                        className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-emerald-500 transition disabled:opacity-50"
                      >
                        <CheckCircle2 className="w-3.5 h-3.5" />
                        {busyId === sc.id ? "Recovering..." : "Recover"}
                      </button>
                    ) : (
                      <button
                        type="button"
                        disabled={busyId === sc.id}
                        onClick={() => run(sc.id, () => onTrigger(sc.id, emitTrap))}
                        className="inline-flex items-center gap-1.5 rounded-lg bg-rose-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-rose-500 transition disabled:opacity-50"
                      >
                        <Flame className="w-3.5 h-3.5" />
                        {busyId === sc.id ? "Injecting..." : "Inject Fault"}
                      </button>
                    )}
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
};
