import React, { useEffect, useMemo, useState } from "react";
import {
  AlertTriangle,
  BellRing,
  Check,
  CheckCircle2,
  Clock,
  Copy,
  Flame,
  Plus,
  Radio,
  Repeat,
  RotateCcw,
  ShieldAlert,
  Trash2,
  WifiOff,
  Zap,
} from "lucide-react";
import type {
  DeviceChaosConfig,
  DeviceChaosUpdate,
  OidEntry,
  ScenarioDefinition,
  ThresholdOperator,
  ThresholdRule,
  ThresholdRuleUpsertRequest,
  TrapTemplate,
} from "../api/client";

const SEV_BADGE: Record<string, string> = {
  critical: "bg-rose-500/20 text-rose-300 border-rose-500/40",
  major: "bg-amber-500/20 text-amber-300 border-amber-500/40",
  warning: "bg-yellow-500/20 text-yellow-300 border-yellow-500/40",
  info: "bg-sky-500/20 text-sky-300 border-sky-500/40",
};

const OP_LABELS: Record<ThresholdOperator, string> = {
  gt: ">",
  gte: ">=",
  lt: "<",
  lte: "<=",
  eq: "==",
  ne: "!=",
};

const NUMERIC_TYPES = new Set([
  "Integer32",
  "Gauge32",
  "Counter32",
  "Counter64",
  "TimeTicks",
]);

interface Props {
  scenarios: ScenarioDefinition[];
  chaos?: DeviceChaosConfig;
  thresholds: ThresholdRule[];
  oids: OidEntry[];
  traps: TrapTemplate[];
  onTrigger: (
    scenarioId: string,
    opts: { emit_trap: boolean; duration_sec?: number | null; flap_interval_sec?: number | null }
  ) => Promise<void>;
  onRecover: (scenarioId: string, emitTrap: boolean) => Promise<void>;
  onResetAll: () => Promise<void>;
  onUpdateChaos: (payload: DeviceChaosUpdate) => Promise<void>;
  onUpsertThreshold: (payload: ThresholdRuleUpsertRequest) => Promise<void>;
  onDeleteThreshold: (ruleId: string) => Promise<void>;
}

