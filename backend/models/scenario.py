"""Pydantic models for one-click fault injection and recovery scenarios."""

from __future__ import annotations

from typing import Any, Literal, Optional

from pydantic import BaseModel, Field


class ScenarioAction(BaseModel):
    oid: str
    value: Any
    pin: bool = True
    # Optional rate override (bytes/sec) if OID has counter_rate generator
    rate_per_sec: Optional[float] = None
    # Enriched OID metadata populated when listing scenarios
    name: Optional[str] = None
    mib: Optional[str] = None


class ScenarioDefinition(BaseModel):
    id: str
    name: str
    category: str = "Fault"
    severity: Literal["critical", "major", "warning", "info"] = "major"
    description: str = ""
    actions: list[ScenarioAction] = Field(default_factory=list)
    trap_template_id: Optional[str] = None
    trap_oid: Optional[str] = None
    recovery_trap_template_id: Optional[str] = None
    recovery_trap_oid: Optional[str] = None
    active: bool = False
    # Automation runtime state (timed auto-recovery & flapping)
    auto_recover_at: Optional[str] = None
    flapping: bool = False
    flap_interval_sec: Optional[int] = None
    flap_count: int = 0


class ScenarioTriggerRequest(BaseModel):
    emit_trap: bool = True
    destination_ids: Optional[list[str]] = None
    duration_sec: Optional[int] = Field(default=None, ge=1, le=86400)
    flap_interval_sec: Optional[int] = Field(default=None, ge=2, le=3600)


ThresholdOperator = Literal["gt", "gte", "lt", "lte", "eq", "ne"]


class ThresholdRule(BaseModel):
    """Automatic trap rule evaluated when an OID crosses a numeric threshold."""

    id: str
    name: str
    oid: str
    operator: ThresholdOperator = "gte"
    threshold: float
    trap_template_id: str
    recovery_trap_template_id: Optional[str] = None
    cooldown_sec: int = Field(default=60, ge=0, le=86400)
    enabled: bool = True
    # Enriched / runtime state
    oid_name: Optional[str] = None
    trap_oid: Optional[str] = None
    recovery_trap_oid: Optional[str] = None
    breached: bool = False
    last_value: Optional[float] = None
    last_triggered_at: Optional[str] = None
    trigger_count: int = 0


class ThresholdRuleUpsertRequest(BaseModel):
    id: Optional[str] = None
    name: str
    oid: str
    operator: ThresholdOperator = "gte"
    threshold: float
    trap_template_id: str
    recovery_trap_template_id: Optional[str] = None
    cooldown_sec: int = Field(default=60, ge=0, le=86400)
    enabled: bool = True
