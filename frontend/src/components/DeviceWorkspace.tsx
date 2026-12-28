import React from "react";
import {
  Flame,
  Info,
  KeyRound,
  ListTree,
  Sliders,
} from "lucide-react";
import type {
  DeviceChaosUpdate,
  DeviceDetail,
  DeviceSummary,
  OidEntry,
  ScenarioDefinition,
  SelfPollResponse,
  SnmpV2Config,
  SnmpV3User,
  ThresholdRule,
  ThresholdRuleUpsertRequest,
  TrapTemplate,
} from "../api/client";
import { DeviceHeader } from "./DeviceHeader";
import { QuickControls } from "./QuickControls";
import { ScenarioPanel } from "./ScenarioPanel";
import { OidBrowser } from "./OidBrowser";
import { CredentialsPanel } from "./CredentialsPanel";
import type { ToastVariant } from "./ToastStack";

export type DeviceTab = "controls" | "scenarios" | "oids" | "credentials";

interface Props {
  device: DeviceDetail;
  conflictHolder: DeviceSummary | null;
  simMode: string;
  activeTab: DeviceTab;
  oids: OidEntry[];
  scenarios: ScenarioDefinition[];
  thresholds: ThresholdRule[];
  traps: TrapTemplate[];
  onSelectTab: (tab: DeviceTab) => void;
  onToggleRun: () => Promise<void>;
  onResetBaseline: () => Promise<void>;
  onEdit: () => void;
  onDelete: () => void;
  onUpdateControl: (controlId: string, value: unknown, emitTrap: boolean) => Promise<void>;
  onUnpinOid: (oid: string) => Promise<void>;
  onUnpinAllControls: (oidsToUnpin: string[]) => Promise<void>;
  onTriggerScenario: (
    scenarioId: string,
    opts: { emit_trap: boolean; duration_sec?: number | null; flap_interval_sec?: number | null }
  ) => Promise<void>;
  onRecoverScenario: (scenarioId: string, emitTrap: boolean) => Promise<void>;
  onUpdateChaos: (payload: DeviceChaosUpdate) => Promise<void>;
  onUpsertThreshold: (payload: ThresholdRuleUpsertRequest) => Promise<void>;
  onDeleteThreshold: (ruleId: string) => Promise<void>;
  onUpsertOid: (entry: Partial<OidEntry> & { oid: string; value: unknown }) => Promise<void>;
  onDeleteOid: (oid: string) => Promise<void>;
  onSelfPoll: (
    op: "GET" | "WALK",
    oid: string,
    version: "v2c" | "v3"
  ) => Promise<SelfPollResponse>;
  onSaveCredentials: (payload: {
    snmp_v2: SnmpV2Config;
    snmp_v3_users: SnmpV3User[];
    engine_id: string;
  }) => Promise<void>;
  onNotify: (msg: string, variant?: ToastVariant) => void;
}

