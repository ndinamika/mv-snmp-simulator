"""Pydantic request and response models for runtime, logging, and lab config settings."""

from __future__ import annotations

from typing import Any, Literal, Optional

from pydantic import BaseModel, Field

LogLevelName = Literal["DEBUG", "INFO", "WARNING", "ERROR"]
ConfigResetScope = Literal["devices", "traps", "device_state", "settings", "all"]


class RuntimeSettingsUpdate(BaseModel):
    trap_receiver_enabled: Optional[bool] = None
    trap_receiver_port: Optional[int] = Field(default=None, ge=1, le=65535)
    telemetry_interval_sec: Optional[float] = Field(default=None, ge=0.25, le=60.0)
    max_poll_log_size: Optional[int] = Field(default=None, ge=50, le=10000)
    max_trap_log_size: Optional[int] = Field(default=None, ge=50, le=10000)


class LoggingSettingsUpdate(BaseModel):
    level: Optional[LogLevelName] = None
    pysnmp_debug: Optional[str] = Field(
        default=None,
        max_length=256,
        description="Comma-separated PySNMP debug flags (empty string disables)",
    )
    apply_to_agents: bool = True


class ConfigResetRequest(BaseModel):
    scope: ConfigResetScope = "all"


class ConfigImportRequest(BaseModel):
    devices: Optional[list[dict[str, Any]]] = None
    trap_destinations: Optional[list[dict[str, Any]]] = None
    device_state: Optional[dict[str, Any]] = None
    settings: Optional[dict[str, Any]] = None
    replace_existing: bool = True


class PersistenceFileStatus(BaseModel):
    name: str
    label: str
    exists: bool
    is_override: bool
    size_bytes: int = 0
    modified_at: Optional[str] = None


class RuntimeSettingsState(BaseModel):
    mode: str
    bind_host: str
    http_port: int
    trap_receiver_enabled: bool
    trap_receiver_running: bool
    trap_receiver_port: int
    telemetry_interval_sec: float
    max_poll_log_size: int
    max_trap_log_size: int
    poll_log_count: int
    trap_log_count: int
    device_count: int
    running_count: int
    agents: list[dict[str, Any]] = Field(default_factory=list)


class LoggingSettingsState(BaseModel):
    level: str
    log_to_file: bool
    log_dir: str
    simulator_log: Optional[str] = None
    snmp_traffic_log: Optional[str] = None
    log_max_bytes: int
    log_backup_count: int
    pysnmp_debug: str = ""
    available_pysnmp_flags: list[str] = Field(default_factory=list)


class SecuritySettingsState(BaseModel):
    auth_enabled: bool
    agent_token_configured: bool
    bind_host: str
    cors_origins: list[str] = Field(default_factory=list)
    exposed_without_auth: bool


class PersistenceSettingsState(BaseModel):
    config_dir: str
    profiles_dir: str
    has_local_devices: bool
    has_local_traps: bool
    has_device_state: bool
    has_local_settings: bool
    files: list[PersistenceFileStatus] = Field(default_factory=list)


class SettingsSnapshot(BaseModel):
    version: str
    runtime: RuntimeSettingsState
    logging: LoggingSettingsState
    security: SecuritySettingsState
    persistence: PersistenceSettingsState
