"""Pydantic models for SNMP Trap/Inform destinations, templates, and logs."""

from __future__ import annotations

from typing import Any, Literal, Optional

from pydantic import BaseModel, Field

from .device import SECRET_MASK, AuthProtocol, PrivProtocol, SnmpValueType


class TrapVarBind(BaseModel):
    oid: str
    name: str = ""
    type: SnmpValueType = "OctetString"
    value: Any = ""


class TrapTemplate(BaseModel):
    id: str
    name: str
    severity: Literal["critical", "major", "warning", "info", "clear"] = "warning"
    trap_oid: str
    mib: str = ""
    description: str = ""
    varbinds: list[TrapVarBind] = Field(default_factory=list)


class TrapDestination(BaseModel):
    id: str
    name: str
    host: str = "127.0.0.1"
    port: int = Field(default=1160, ge=1, le=65535)
    enabled: bool = True
    version: Literal["v2c", "v3"] = "v2c"
    pdu_type: Literal["trap", "inform"] = "trap"
    community: str = "public"
    v3_username: str = "snmpadmin"
    v3_auth_protocol: AuthProtocol = "SHA"
    v3_auth_key: str = "AuthPass123!"
    v3_priv_protocol: PrivProtocol = "AES128"
    v3_priv_key: str = "PrivPass123!"

    def redacted(self) -> "TrapDestination":
        return self.model_copy(
            update={
                "v3_auth_key": SECRET_MASK if self.v3_auth_key else "",
                "v3_priv_key": SECRET_MASK if self.v3_priv_key else "",
            }
        )


class TrapSendRequest(BaseModel):
    device_id: str
    template_id: str
    destination_ids: Optional[list[str]] = None
    override_varbinds: Optional[list[TrapVarBind]] = None
    repeat_count: int = Field(default=1, ge=1, le=50)
    interval_ms: int = Field(default=500, ge=50, le=10000)


class CustomTrapRequest(BaseModel):
    device_id: str
    trap_oid: str
    varbinds: list[TrapVarBind] = Field(default_factory=list)
    destination_ids: Optional[list[str]] = None
    repeat_count: int = Field(default=1, ge=1, le=50)
    interval_ms: int = Field(default=500, ge=50, le=10000)


class InternalTrapSendRequest(TrapSendRequest):
    """Internal hub-to-agent trap request carrying resolved destinations."""

    resolved_destinations: Optional[list[TrapDestination]] = None


class InternalCustomTrapRequest(CustomTrapRequest):
    """Internal hub-to-agent custom trap request carrying resolved destinations."""

    resolved_destinations: Optional[list[TrapDestination]] = None


class TrapLogEntry(BaseModel):
    id: str
    timestamp: str
    direction: Literal["outbound", "inbound"]
    device_id: Optional[str] = None
    device_name: Optional[str] = None
    source: str = ""
    destination: str = ""
    version: str = "v2c"
    pdu_type: str = "trap"
    trap_oid: str
    trap_name: str = ""
    severity: str = "info"
    varbinds: list[dict[str, str]] = Field(default_factory=list)
    status: Literal["sent", "received", "error"] = "sent"
    delivery_note: Optional[str] = None
    error: Optional[str] = None
    security_name: str = ""
    security_level: str = ""
    engine_id: str = ""
