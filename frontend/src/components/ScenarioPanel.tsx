import React, { useEffect, useMemo, useState } from "react";
import {
  AlertTriangle,
  BellRing,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Clock,
  Copy,
  Flame,
  Plus,
  Radio,
  Repeat,
  RotateCcw,
  Search,
  ShieldAlert,
  Trash2,
  WifiOff,
  X,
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
import { copyToClipboard } from "../utils/snmpCli";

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

  // Filters & OID disclosure state
  const [search, setSearch] = useState("");
  const [activeOnly, setActiveOnly] = useState(false);
  const [severityFilter, setSeverityFilter] = useState<string>("all");
  const [expandedMap, setExpandedMap] = useState<Record<string, boolean>>({});

  // Local draft state for network chaos inputs (collapsed when inactive to keep fault triggers above the fold)
  const [latencyMs, setLatencyMs] = useState<number>(chaos?.latency_ms ?? 0);
  const [jitterMs, setJitterMs] = useState<number>(chaos?.jitter_ms ?? 0);
  const [lossPct, setLossPct] = useState<number>(chaos?.packet_loss_pct ?? 0);
  const [chaosBusy, setChaosBusy] = useState(false);
  const [chaosExpanded, setChaosExpanded] = useState<boolean>(
    () =>
      Boolean(chaos?.blackhole) ||
      (chaos?.latency_ms ?? 0) > 0 ||
      (chaos?.jitter_ms ?? 0) > 0 ||
      (chaos?.packet_loss_pct ?? 0) > 0
  );

  // Add threshold rule form state
  const numericOids = useMemo(() => oids.filter((o) => NUMERIC_TYPES.has(o.type)), [oids]);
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

  const activeScenarios = useMemo(
    () => scenarios.filter((s) => s.active || Boolean(s.flapping)),
    [scenarios]
  );

  const severitiesPresent = useMemo(() => {
    const order = ["critical", "major", "warning", "info"];
    const present = new Set(scenarios.map((s) => s.severity));
    return order.filter((sev) => present.has(sev as ScenarioDefinition["severity"]));
  }, [scenarios]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return [...scenarios]
      .filter((sc) => {
        const running = sc.active || Boolean(sc.flapping);
        if (activeOnly && !running) return false;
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
      .sort((a, b) => Number(b.active || Boolean(b.flapping)) - Number(a.active || Boolean(a.flapping)));
  }, [scenarios, search, activeOnly, severityFilter]);

  const run = async (id: string, fn: () => Promise<void>) => {
    setBusyId(id);
    try {
      await fn();
    } catch (err) {
      // eslint-disable-next-line no-console
      console.error(`Scenario action '${id}' failed:`, err);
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

  const chaosActive =
    Boolean(chaos?.blackhole) ||
    (chaos?.latency_ms ?? 0) > 0 ||
    (chaos?.jitter_ms ?? 0) > 0 ||
    (chaos?.packet_loss_pct ?? 0) > 0;

  const chaosDirty =
    latencyMs !== (chaos?.latency_ms ?? 0) ||
    jitterMs !== (chaos?.jitter_ms ?? 0) ||
    lossPct !== (chaos?.packet_loss_pct ?? 0);

  const canClearChaos = chaosActive || chaosDirty;
  const showChaosControls = chaosExpanded || chaosActive || chaosDirty;

  return (
    <div className="space-y-3">
      {/* 1. Network Chaos & Timeout Simulation (collapsible when normal) */}
      <div
        className={`rounded-xl px-4 py-2.5 space-y-2.5 transition-all ${
          chaos?.blackhole
            ? "border border-amber-500/60 bg-amber-950/20"
            : chaosActive
            ? "border border-amber-500/50 bg-amber-950/15"
            : "bg-noc-surface"
        }`}
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <button
            type="button"
            onClick={() => setChaosExpanded((v) => !v)}
            className="flex items-center gap-2 text-left hover:opacity-90 transition"
          >
            {showChaosControls ? (
              <ChevronDown className="w-4 h-4 text-slate-400 shrink-0" />
            ) : (
              <ChevronRight className="w-4 h-4 text-slate-400 shrink-0" />
            )}
            <Zap className="w-4 h-4 text-amber-400 shrink-0" />
            <h3 className="text-sm font-semibold text-slate-100">
              Network Chaos &amp; Timeout Simulation
            </h3>
            {chaos?.blackhole ? (
              <span className="inline-flex items-center gap-1 rounded-full bg-amber-500/20 border border-amber-500/40 px-2 py-0.5 text-[10px] font-semibold uppercase text-amber-300">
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
            <span
              title="Latency, packet loss, and blackhole reset automatically when the simulator restarts so you never leave stale impairments enabled."
              className="rounded-full bg-slate-800/80 border border-noc-border px-2 py-0.5 text-[10px] font-medium text-slate-400"
            >
              Session only
            </span>
          </button>

          <div className="flex flex-wrap items-center gap-3 text-[11px] font-mono tabular-nums text-slate-400">
            <span>
              Delayed: <strong className="text-amber-300">{chaos?.delayed_packets ?? 0}</strong>
            </span>
            <span>
              Dropped: <strong className="text-amber-300">{chaos?.dropped_packets ?? 0}</strong>
            </span>
            {canClearChaos ? (
              <button
                type="button"
                disabled={chaosBusy}
                onClick={() => {
                  setLatencyMs(0);
                  setJitterMs(0);
                  setLossPct(0);
                  if (chaosActive) {
                    applyChaos({
                      latency_ms: 0,
                      jitter_ms: 0,
                      packet_loss_pct: 0,
                      blackhole: false,
                      reset_counters: true,
                    });
                  }
                }}
                className="rounded-lg border border-noc-borderStrong bg-noc-inset px-2.5 py-1 font-sans text-xs text-slate-300 hover:bg-noc-elevated hover:text-white transition disabled:opacity-40 disabled:cursor-not-allowed"
              >
                Clear Impairments
              </button>
            ) : (
              <button
                type="button"
                onClick={() => setChaosExpanded((v) => !v)}
                className="rounded-lg border border-noc-borderStrong bg-noc-inset px-2.5 py-1 font-sans text-xs text-slate-300 hover:bg-noc-elevated hover:text-white transition"
              >
                {showChaosControls ? "Hide" : "Configure"}
              </button>
            )}
          </div>
        </div>

        {showChaosControls && (
        <div className="grid grid-cols-1 md:grid-cols-4 gap-3 text-xs pt-1">
          <div className="rounded-lg bg-noc-elevated p-2.5 space-y-1.5">
            <div className="flex items-center justify-between text-slate-400">
              <span>Response Latency</span>
              <span className="font-mono tabular-nums text-slate-200">{latencyMs} ms</span>
            </div>
            <input
              type="range"
              aria-label="Response Latency"
              min={0}
              max={5000}
              step={50}
              value={latencyMs}
              onChange={(e) => setLatencyMs(Number(e.target.value))}
              className="w-full accent-sky-400 cursor-pointer"
            />
            <div className="flex justify-between font-mono text-[10px] text-slate-500 tabular-nums">
              <span>0 ms</span>
              <span>5000 ms</span>
            </div>
          </div>

          <div className="rounded-lg bg-noc-elevated p-2.5 space-y-1.5">
            <div className="flex items-center justify-between text-slate-400">
              <span>Latency Jitter (±)</span>
              <span className="font-mono tabular-nums text-slate-200">{jitterMs} ms</span>
            </div>
            <input
              type="range"
              aria-label="Latency Jitter"
              min={0}
              max={2000}
              step={25}
              value={jitterMs}
              onChange={(e) => setJitterMs(Number(e.target.value))}
              className="w-full accent-sky-400 cursor-pointer"
            />
            <div className="flex justify-between font-mono text-[10px] text-slate-500 tabular-nums">
              <span>0 ms</span>
              <span>2000 ms</span>
            </div>
          </div>

          <div className="rounded-lg bg-noc-elevated p-2.5 space-y-1.5">
            <div className="flex items-center justify-between text-slate-400">
              <span>Packet Loss</span>
              <span className="font-mono tabular-nums text-amber-300">{lossPct}%</span>
            </div>
            <input
              type="range"
              aria-label="Packet Loss"
              min={0}
              max={100}
              step={5}
              value={lossPct}
              onChange={(e) => setLossPct(Number(e.target.value))}
              className="w-full accent-amber-400 cursor-pointer"
            />
            <div className="flex justify-between font-mono text-[10px] text-slate-500 tabular-nums">
              <span>0%</span>
              <span>100%</span>
            </div>
          </div>

          <div className="flex flex-col justify-between gap-2 rounded-lg bg-noc-elevated p-2.5">
            <div className="flex items-center gap-2">
              {chaosDirty && (
                <span className="shrink-0 inline-flex items-center gap-1 rounded-full border border-amber-500/45 bg-amber-500/15 px-2 py-0.5 text-[10px] font-semibold text-amber-300">
                  Unsaved changes
                </span>
              )}
              <button
                type="button"
                disabled={chaosBusy || !chaosDirty}
                onClick={() =>
                  applyChaos({
                    latency_ms: latencyMs,
                    jitter_ms: jitterMs,
                    packet_loss_pct: lossPct,
                  })
                }
                className="flex-1 rounded-lg bg-sky-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-sky-500 transition disabled:opacity-40 disabled:cursor-not-allowed"
              >
                Apply Latency / Loss
              </button>
            </div>
            <button
              type="button"
              disabled={chaosBusy}
              onClick={() => applyChaos({ blackhole: !chaos?.blackhole })}
              className={`w-full flex items-center justify-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-semibold transition disabled:opacity-50 ${
                chaos?.blackhole
                  ? "bg-emerald-600 border-emerald-500 text-white hover:bg-emerald-500"
                  : "bg-amber-600/20 border-amber-500/50 text-amber-200 hover:bg-amber-600 hover:text-white"
              }`}
            >
              <WifiOff className="w-3.5 h-3.5" />
              {chaos?.blackhole ? "Disable Blackhole" : "Blackhole (Timeout)"}
            </button>
          </div>
        </div>
        )}
      </div>

      {/* 2. Active Faults Summary Banner */}
      {activeScenarios.length > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-amber-500/45 bg-amber-950/25 px-4 py-3">
          <div className="flex items-center gap-2.5 text-xs">
            <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0" />
            <div>
              <span className="font-semibold text-amber-200">
                {activeScenarios.length} active fault scenario
                {activeScenarios.length === 1 ? "" : "s"} running:
              </span>{" "}
              <span className="text-amber-300/90">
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

      {/* 3. Execution Options & Scenario Filter Toolbar */}
      <div className="rounded-xl bg-noc-surface p-2.5 space-y-2">
        <div className="flex flex-col xl:flex-row xl:items-center xl:justify-between gap-2">
          {/* Left-hand Trigger Settings zone */}
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 rounded-lg bg-noc-elevated px-2.5 py-1.5 text-xs">
            <span className="text-[10px] font-semibold uppercase tracking-wider text-slate-500">
              Trigger Settings
            </span>
            <label className="flex items-center gap-2 text-slate-300 cursor-pointer select-none">
              <input
                type="checkbox"
                checked={emitTrap}
                onChange={(e) => setEmitTrap(e.target.checked)}
                className="rounded border-noc-borderStrong bg-noc-inset text-sky-500"
              />
              <Radio className="w-3.5 h-3.5 text-amber-400" />
              Emit coupled SNMP Trap(s)
            </label>

            <label className="flex items-center gap-1.5 text-slate-300">
              <Clock className="w-3.5 h-3.5 text-slate-400" />
              <span>Auto-recover:</span>
              <select
                value={durationSec}
                onChange={(e) => setDurationSec(Number(e.target.value))}
                className="rounded-lg border border-noc-borderStrong bg-noc-inset px-2 py-1 text-xs text-slate-100"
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
                className="rounded-lg border border-noc-borderStrong bg-noc-inset px-2 py-1 text-xs text-slate-100"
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

          {/* Right-aligned Table/State Actions zone */}
          <div className="flex flex-wrap items-center justify-end gap-2 xl:pl-4 xl:border-l xl:border-noc-border/70">
            <button
              type="button"
              onClick={() => toggleAllOids(anyCollapsed)}
              className="rounded-lg border border-noc-borderStrong bg-noc-elevated px-2.5 py-1.5 text-xs font-medium text-slate-300 hover:bg-noc-inset hover:text-white transition"
            >
              {anyCollapsed ? "Expand All OIDs" : "Collapse All OIDs"}
            </button>
            <button
              type="button"
              onClick={() => run("__reset", onResetAll)}
              disabled={busyId !== null}
              className="inline-flex items-center gap-1.5 rounded-lg border border-noc-borderStrong bg-noc-elevated px-3 py-1.5 text-xs font-medium text-slate-200 hover:bg-noc-inset hover:text-white transition disabled:opacity-50"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              Reset All OIDs to Baseline
            </button>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2.5 pt-2 border-t border-noc-border/60 text-xs">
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
                ? "border-amber-500/50 bg-amber-500/20 text-amber-200"
                : "border-transparent bg-noc-elevated text-slate-400 hover:text-slate-200"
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
                className={`rounded-md border px-2.5 py-1 text-[11px] font-medium capitalize transition ${
                  severityFilter === sev
                    ? "border-sky-400/50 bg-sky-600 text-white"
                    : "border-transparent bg-noc-elevated text-slate-400 hover:text-slate-200"
                }`}
              >
                {sev}
              </button>
            ))}
          </div>
        </div>
      </div>

      {/* 4. Fault Scenario Cards */}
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
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4 items-start">
          {filtered.map((sc) => {
            const actions = sc.actions ?? [];
            const hasOids =
              actions.length > 0 || Boolean(sc.trap_oid) || Boolean(sc.recovery_trap_oid);
            const isRunning = sc.active || Boolean(sc.flapping);
            const remainingSec = sc.auto_recover_at
              ? Math.max(0, Math.ceil((new Date(sc.auto_recover_at).getTime() - nowMs) / 1000))
              : null;
            const expanded = isOidsExpanded(sc);
            const trapSummary =
              sc.trap_oid && sc.recovery_trap_oid
                ? "1 on fault + 1 on recovery"
                : sc.trap_oid
                ? "1 trap on fault"
                : sc.recovery_trap_oid
                ? "1 trap on recovery"
                : "";

            return (
              <div
                key={sc.id}
                className={`flex flex-col rounded-xl p-3.5 transition-all ${
                  isRunning
                    ? "border border-amber-500/60 bg-amber-950/20 shadow-[0_0_24px_-12px_rgba(245,158,11,0.45)]"
                    : "bg-noc-surface"
                }`}
              >
                <div>
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span
                          className={`rounded border px-2 py-0.5 text-[10px] font-semibold uppercase ${
                            SEV_BADGE[sc.severity] || SEV_BADGE.info
                          }`}
                        >
                          {sc.severity}
                        </span>
                        <span className="text-xs text-slate-400">{sc.category}</span>
                        {sc.flapping ? (
                          <span className="inline-flex items-center gap-1 rounded-full bg-amber-500/20 border border-amber-500/40 px-2 py-0.5 text-[10px] font-medium text-amber-300 font-mono tabular-nums">
                            <Repeat className="w-2.5 h-2.5 animate-spin" />
                            Flap {sc.flap_interval_sec}s · #{sc.flap_count ?? 0}
                          </span>
                        ) : sc.active ? (
                          <span className="inline-flex items-center gap-1 rounded-full bg-amber-500/20 border border-amber-500/35 px-2 py-0.5 text-[10px] font-semibold text-amber-300">
                            <AlertTriangle className="w-2.5 h-2.5" /> Active
                          </span>
                        ) : null}
                        {remainingSec !== null && (
                          <span className="inline-flex items-center gap-1 rounded-full bg-sky-500/15 border border-sky-500/30 px-2 py-0.5 font-mono text-[10px] tabular-nums text-sky-300">
                            <Clock className="w-2.5 h-2.5" /> {remainingSec}s left
                          </span>
                        )}
                      </div>
                      <h4 className="mt-1 text-sm font-semibold text-slate-100">{sc.name}</h4>
                    </div>

                    <div className="shrink-0">
                      {isRunning ? (
                        <button
                          type="button"
                          disabled={busyId === sc.id}
                          onClick={() => run(sc.id, () => onRecover(sc.id, emitTrap))}
                          className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-emerald-500 transition disabled:opacity-50"
                        >
                          <CheckCircle2 className="w-3.5 h-3.5" />
                          {sc.flapping ? "Stop & Recover" : "Recover"}
                        </button>
                      ) : (
                        <button
                          type="button"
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
                          className="inline-flex items-center gap-1.5 rounded-lg bg-amber-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-amber-500 transition disabled:opacity-50"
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

                  <p className="mt-1.5 text-xs leading-relaxed text-slate-400">{sc.description}</p>

                  {sc.trap_template_id && (
                    <div className="mt-1.5 flex items-center gap-1.5 text-[11px] text-slate-500">
                      <Radio className="w-3 h-3 text-amber-400" />
                      <span>
                        {emitTrap ? "Will emit coupled trap" : "Coupled trap muted"}
                      </span>
                    </div>
                  )}

                  {hasOids && (
                    <div className="mt-2.5 rounded-lg bg-noc-elevated overflow-hidden">
                      <button
                        type="button"
                        onClick={() =>
                          setExpandedMap((prev) => ({ ...prev, [sc.id]: !expanded }))
                        }
                        className="w-full flex items-center justify-between px-2.5 py-1.5 text-[10px] font-semibold uppercase tracking-wider text-slate-400 hover:bg-white/[0.03] hover:text-slate-200 transition"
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
                          {trapSummary ? ` · ${trapSummary}` : ""}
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
                                  <span className="shrink-0 rounded bg-noc-surface border border-noc-borderStrong px-1.5 py-0.5 text-[9px] font-semibold uppercase text-slate-300">
                                    POLL
                                  </span>
                                  <code className="font-mono text-slate-200 break-all">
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
                                  className="font-mono text-amber-300 max-w-[180px] truncate"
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
              </div>
            );
          })}
        </div>
      )}

      {/* 5. Threshold-Triggered Traps */}
      <div className="rounded-xl bg-noc-surface p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="text-sm font-semibold text-slate-100 flex items-center gap-2">
              <BellRing className="w-4 h-4 text-slate-400" />
              Threshold-Triggered Traps ({thresholds.length})
            </h3>
            <p className="text-xs text-slate-400">
              Automatically emits SNMP traps when a Quick Control slider, OID edit, or dynamic telemetry value crosses a threshold. Rules persist across restarts.
            </p>
          </div>
          <button
            type="button"
            onClick={() => setShowAddRule((v) => !v)}
            className="inline-flex items-center gap-1.5 rounded-lg bg-sky-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-sky-500 transition"
          >
            {showAddRule ? <X className="w-3.5 h-3.5" /> : <Plus className="w-3.5 h-3.5" />}
            {showAddRule ? "Close" : "Add Threshold Rule"}
          </button>
        </div>

        {showAddRule && (
          <form
            onSubmit={handleSaveRule}
            className="grid grid-cols-1 md:grid-cols-12 gap-2 rounded-lg bg-noc-elevated p-3 text-xs"
          >
            <input
              value={ruleName}
              onChange={(e) => setRuleName(e.target.value)}
              placeholder="Rule name (optional)"
              className="md:col-span-3 rounded-lg border border-noc-borderStrong bg-noc-inset px-2.5 py-1.5 text-slate-100"
            />
            <select
              value={ruleOid}
              onChange={(e) => setRuleOid(e.target.value)}
              className="md:col-span-3 rounded-lg border border-noc-borderStrong bg-noc-inset px-2.5 py-1.5 font-mono text-slate-100"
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
              className="md:col-span-1 rounded-lg border border-noc-borderStrong bg-noc-inset px-2 py-1.5 font-mono text-slate-100"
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
              className="md:col-span-1 rounded-lg border border-noc-borderStrong bg-noc-inset px-2 py-1.5 font-mono text-slate-100"
            />
            <select
              value={ruleTrapId}
              onChange={(e) => setRuleTrapId(e.target.value)}
              className="md:col-span-2 rounded-lg border border-noc-borderStrong bg-noc-inset px-2 py-1.5 text-slate-100"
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
              className="md:col-span-1 rounded-lg border border-noc-borderStrong bg-noc-inset px-2 py-1.5 text-slate-100"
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
                className="w-14 rounded-lg border border-noc-borderStrong bg-noc-inset px-1.5 py-1.5 font-mono text-slate-100"
              />
              <button
                type="submit"
                className="flex-1 rounded-lg bg-emerald-600 px-2 py-1.5 font-semibold text-white hover:bg-emerald-500"
              >
                Save
              </button>
            </div>
          </form>
        )}

        {thresholds.length === 0 ? (
          <div className="rounded-lg bg-noc-elevated py-5 text-center text-xs text-slate-500">
            No threshold rules configured for this device. Click &quot;Add Threshold Rule&quot; to auto-fire traps on metric breaches.
          </div>
        ) : (
          <div className="space-y-2">
            {thresholds.map((rule) => (
              <div
                key={rule.id}
                className={`flex flex-wrap items-center justify-between gap-3 rounded-lg px-3 py-2.5 text-xs ${
                  rule.breached
                    ? "border border-amber-500/50 bg-amber-950/20"
                    : "bg-noc-elevated"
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
                        <span className="inline-flex items-center gap-1 rounded bg-amber-500/20 border border-amber-500/40 px-1.5 py-0.5 text-[10px] font-semibold text-amber-300">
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
                      <span className="text-slate-200">
                        {rule.oid_name ? `${rule.oid_name} ` : ""}.{rule.oid}
                      </span>
                      <span className="text-slate-200 font-semibold">
                        {OP_LABELS[rule.operator]} {rule.threshold.toLocaleString()}
                      </span>
                      {rule.last_value != null && (
                        <span>
                          (live:{" "}
                          <strong className={rule.breached ? "text-amber-300" : "text-emerald-300"}>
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

                <div className="flex items-center gap-2 shrink-0 text-[11px] font-mono text-slate-400">
                  <span title="Total trap triggers">
                    fires: <strong className="text-slate-200">{rule.trigger_count}</strong>
                  </span>
                  <span title="Cooldown seconds">cd: {rule.cooldown_sec}s</span>
                  <button
                    type="button"
                    onClick={() => onDeleteThreshold(rule.id)}
                    title="Delete threshold rule"
                    className="rounded p-1 text-slate-500 hover:bg-rose-500/10 hover:text-rose-400 transition"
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
