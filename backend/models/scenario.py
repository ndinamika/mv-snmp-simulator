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


class ScenarioTriggerRequest(BaseModel):
    emit_trap: bool = True
    destination_ids: Optional[list[str]] = None
