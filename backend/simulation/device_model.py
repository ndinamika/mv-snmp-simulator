"""Domain model classes for simulated SNMP devices and scenario automation state."""

from __future__ import annotations

import asyncio
from dataclasses import dataclass, field
from typing import Any, Optional

from backend.models.device import ControlDefinition, DeviceDetail, DeviceSummary
from backend.models.scenario import ScenarioDefinition, ThresholdOperator, ThresholdRule
from backend.models.trap import TrapTemplate
from backend.simulation.profile_loader import HeadlineMetricSpec
from backend.snmp.agent import SnmpDeviceAgent
from backend.snmp.oid_store import OidStore
from backend.snmp.types import parse_oid


def compare_threshold(value: float, operator: ThresholdOperator, threshold: float) -> bool:
    if operator == "gt":
        return value > threshold
    if operator == "gte":
        return value >= threshold
    if operator == "lt":
        return value < threshold
    if operator == "lte":
        return value <= threshold
    if operator == "eq":
        return value == threshold
    if operator == "ne":
        return value != threshold
    return False


@dataclass
class ScenarioAutomationState:
    task: asyncio.Task[Any]
    flapping: bool = False
    flap_interval_sec: Optional[int] = None
    auto_recover_at: Optional[str] = None
    flap_count: int = 0


@dataclass
class SimulatedDevice:
    id: str
    name: str
    profile_id: str
    vendor: str
    device_type: str
    platform: str
    description: str
    sys_object_id: str
    bind_ip: str
    display_ip: str
    port: int
    store: OidStore
    agent: SnmpDeviceAgent
    headline_metrics: list[HeadlineMetricSpec]
    controls: list[ControlDefinition]
    scenarios: dict[str, ScenarioDefinition]
    traps: dict[str, TrapTemplate]
    thresholds: dict[str, ThresholdRule] = field(default_factory=dict)
    threshold_last_fired_mono: dict[str, float] = field(default_factory=dict)
    active_scenarios: set[str] = field(default_factory=set)
    scenario_automations: dict[str, ScenarioAutomationState] = field(default_factory=dict)
    auto_start: bool = True
    poll_count: int = 0
    trap_count: int = 0

    def compute_headline_metrics(self) -> dict[str, Any]:
        out: dict[str, Any] = {}
        for spec in self.headline_metrics:
            if spec.aggregate == "count_match":
                prefix = parse_oid(spec.oid)
                prefix_len = len(prefix)
                matches = [
                    e
                    for e in self.store.iter_entries()
                    if len(e.oid_tuple) > prefix_len and e.oid_tuple[:prefix_len] == prefix
                ]
                if not matches:
                    continue
                total = len(matches)
                healthy = sum(
                    1
                    for e in matches
                    if str(self.store.get_live_value(e)) == str(spec.match_value)
                )
                suffix = f" {spec.unit}" if spec.unit else ""
                out[spec.key] = {
                    "label": spec.label,
                    "raw": f"{healthy}/{total}",
                    "display": f"{healthy}/{total}{suffix}",
                }
                continue
            entry = self.store.get_entry(spec.oid)
            if entry is None:
                continue
            raw = self.store.get_live_value(entry)
            display = spec.enum.get(str(raw), str(raw))
            if spec.unit and str(raw) not in spec.enum:
                display = f"{display}{spec.unit}"
            out[spec.key] = {
                "label": spec.label,
                "raw": raw,
                "display": display,
            }
        return out

    def compute_control_values(self) -> dict[str, Any]:
        vals: dict[str, Any] = {}
        for ctrl in self.controls:
            entry = self.store.get_entry(ctrl.oid)
            if entry is None:
                continue
            if ctrl.controls_rate_mbps and entry.generator is not None:
                # Convert bytes/sec -> Mbps
                vals[ctrl.id] = round((entry.generator.rate_per_sec * 8.0) / 1_000_000.0, 1)
            else:
                vals[ctrl.id] = self.store.get_live_value(entry)
        return vals

    def to_summary(self, redact_secrets: bool = True) -> DeviceSummary:
        snmp_v2 = self.agent.snmp_v2.redacted() if redact_secrets else self.agent.snmp_v2
        snmp_v3 = (
            [u.redacted() for u in self.agent.snmp_v3_users]
            if redact_secrets
            else list(self.agent.snmp_v3_users)
        )
        return DeviceSummary(
            id=self.id,
            name=self.name,
            vendor=self.vendor,
            device_type=self.device_type,
            platform=self.platform,
            profile=self.profile_id,
            bind_ip=self.bind_ip,
            display_ip=self.display_ip,
            port=self.port,
            auto_start=self.auto_start,
            running=self.agent.running,
            reachable=True,
            engine_id=self.agent.engine_id,
            snmp_v2=snmp_v2,
            snmp_v3_users=snmp_v3,
            active_scenarios=sorted(self.active_scenarios | set(self.scenario_automations.keys())),
            oid_count=len(self.store),
            poll_count=self.poll_count,
            trap_count=self.trap_count,
            chaos=self.agent.chaos.model_copy(),
            metrics=self.compute_headline_metrics(),
        )

    def to_detail(self, redact_secrets: bool = True) -> DeviceDetail:
        base = self.to_summary(redact_secrets=redact_secrets).model_dump()
        return DeviceDetail(
            **base,
            description=self.description,
            sys_object_id=self.sys_object_id,
            controls=self.controls,
            control_values=self.compute_control_values(),
        )
