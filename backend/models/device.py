"""Pydantic models for simulated SNMP devices, OIDs, credentials, and controls."""

from __future__ import annotations

from typing import Any, Literal, Optional

from pydantic import BaseModel, Field, field_validator, model_validator

SECRET_MASK = "********"


def is_masked_secret(value: Optional[str]) -> bool:
    return value == SECRET_MASK


def validate_engine_id_hex(value: Optional[str]) -> Optional[str]:
    if value is None:
        return None
    cleaned = value.strip().lower()
    if not cleaned:
        raise ValueError("EngineID cannot be empty")
    if len(cleaned) % 2 != 0:
        raise ValueError("EngineID must be an even-length hexadecimal string")
    if len(cleaned) < 10 or len(cleaned) > 64:
        raise ValueError("EngineID must be between 5 and 32 bytes (10 to 64 hex characters)")
    try:
        bytes.fromhex(cleaned)
    except ValueError as exc:
        raise ValueError("EngineID must contain only valid hexadecimal characters (0-9, a-f)") from exc
    return cleaned

SnmpValueType = Literal[
    "OctetString",
    "Integer32",
    "Gauge32",
    "Counter32",
    "Counter64",
    "TimeTicks",
    "IpAddress",
    "ObjectIdentifier",
]

AuthProtocol = Literal["NONE", "MD5", "SHA", "SHA224", "SHA256", "SHA384", "SHA512"]
PrivProtocol = Literal["NONE", "DES", "AES128", "AES192", "AES256"]


class SnmpV2Config(BaseModel):
    enabled: bool = True
    read_community: str = "public"
    write_community: str = "private"

    def redacted(self) -> "SnmpV2Config":
        return self.model_copy(
            update={"write_community": SECRET_MASK if self.write_community else ""}
        )


class SnmpV3User(BaseModel):
    username: str = "snmpadmin"
    auth_protocol: AuthProtocol = "SHA"
    auth_key: str = "AuthPass123!"
    priv_protocol: PrivProtocol = "AES128"
    priv_key: str = "PrivPass123!"
    writable: bool = True

    @model_validator(mode="after")
    def _validate_rfc3414(self) -> "SnmpV3User":
        if not self.username or not self.username.strip():
            raise ValueError("SNMPv3 username cannot be empty")
        if self.priv_protocol != "NONE" and self.auth_protocol == "NONE":
            raise ValueError(
                f"SNMPv3 user '{self.username}': priv_protocol requires auth_protocol != 'NONE'"
            )
        if self.auth_protocol != "NONE" and not is_masked_secret(self.auth_key):
            if len(self.auth_key) < 8:
                raise ValueError(
                    f"SNMPv3 user '{self.username}': auth_key must be at least 8 characters (RFC 3414)"
                )
        if self.priv_protocol != "NONE" and not is_masked_secret(self.priv_key):
            if len(self.priv_key) < 8:
                raise ValueError(
                    f"SNMPv3 user '{self.username}': priv_key must be at least 8 characters (RFC 3414)"
                )
        return self

    def redacted(self) -> "SnmpV3User":
        return self.model_copy(
            update={
                "auth_key": SECRET_MASK if self.auth_key else "",
                "priv_key": SECRET_MASK if self.priv_key else "",
            }
        )


def validate_v3_user_resolved(user: SnmpV3User) -> None:
    """Validate an SNMPv3 user whose masked secrets have already been resolved."""
    if not user.username or not user.username.strip():
        raise ValueError("SNMPv3 username cannot be empty")
    if user.priv_protocol != "NONE" and user.auth_protocol == "NONE":
        raise ValueError(
            f"SNMPv3 user '{user.username}': priv_protocol requires auth_protocol != 'NONE'"
        )
    if user.auth_protocol != "NONE":
        if is_masked_secret(user.auth_key) or len(user.auth_key) < 8:
            raise ValueError(
                f"SNMPv3 user '{user.username}': auth_key must be at least 8 characters (RFC 3414)"
            )
    if user.priv_protocol != "NONE":
        if is_masked_secret(user.priv_key) or len(user.priv_key) < 8:
            raise ValueError(
                f"SNMPv3 user '{user.username}': priv_key must be at least 8 characters (RFC 3414)"
            )


class OidGeneratorConfig(BaseModel):
    """Dynamic telemetry rule attached to an OID."""

    kind: Literal["uptime", "random_walk", "counter_rate", "derived"] = "random_walk"
    min_val: float = 0.0
    max_val: float = 100.0
    step: float = 2.0
    rate_per_sec: float = 1000.0
    jitter: float = 0.15
    # Optional OID that gates counter_rate (e.g., ifOperStatus == 1)
    status_oid: Optional[str] = None
    active_status_value: int = 1


class OidEntryModel(BaseModel):
    oid: str
    name: str = ""
    mib: str = ""
    type: SnmpValueType = "OctetString"
    value: Any = ""
    baseline_value: Any = None
    writable: bool = False
    pinned: bool = False
    description: str = ""
    generator: Optional[OidGeneratorConfig] = None


class ControlOption(BaseModel):
    label: str
    value: Any


class ControlDefinition(BaseModel):
    """Declarative quick-manipulation control surfaced in the Web UI."""

    id: str
    label: str
    group: str = "General"
    kind: Literal["slider", "toggle", "select", "number", "text"] = "slider"
    oid: str
    # Optional secondary OIDs updated together (e.g. setting bandwidth adjusts counter rate)
    linked_oids: list[str] = Field(default_factory=list)
    # If True, mutates generator.rate_per_sec (in bytes/sec from Mbps) instead of raw OID value
    controls_rate_mbps: bool = False
    rate_oids: list[str] = Field(default_factory=list)
    min_val: Optional[float] = None
    max_val: Optional[float] = None
    step: Optional[float] = 1
    unit: str = ""
    on_value: Any = 1
    off_value: Any = 2
    options: list[ControlOption] = Field(default_factory=list)
    description: str = ""
    # Optional trap template IDs to fire automatically on toggle/state change
    on_trap_id: Optional[str] = None
    off_trap_id: Optional[str] = None