export const ScenarioPanel: React.FC<Props> = ({
  scenarios,
  chaos,
  thresholds,
  oids,
  traps,
  onTrigger,
  onRecover,
  onResetAll,
  onUpdateChaos,
  onUpsertThreshold,
  onDeleteThreshold,
}) => {
  const [emitTrap, setEmitTrap] = useState(true);
  const [durationSec, setDurationSec] = useState<number>(0);
  const [flapIntervalSec, setFlapIntervalSec] = useState<number>(0);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [nowMs, setNowMs] = useState<number>(() => Date.now());

  // Local draft state for network chaos inputs
  const [latencyMs, setLatencyMs] = useState<number>(chaos?.latency_ms ?? 0);
  const [jitterMs, setJitterMs] = useState<number>(chaos?.jitter_ms ?? 0);
  const [lossPct, setLossPct] = useState<number>(chaos?.packet_loss_pct ?? 0);
  const [chaosBusy, setChaosBusy] = useState(false);

  // Add threshold rule form state
  const numericOids = useMemo(
    () => oids.filter((o) => NUMERIC_TYPES.has(o.type)),
    [oids]
  );
  const [showAddRule, setShowAddRule] = useState(false);
  const [ruleName, setRuleName] = useState("");
  const [ruleOid, setRuleOid] = useState("");
  const [ruleOp, setRuleOp] = useState<ThresholdOperator>("gte");
  const [ruleThreshold, setRuleThreshold] = useState("85");
  const [ruleTrapId, setRuleTrapId] = useState("");
  const [ruleRecTrapId, setRuleRecTrapId] = useState("");
  const [ruleCooldown, setRuleCooldown] = useState("30");

  useEffect(() => {
    setLatencyMs(chaos?.latency_ms ?? 0);
    setJitterMs(chaos?.jitter_ms ?? 0);
    setLossPct(chaos?.packet_loss_pct ?? 0);
  }, [chaos?.latency_ms, chaos?.jitter_ms, chaos?.packet_loss_pct]);

  useEffect(() => {
    if (!ruleOid && numericOids.length > 0) {
      setRuleOid(numericOids[0].oid);
    }
  }, [numericOids, ruleOid]);

  useEffect(() => {
    if (!ruleTrapId && traps.length > 0) {
      setRuleTrapId(traps[0].id);
    }
  }, [traps, ruleTrapId]);

  const hasTimers = scenarios.some((s) => Boolean(s.auto_recover_at));
  useEffect(() => {
    if (!hasTimers) return;
    const id = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, [hasTimers]);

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

  const applyChaos = async (patch: DeviceChaosUpdate) => {
    setChaosBusy(true);
    try {
      await onUpdateChaos(patch);
    } finally {
      setChaosBusy(false);
    }
  };

  const handleSaveRule = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!ruleOid || !ruleTrapId) return;
    const matchedOid = numericOids.find((o) => o.oid === ruleOid);
    await onUpsertThreshold({
      name:
        ruleName.trim() ||
        `${matchedOid?.name || ruleOid} ${OP_LABELS[ruleOp]} ${ruleThreshold}`,
      oid: ruleOid,
      operator: ruleOp,
      threshold: Number(ruleThreshold),
      trap_template_id: ruleTrapId,
      recovery_trap_template_id: ruleRecTrapId || null,
      cooldown_sec: Math.max(0, Number(ruleCooldown) || 0),
      enabled: true,
    });
    setRuleName("");
    setShowAddRule(false);
  };

  const chaosActive =
    Boolean(chaos?.blackhole) ||
    (chaos?.latency_ms ?? 0) > 0 ||
    (chaos?.packet_loss_pct ?? 0) > 0;

  return (
    <div className="space-y-5">
      {/* 1. Network Chaos & Timeout Simulation */}
      <div
        className={`rounded-xl border p-4 space-y-3 transition-all ${
          chaos?.blackhole
            ? "border-rose-500/60 bg-rose-950/20"
            : chaosActive
            ? "border-amber-500/50 bg-amber-950/15"
            : "border-[#233047] bg-[#111827]"
        }`}
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Zap className="w-4 h-4 text-amber-400" />
            <h3 className="text-sm font-semibold text-slate-100">
              Network Chaos &amp; SNMP Timeout Simulation
            </h3>
            {chaos?.blackhole ? (
              <span className="inline-flex items-center gap-1 rounded-full bg-rose-500/20 border border-rose-500/40 px-2 py-0.5 text-[10px] font-semibold uppercase text-rose-300">
                <WifiOff className="w-3 h-3" /> Blackhole Active
              </span>
            ) : chaosActive ? (
              <span className="rounded-full bg-amber-500/20 border border-amber-500/40 px-2 py-0.5 text-[10px] font-semibold uppercase text-amber-300">
                Impaired
              </span>
            ) : (
              <span className="rounded-full bg-emerald-500/15 border border-emerald-500/30 px-2 py-0.5 text-[10px] font-medium text-emerald-300">
                Normal
              </span>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-3 text-[11px] font-mono text-slate-400">
            <span>
              Delayed: <strong className="text-amber-300">{chaos?.delayed_packets ?? 0}</strong>
            </span>
            <span>
              Dropped: <strong className="text-rose-300">{chaos?.dropped_packets ?? 0}</strong>
            </span>
            <button
              type="button"
              disabled={chaosBusy}
              onClick={() =>
                applyChaos({
                  latency_ms: 0,
                  jitter_ms: 0,
                  packet_loss_pct: 0,
                  blackhole: false,
                  reset_counters: true,
                })
              }
              className="rounded-md border border-slate-700 bg-slate-800 px-2.5 py-1 font-sans text-xs text-slate-300 hover:bg-slate-700 disabled:opacity-50"
            >
              Clear Impairments
            </button>
          </div>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-4 gap-3 text-xs">
          <div className="rounded-lg border border-[#1d293e] bg-[#0c121e] p-2.5 space-y-1.5">
            <div className="flex items-center justify-between text-slate-400">
              <span>Response Latency</span>
              <span className="font-mono text-sky-300">{latencyMs} ms</span>
            </div>
            <input
              type="range"
              min={0}
              max={5000}
              step={50}
              value={latencyMs}
              onChange={(e) => setLatencyMs(Number(e.target.value))}
              className="w-full accent-sky-400 cursor-pointer"
            />
          </div>

          <div className="rounded-lg border border-[#1d293e] bg-[#0c121e] p-2.5 space-y-1.5">
            <div className="flex items-center justify-between text-slate-400">
              <span>Latency Jitter (±)</span>
              <span className="font-mono text-sky-300">{jitterMs} ms</span>
            </div>
            <input
              type="range"
              min={0}
              max={2000}
              step={25}
              value={jitterMs}
              onChange={(e) => setJitterMs(Number(e.target.value))}
              className="w-full accent-sky-400 cursor-pointer"
            />
          </div>

          <div className="rounded-lg border border-[#1d293e] bg-[#0c121e] p-2.5 space-y-1.5">
            <div className="flex items-center justify-between text-slate-400">
              <span>Packet Loss</span>
              <span className="font-mono text-amber-300">{lossPct}%</span>
            </div>
            <input
              type="range"
              min={0}
              max={100}
              step={5}
              value={lossPct}
              onChange={(e) => setLossPct(Number(e.target.value))}
              className="w-full accent-amber-400 cursor-pointer"
            />
          </div>

          <div className="flex flex-col justify-between gap-2 rounded-lg border border-[#1d293e] bg-[#0c121e] p-2.5">
            <button
              type="button"
              disabled={chaosBusy}
              onClick={() =>
                applyChaos({
                  latency_ms: latencyMs,
                  jitter_ms: jitterMs,
                  packet_loss_pct: lossPct,
                })
              }
              className="w-full rounded-md bg-sky-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-sky-500 disabled:opacity-50"
            >
              Apply Latency / Loss
            </button>
            <button
              type="button"
              disabled={chaosBusy}
              onClick={() => applyChaos({ blackhole: !chaos?.blackhole })}
              className={`w-full flex items-center justify-center gap-1.5 rounded-md border px-3 py-1.5 text-xs font-semibold transition disabled:opacity-50 ${
                chaos?.blackhole
                  ? "bg-emerald-600 border-emerald-500 text-white hover:bg-emerald-500"
                  : "bg-rose-600/20 border-rose-500/50 text-rose-300 hover:bg-rose-600 hover:text-white"
              }`}
            >
              <WifiOff className="w-3.5 h-3.5" />
              {chaos?.blackhole ? "Disable Blackhole" : "Blackhole (Timeout)"}
            </button>
          </div>
        </div>
      </div>

      {/* 2. Fault Scenario Execution Toolbar (Traps, Auto-Recover, Flap Mode) */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[#233047] bg-[#111827] px-4 py-3">
        <div className="flex flex-wrap items-center gap-4 text-xs">
          <label className="flex items-center gap-2 text-sm text-slate-300 cursor-pointer">
            <input
              type="checkbox"
              checked={emitTrap}
              onChange={(e) => setEmitTrap(e.target.checked)}
              className="rounded border-slate-600 bg-slate-800 text-sky-500"
            />
            <Radio className="w-4 h-4 text-amber-400" />
            Emit coupled SNMP Trap(s)
          </label>

          <label className="flex items-center gap-1.5 text-slate-300">
            <Clock className="w-3.5 h-3.5 text-sky-400" />
            <span>Auto-recover:</span>
            <select
              value={durationSec}
              onChange={(e) => setDurationSec(Number(e.target.value))}
              className="rounded-md border border-[#2a3954] bg-[#0c121e] px-2 py-1 text-xs text-slate-100"
            >
              <option value={0}>Manual</option>
              <option value={15}>15 sec</option>
              <option value={30}>30 sec</option>
              <option value={60}>1 min</option>
              <option value={120}>2 min</option>
              <option value={300}>5 min</option>
            </select>
          </label>

          <label className="flex items-center gap-1.5 text-slate-300">
            <Repeat className="w-3.5 h-3.5 text-amber-400" />
            <span>Flap interval:</span>
            <select
              value={flapIntervalSec}
              onChange={(e) => setFlapIntervalSec(Number(e.target.value))}
              className="rounded-md border border-[#2a3954] bg-[#0c121e] px-2 py-1 text-xs text-slate-100"
            >
              <option value={0}>Off</option>
              <option value={5}>Every 5s</option>
              <option value={10}>Every 10s</option>
              <option value={15}>Every 15s</option>
              <option value={30}>Every 30s</option>
              <option value={60}>Every 60s</option>
            </select>
          </label>
        </div>

        <button
          onClick={() => run("__reset", onResetAll)}
          disabled={busyId !== null}
          className="flex items-center gap-1.5 rounded-lg border border-slate-600 bg-slate-800 px-3 py-1.5 text-xs font-medium text-slate-200 hover:bg-slate-700 disabled:opacity-50"
        >
          <RotateCcw className="w-3.5 h-3.5" />
          Reset All OIDs to Baseline
        </button>
      </div>

      {/* 3. Fault Scenario Cards */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        {scenarios.map((sc) => {
          const actions = sc.actions ?? [];
          const hasOids =
            actions.length > 0 || Boolean(sc.trap_oid) || Boolean(sc.recovery_trap_oid);
          const isRunning = sc.active || Boolean(sc.flapping);
          const remainingSec = sc.auto_recover_at
            ? Math.max(0, Math.ceil((new Date(sc.auto_recover_at).getTime() - nowMs) / 1000))
            : null;

          return (
            <div
              key={sc.id}
              className={`flex flex-col justify-between rounded-xl border p-4 transition-all ${
                isRunning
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

                  <div className="flex flex-col items-end gap-1 shrink-0">
                    {sc.flapping ? (
                      <span className="flex items-center gap-1 rounded-full bg-amber-500/20 border border-amber-500/40 px-2.5 py-0.5 text-[11px] font-medium text-amber-300">
                        <Repeat className="w-3 h-3 animate-spin" />
                        Flap {sc.flap_interval_sec}s · #{sc.flap_count ?? 0}
                      </span>
                    ) : sc.active ? (
                      <span className="flex items-center gap-1 rounded-full bg-rose-500/20 px-2.5 py-0.5 text-xs font-medium text-rose-300">
                        <AlertTriangle className="w-3.5 h-3.5" /> Active
                      </span>
                    ) : null}

                    {remainingSec !== null && (
                      <span className="flex items-center gap-1 rounded-full bg-sky-500/15 border border-sky-500/30 px-2 py-0.5 font-mono text-[10px] text-sky-300">
                        <Clock className="w-3 h-3" /> {remainingSec}s left
                      </span>
                    )}
                  </div>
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
                    <span>
                      Trap: <code className="text-amber-300">{sc.trap_template_id}</code>
                    </span>
                  ) : (
                    <span>Polling state mutation only</span>
                  )}
                </div>

                <div className="flex gap-2">
                  {isRunning ? (
                    <button
                      disabled={busyId === sc.id}
                      onClick={() => run(sc.id, () => onRecover(sc.id, emitTrap))}
                      className="flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-emerald-500 disabled:opacity-50"
                    >
                      <CheckCircle2 className="w-3.5 h-3.5" />
                      {sc.flapping ? "Stop & Recover" : "Recover"}
                    </button>
                  ) : (
                    <button
                      disabled={busyId === sc.id}
                      onClick={() =>
                        run(sc.id, () =>
                          onTrigger(sc.id, {
                            emit_trap: emitTrap,
                            duration_sec: durationSec > 0 ? durationSec : null,
                            flap_interval_sec: flapIntervalSec > 0 ? flapIntervalSec : null,
                          })
                        )
                      }
                      className="flex items-center gap-1.5 rounded-lg bg-rose-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-rose-500 disabled:opacity-50"
                    >
                      {flapIntervalSec > 0 ? (
                        <>
                          <Repeat className="w-3.5 h-3.5" /> Start Flap
                        </>
                      ) : (
                        <>
                          <Flame className="w-3.5 h-3.5" /> Inject Fault
                        </>
                      )}
                    </button>
                  )}
                </div>
              </div>
            </div>
          );
        })}
      </div>

      {/* 4. Threshold-Triggered Traps */}
      <div className="rounded-xl border border-[#233047] bg-[#111827] p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="text-sm font-semibold text-slate-100 flex items-center gap-2">
              <BellRing className="w-4 h-4 text-sky-400" />
              Threshold-Triggered Traps ({thresholds.length})
            </h3>
            <p className="text-xs text-slate-400">
              Automatically emits SNMP traps when a Quick Control slider, OID edit, or dynamic telemetry value crosses a threshold.
            </p>
          </div>
          <button
            type="button"
            onClick={() => setShowAddRule((v) => !v)}
            className="flex items-center gap-1.5 rounded-lg bg-sky-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-sky-500"
          >
            <Plus className="w-3.5 h-3.5" /> Add Threshold Rule
          </button>
        </div>

        {showAddRule && (
          <form
            onSubmit={handleSaveRule}
            className="grid grid-cols-1 md:grid-cols-12 gap-2 rounded-lg border border-sky-500/40 bg-[#0c121e] p-3 text-xs"
          >
            <input
              value={ruleName}
              onChange={(e) => setRuleName(e.target.value)}
              placeholder="Rule name (optional)"
              className="md:col-span-3 rounded border border-[#2a3954] bg-[#111827] px-2.5 py-1.5 text-slate-100"
            />
            <select
              value={ruleOid}
              onChange={(e) => setRuleOid(e.target.value)}
              className="md:col-span-3 rounded border border-[#2a3954] bg-[#111827] px-2 py-1.5 font-mono text-slate-100"
            >
              {numericOids.map((o) => (
                <option key={o.oid} value={o.oid}>
                  {o.name} (.{o.oid})
                </option>
              ))}
            </select>
            <select
              value={ruleOp}
              onChange={(e) => setRuleOp(e.target.value as ThresholdOperator)}
              className="md:col-span-1 rounded border border-[#2a3954] bg-[#111827] px-2 py-1.5 font-mono text-slate-100"
            >
              {(Object.keys(OP_LABELS) as ThresholdOperator[]).map((op) => (
                <option key={op} value={op}>
                  {OP_LABELS[op]}
                </option>
              ))}
            </select>
            <input
              type="number"
              step="any"
              required
              value={ruleThreshold}
              onChange={(e) => setRuleThreshold(e.target.value)}
              placeholder="Threshold"
              className="md:col-span-1 rounded border border-[#2a3954] bg-[#111827] px-2 py-1.5 font-mono text-slate-100"
            />
            <select
              value={ruleTrapId}
              onChange={(e) => setRuleTrapId(e.target.value)}
              className="md:col-span-2 rounded border border-[#2a3954] bg-[#111827] px-2 py-1.5 text-slate-100"
            >
              {traps.map((t) => (
                <option key={t.id} value={t.id}>
                  Trap: {t.id}
                </option>
              ))}
            </select>
            <select
              value={ruleRecTrapId}
              onChange={(e) => setRuleRecTrapId(e.target.value)}
              className="md:col-span-1 rounded border border-[#2a3954] bg-[#111827] px-2 py-1.5 text-slate-100"
              title="Optional Recovery Trap"
            >
              <option value="">No Recv</option>
              {traps.map((t) => (
                <option key={t.id} value={t.id}>
                  Recv: {t.id}
                </option>
              ))}
            </select>
            <div className="md:col-span-1 flex gap-1">
              <input
                type="number"
                min={0}
                value={ruleCooldown}
                onChange={(e) => setRuleCooldown(e.target.value)}
                title="Cooldown seconds"
                placeholder="CD(s)"
                className="w-14 rounded border border-[#2a3954] bg-[#111827] px-1.5 py-1.5 font-mono text-slate-100"
              />
              <button
                type="submit"
                className="flex-1 rounded bg-emerald-600 px-2 py-1.5 font-semibold text-white hover:bg-emerald-500"
              >
                Save
              </button>
            </div>
          </form>
        )}

        {thresholds.length === 0 ? (
          <div className="rounded-lg border border-[#1d293e] bg-[#0c121e] py-5 text-center text-xs text-slate-500">
            No threshold rules configured for this device. Click &quot;Add Threshold Rule&quot; to auto-fire traps on metric breaches.
          </div>
        ) : (
          <div className="space-y-2">
            {thresholds.map((rule) => (
              <div
                key={rule.id}
                className={`flex flex-wrap items-center justify-between gap-3 rounded-lg border px-3 py-2.5 text-xs ${
                  rule.breached
                    ? "border-rose-500/50 bg-rose-950/20"
                    : "border-[#1d293e] bg-[#0c121e]"
                }`}
              >
                <div className="flex items-start gap-2.5 min-w-0">
                  <input
                    type="checkbox"
                    checked={rule.enabled}
                    onChange={(e) =>
                      onUpsertThreshold({
                        id: rule.id,
                        name: rule.name,
                        oid: rule.oid,
                        operator: rule.operator,
                        threshold: rule.threshold,
                        trap_template_id: rule.trap_template_id,
                        recovery_trap_template_id: rule.recovery_trap_template_id,
                        cooldown_sec: rule.cooldown_sec,
                        enabled: e.target.checked,
                      })
                    }
                    className="mt-1 rounded border-slate-600 bg-slate-800 text-sky-500"
                    title="Enable / disable rule"
                  />
                  <div className="min-w-0 space-y-0.5">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-semibold text-slate-100">{rule.name}</span>
                      {rule.breached ? (
                        <span className="inline-flex items-center gap-1 rounded bg-rose-500/20 border border-rose-500/40 px-1.5 py-0.5 text-[10px] font-semibold text-rose-300">
                          <ShieldAlert className="w-3 h-3" /> BREACHED
                        </span>
                      ) : (
                        <span className="rounded bg-emerald-500/15 px-1.5 py-0.5 text-[10px] font-medium text-emerald-300">
                          OK
                        </span>
                      )}
                      {!rule.enabled && (
                        <span className="rounded bg-slate-800 px-1.5 py-0.5 text-[10px] text-slate-400">
                          Disabled
                        </span>
                      )}
                    </div>
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 font-mono text-[11px] text-slate-400">
                      <span className="text-sky-300">
                        {rule.oid_name ? `${rule.oid_name} ` : ""}.{rule.oid}
                      </span>
                      <span className="text-slate-200 font-semibold">
                        {OP_LABELS[rule.operator]} {rule.threshold.toLocaleString()}
                      </span>
                      {rule.last_value != null && (
                        <span>
                          (live:{" "}
                          <strong className={rule.breached ? "text-rose-300" : "text-emerald-300"}>
                            {rule.last_value.toLocaleString()}
                          </strong>
                          )
                        </span>
                      )}
                      <span>
                        → Trap: <code className="text-amber-300">{rule.trap_template_id}</code>
                        {rule.trap_oid ? ` (.${rule.trap_oid})` : ""}
                      </span>
                      {rule.recovery_trap_template_id && (
                        <span>
                          · Recv:{" "}
                          <code className="text-emerald-300">{rule.recovery_trap_template_id}</code>
                        </span>
                      )}
                    </div>
                  </div>
                </div>

                <div className="flex items-center gap-3 shrink-0 text-[11px] text-slate-400">
                  <span className="font-mono">
                    Fired: <strong className="text-slate-200">{rule.trigger_count}</strong>
                  </span>
                  <span className="font-mono text-slate-500">CD: {rule.cooldown_sec}s</span>
                  <button
                    type="button"
                    onClick={() => onDeleteThreshold(rule.id)}
                    title="Delete threshold rule"
                    className="rounded p-1 text-slate-500 hover:bg-slate-800 hover:text-rose-400"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
};