export const DeviceWorkspace: React.FC<Props> = ({
  device,
  conflictHolder,
  simMode,
  activeTab,
  oids,
  scenarios,
  thresholds,
  traps,
  onSelectTab,
  onToggleRun,
  onResetBaseline,
  onEdit,
  onDelete,
  onUpdateControl,
  onUnpinOid,
  onUnpinAllControls,
  onTriggerScenario,
  onRecoverScenario,
  onUpdateChaos,
  onUpsertThreshold,
  onDeleteThreshold,
  onUpsertOid,
  onDeleteOid,
  onSelfPoll,
  onSaveCredentials,
  onNotify,
}) => {
  const activeScenarioCount = scenarios.filter((s) => s.active || s.flapping).length;
  const chaosActive =
    Boolean(device.chaos?.blackhole) ||
    (device.chaos?.latency_ms ?? 0) > 0 ||
    (device.chaos?.packet_loss_pct ?? 0) > 0;
  const breachedRulesCount = thresholds.filter((r) => r.breached).length;
  const faultBadgeCount = activeScenarioCount + breachedRulesCount;

  const tabs: {
    id: DeviceTab;
    label: string;
    icon: React.FC<{ className?: string }>;
    badge?: string | number;
    badgeTone?: "amber" | "slate";
  }[] = [
    {
      id: "controls",
      label: "Controls",
      icon: Sliders,
      badge: device.controls.length > 0 ? device.controls.length : undefined,
      badgeTone: "slate",
    },
    {
      id: "scenarios",
      label: "Faults & Chaos",
      icon: Flame,
      badge: faultBadgeCount > 0 ? faultBadgeCount : chaosActive ? "!" : undefined,
      badgeTone: "amber",
    },
    {
      id: "oids",
      label: "OIDs & Poll",
      icon: ListTree,
      badge: oids.length,
      badgeTone: "slate",
    },
    {
      id: "credentials",
      label: "Credentials",
      icon: KeyRound,
    },
  ];

  return (
    <div className="noc-container space-y-4">
      <DeviceHeader
        device={device}
        conflictHolder={conflictHolder}
        simMode={simMode}
        onToggleRun={onToggleRun}
        onResetBaseline={onResetBaseline}
        onEdit={onEdit}
        onDelete={onDelete}
        onNotify={(msg) => onNotify(msg, "success")}
      />

      {!device.running && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-amber-500/35 bg-amber-500/10 px-4 py-2.5 text-xs text-amber-200">
          <div className="flex items-center gap-2">
            <Info className="w-4 h-4 text-amber-400 shrink-0" />
            <span>
              {conflictHolder ? (
                <>
                  <strong className="text-white">{conflictHolder.name}</strong> is currently active
                  on UDP :{device.port}.
                </>
              ) : (
                <>This agent is stopped and not answering SNMP polls.</>
              )}
            </span>
          </div>
          <button
            type="button"
            onClick={onToggleRun}
            className="rounded-lg border border-amber-400/40 bg-amber-500/20 px-3 py-1 font-semibold text-amber-100 hover:bg-amber-500/30 transition"
          >
            {conflictHolder ? `Switch :${device.port} to ${device.name}` : "Start Agent"}
          </button>
        </div>
      )}

      {/* Clean Underline Tabs */}
      <div
        role="tablist"
        aria-label="Device sections"
        className="no-scrollbar flex items-center gap-1 overflow-x-auto border-b border-noc-border"
      >
        {tabs.map((t) => {
          const Icon = t.icon;
          const active = activeTab === t.id;
          return (
            <button
              key={t.id}
              type="button"
              role="tab"
              aria-selected={active}
              onClick={() => onSelectTab(t.id)}
              className={`relative inline-flex items-center gap-2 px-3.5 py-2.5 text-xs font-medium whitespace-nowrap transition border-b-2 -mb-px ${
                active
                  ? "border-sky-400 text-sky-300 font-semibold"
                  : "border-transparent text-slate-400 hover:text-slate-200 hover:border-noc-borderStrong"
              }`}
            >
              <Icon className="w-3.5 h-3.5 shrink-0" />
              <span>{t.label}</span>
              {t.badge !== undefined && (
                <span
                  className={`rounded-full px-1.5 py-px font-mono text-[10px] tabular-nums ${
                    t.badgeTone === "amber"
                      ? "bg-amber-500/20 text-amber-300 font-semibold"
                      : active
                      ? "bg-sky-500/15 text-sky-300"
                      : "bg-noc-elevated text-slate-400"
                  }`}
                >
                  {t.badge}
                </span>
              )}
            </button>
          );
        })}
      </div>

      {/* Tab Content */}
      <div>
        {activeTab === "controls" && (
          <QuickControls
            key={device.id}
            device={device}
            oids={oids}
            onUpdateControl={onUpdateControl}
            onUnpinOid={onUnpinOid}
            onUnpinAll={onUnpinAllControls}
            onOpenOids={() => onSelectTab("oids")}
          />
        )}

        {activeTab === "scenarios" && (
          <ScenarioPanel
            key={device.id}
            scenarios={scenarios}
            chaos={device.chaos}
            thresholds={thresholds}
            oids={oids}
            traps={traps}
            onTrigger={onTriggerScenario}
            onRecover={onRecoverScenario}
            onResetAll={onResetBaseline}
            onUpdateChaos={onUpdateChaos}
            onUpsertThreshold={onUpsertThreshold}
            onDeleteThreshold={onDeleteThreshold}
          />
        )}

        {activeTab === "oids" && (
          <OidBrowser
            key={device.id}
            device={device}
            oids={oids}
            onNotify={onNotify}
            onUpsert={onUpsertOid}
            onUnpin={onUnpinOid}
            onDelete={onDeleteOid}
            onSelfPoll={onSelfPoll}
          />
        )}

        {activeTab === "credentials" && (
          <CredentialsPanel
            key={device.id}
            device={device}
            onNotify={onNotify}
            onSave={onSaveCredentials}
          />
        )}
      </div>
    </div>
  );
};