class DeviceChaosConfig(BaseModel):
    """Per-device network impairment settings for NMS timeout/retry testing."""

    latency_ms: int = Field(default=0, ge=0, le=10000)
    jitter_ms: int = Field(default=0, ge=0, le=5000)
    packet_loss_pct: float = Field(default=0.0, ge=0.0, le=100.0)
    blackhole: bool = False
    dropped_packets: int = 0
    delayed_packets: int = 0


class DeviceChaosUpdate(BaseModel):
    latency_ms: Optional[int] = Field(default=None, ge=0, le=10000)
    jitter_ms: Optional[int] = Field(default=None, ge=0, le=5000)
    packet_loss_pct: Optional[float] = Field(default=None, ge=0.0, le=100.0)
    blackhole: Optional[bool] = None
    reset_counters: bool = False


class DeviceSummary(BaseModel):
    id: str
    name: str
    vendor: str
    device_type: str
    platform: str
    profile: str
    bind_ip: str = "0.0.0.0"
    display_ip: str = "127.0.0.1"
    port: int
    auto_start: bool = True
    running: bool = False
    reachable: bool = True
    error: Optional[str] = None
    engine_id: str = ""
    snmp_v2: SnmpV2Config = Field(default_factory=SnmpV2Config)
    snmp_v3_users: list[SnmpV3User] = Field(default_factory=list)
    active_scenarios: list[str] = Field(default_factory=list)
    oid_count: int = 0
    poll_count: int = 0
    trap_count: int = 0
    chaos: DeviceChaosConfig = Field(default_factory=DeviceChaosConfig)
    # Snapshot of key headline metrics for dashboard cards
    metrics: dict[str, Any] = Field(default_factory=dict)


class DeviceDetail(DeviceSummary):
    description: str = ""
    sys_object_id: str = ""
    controls: list[ControlDefinition] = Field(default_factory=list)
    control_values: dict[str, Any] = Field(default_factory=dict)


class OidUpsertRequest(BaseModel):
    oid: str
    name: str = ""
    mib: str = "CUSTOM-MIB"
    type: SnmpValueType = "OctetString"
    value: Any
    writable: bool = True
    pinned: bool = True
    description: str = ""


class ControlUpdateRequest(BaseModel):
    value: Any
    pin: bool = True
    emit_trap: bool = False


class DeviceCredentialsUpdate(BaseModel):
    snmp_v2: Optional[SnmpV2Config] = None
    snmp_v3_users: Optional[list[SnmpV3User]] = None
    engine_id: Optional[str] = None

    @field_validator("engine_id")
    @classmethod
    def _validate_engine_id(cls, value: Optional[str]) -> Optional[str]:
        return validate_engine_id_hex(value)


class DeviceUpdateRequest(BaseModel):
    name: Optional[str] = None
    bind_ip: Optional[str] = None
    display_ip: Optional[str] = None
    port: Optional[int] = Field(default=None, ge=1, le=65535)
    auto_start: Optional[bool] = None


class PortModeRequest(BaseModel):
    mode: Literal["single_161", "multi_port"]
    active_device_id: Optional[str] = None
    base_port: int = Field(default=1161, ge=1, le=65000)
    standard_port: int = Field(default=161, ge=1, le=65535)


class CreateDeviceRequest(BaseModel):
    id: str
    name: str
    profile: str
    port: int = Field(ge=1, le=65535)
    bind_ip: str = "0.0.0.0"
    display_ip: str = "127.0.0.1"
    auto_start: bool = True
    engine_id: Optional[str] = None
    snmp_v2: SnmpV2Config = Field(default_factory=SnmpV2Config)
    snmp_v3_users: list[SnmpV3User] = Field(default_factory=lambda: [SnmpV3User()])

    @field_validator("id")
    @classmethod
    def _validate_id(cls, value: str) -> str:
        cleaned = value.strip()
        if not cleaned or not all(c.isalnum() or c in ("-", "_", ".") for c in cleaned):
            raise ValueError("Device ID must be non-empty and use only letters, digits, '-', '_', or '.'")
        return cleaned

    @field_validator("engine_id")
    @classmethod
    def _validate_engine_id(cls, value: Optional[str]) -> Optional[str]:
        return validate_engine_id_hex(value)


class PollEvent(BaseModel):
    timestamp: str
    device_id: str
    device_name: str
    operation: Literal[
        "GET",
        "GETNEXT",
        "GETBULK",
        "SET",
        "AUTH_FAIL",
        "ACCESS_DENIED",
        "SNMP_ERROR",
        "CHAOS_DROP",
    ]
    requested_oids: list[str] = Field(default_factory=list)
    results: list[dict[str, str]] = Field(default_factory=list)
    latency_ms: float = 0.0
    source: str = ""
    version: str = ""
    security_name: str = ""
    security_level: str = ""
    status: Literal["ok", "error"] = "ok"
    error: Optional[str] = None


class SelfPollRequest(BaseModel):
    operation: Literal["GET", "WALK"] = "GET"
    oid: str = "1.3.6.1.2.1.1"
    version: Literal["v2c", "v3"] = "v2c"
    community: Optional[str] = None
    username: Optional[str] = None
    max_results: int = 100


class SelfPollResponse(BaseModel):
    ok: bool
    device_id: str
    target: str
    operation: str
    version: str
    duration_ms: float
    results: list[dict[str, str]] = Field(default_factory=list)
    error: Optional[str] = None
