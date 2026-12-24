"""Central SimulatorManager coordinating local/hub SNMP devices, scenarios, traps, and WebSockets."""

from __future__ import annotations

import asyncio
import copy
import datetime
import logging
import time
import uuid
from collections import deque
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Optional

import httpx
import yaml

from backend import config as app_cfg
from backend.models.device import (
    ControlDefinition,
    ControlUpdateRequest,
    CreateDeviceRequest,
    DeviceChaosConfig,
    DeviceChaosUpdate,
    DeviceCredentialsUpdate,
    DeviceDetail,
    DeviceSummary,
    DeviceUpdateRequest,
    OidEntryModel,
    OidUpsertRequest,
    PollEvent,
    PortModeRequest,
    SECRET_MASK,
    SelfPollRequest,
    SelfPollResponse,
    SnmpV2Config,
    SnmpV3User,
    is_masked_secret,
)
from backend.models.scenario import (
    ScenarioDefinition,
    ScenarioTriggerRequest,
    ThresholdOperator,
    ThresholdRule,
    ThresholdRuleUpsertRequest,
)
from backend.models.trap import (
    CustomTrapRequest,
    TrapDestination,
    TrapLogEntry,
    TrapSendRequest,
    TrapTemplate,
    TrapVarBind,
)
from backend.simulation.profile_loader import (
    HeadlineMetricSpec,
    LoadedProfile,
    atomic_write_text,
    delete_profile_yaml,
    file_lock,
    load_all_profiles,
    save_profile_yaml,
)
from backend.simulation.telemetry import TelemetryEngine
from backend.snmp.agent import SnmpDeviceAgent
from backend.snmp.oid_store import OidStore
from backend.snmp.poller import run_self_poll
from backend.snmp.trap_receiver import BuiltInTrapReceiver
from backend.snmp.trap_sender import SnmpTrapSender
from backend.snmp.types import make_engine_id_hex, parse_oid

logger = logging.getLogger(__name__)


def _compare_threshold(value: float, operator: ThresholdOperator, threshold: float) -> bool:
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


class SimulatorManager:
    """Orchestrates simulated SNMP agents, trap routing, profiles, and real-time event streaming."""

    def __init__(
        self,
        profiles_dir: Optional[Path] = None,
        config_dir: Optional[Path] = None,
        sim_mode: Optional[str] = None,
        enable_trap_receiver: Optional[bool] = None,
        trap_receiver_port: Optional[int] = None,
        hub_agents: Optional[list[str]] = None,
        agent_token: Optional[str] = None,
        agent_device_id: Optional[str] = None,
        hub_transport: Optional[httpx.AsyncBaseTransport] = None,
    ) -> None:
        self.profiles_dir = profiles_dir or app_cfg.PROFILES_DIR
        self.config_dir = config_dir or app_cfg.CONFIG_DIR
        self.sim_mode = (sim_mode or app_cfg.SIM_MODE).lower()
        self.agent_device_id = (
            app_cfg.SIM_AGENT_DEVICE_ID if agent_device_id is None else agent_device_id.strip()
        )
        self.enable_trap_receiver = (
            app_cfg.SIM_TRAP_RECEIVER_ENABLED
            if enable_trap_receiver is None
            else enable_trap_receiver
        )
        self.trap_receiver_port = (
            app_cfg.SIM_TRAP_RECEIVER_PORT
            if trap_receiver_port is None
            else trap_receiver_port
        )
        self.hub_agents: list[str] = (
            list(app_cfg.SIM_HUB_AGENTS) if hub_agents is None else [u.rstrip("/") for u in hub_agents if u.strip()]
        )
        self.agent_token: str = (
            (app_cfg.SIM_AGENT_TOKEN or app_cfg.SIM_ADMIN_TOKEN)
            if agent_token is None
            else agent_token.strip()
        )
        self._hub_transport = hub_transport

        self.profiles: dict[str, LoadedProfile] = {}
        self.local_devices: dict[str, SimulatedDevice] = {}
        self.remote_agent_urls: dict[str, str] = {}  # device_id -> http://172.28.0.x:9000
        self._remote_agent_cache: dict[str, list[DeviceSummary]] = {}
        self._remote_agent_status: dict[str, dict[str, Any]] = {}
        self.trap_destinations: dict[str, TrapDestination] = {}

        self.poll_logs: deque[PollEvent] = deque(maxlen=app_cfg.MAX_POLL_LOG_SIZE)
        self.trap_logs: deque[TrapLogEntry] = deque(maxlen=app_cfg.MAX_TRAP_LOG_SIZE)

        self.trap_sender = SnmpTrapSender()
        self.trap_receiver = BuiltInTrapReceiver(
            bind_ip=app_cfg.SIM_BIND_HOST,
            port=self.trap_receiver_port,
            on_trap=self._handle_inbound_trap,
        )
        self.telemetry = TelemetryEngine(self, interval_sec=app_cfg.TELEMETRY_INTERVAL_SEC)

        self._ws_queues: set[asyncio.Queue[dict[str, Any]]] = set()
        self._loop: Optional[asyncio.AbstractEventLoop] = None
        self._hub_telemetry_task: Optional[asyncio.Task[Any]] = None

    # ------------------------------------------------------------------
    # Lifecycle
    # ------------------------------------------------------------------
    async def startup(self) -> None:
        self._loop = asyncio.get_running_loop()
        self.profiles = load_all_profiles(self.profiles_dir)
        self._load_trap_destinations()

        if self.sim_mode == "hub":
            await self._discover_remote_agents()
            self._hub_telemetry_task = asyncio.create_task(
                self._hub_telemetry_loop(), name="snmp-hub-telemetry"
            )
        else:
            await self._load_configured_devices()

        if self.enable_trap_receiver and self.sim_mode != "agent":
            await self._start_trap_receiver()

        if self.sim_mode != "hub":
            self.telemetry.start()

    async def shutdown(self) -> None:
        if self._hub_telemetry_task is not None:
            self._hub_telemetry_task.cancel()
            try:
                await self._hub_telemetry_task
            except asyncio.CancelledError:
                pass
            self._hub_telemetry_task = None
        await self.telemetry.stop()
        if self.trap_receiver.running:
            await self.trap_receiver.stop()
        for dev in list(self.local_devices.values()):
            self._cancel_all_scenario_automations(dev)
            await dev.agent.stop()

    def _collect_trap_receiver_credentials(
        self,
    ) -> tuple[list[str], list[tuple[SnmpV3User, Optional[str]]]]:
        communities = {"public", "private"}
        v3_entries: list[tuple[SnmpV3User, Optional[str]]] = []

        remote_engine_ids: set[str] = set()
        for cached_list in self._remote_agent_cache.values():
            for rdev in cached_list:
                if rdev.snmp_v2.read_community:
                    communities.add(rdev.snmp_v2.read_community)
                if rdev.engine_id:
                    remote_engine_ids.add(rdev.engine_id.lower())

        for dest in self.trap_destinations.values():
            if dest.community:
                communities.add(dest.community)
            if dest.version == "v3" and dest.v3_username:
                dest_user = SnmpV3User(
                    username=dest.v3_username,
                    auth_protocol=dest.v3_auth_protocol,
                    auth_key=dest.v3_auth_key,
                    priv_protocol=dest.v3_priv_protocol,
                    priv_key=dest.v3_priv_key,
                )
                v3_entries.append((dest_user, None))
                for r_eid in sorted(remote_engine_ids):
                    v3_entries.append((dest_user, r_eid))

        for dev in self.local_devices.values():
            if dev.agent.snmp_v2.read_community:
                communities.add(dev.agent.snmp_v2.read_community)
            if dev.agent.snmp_v2.write_community:
                communities.add(dev.agent.snmp_v2.write_community)
            for u in dev.agent.snmp_v3_users:
                v3_entries.append((u, dev.agent.engine_id))
                v3_entries.append((u, None))

        return sorted(communities), v3_entries

    async def _start_trap_receiver(self) -> None:
        communities, v3_entries = self._collect_trap_receiver_credentials()
        try:
            await self.trap_receiver.start(
                communities=communities,
                v3_users=v3_entries,
            )
        except Exception as exc:
            logger.warning(
                "Could not bind built-in trap receiver on port %d: %s",
                self.trap_receiver_port,
                exc,
            )

    def _sync_trap_receiver_credentials(self) -> None:
        if not self.trap_receiver.running:
            return
        communities, v3_entries = self._collect_trap_receiver_credentials()
        self.trap_receiver.sync_credentials(communities=communities, v3_users=v3_entries)

    def _register_device_with_trap_receiver(self, dev: SimulatedDevice) -> None:
        self._sync_trap_receiver_credentials()

    async def _load_configured_devices(self) -> None:
        cfg_file = self.config_dir / "devices.yaml"
        if not cfg_file.exists():
            return
        with file_lock(self.config_dir / ".devices.yaml.lock"):
            data = yaml.safe_load(cfg_file.read_text(encoding="utf-8")) or {}
        for item in data.get("devices", []):
            dev_id = item["id"]
            if self.sim_mode == "agent":
                if self.agent_device_id and dev_id != self.agent_device_id:
                    continue
                # In Docker agent mode, each container owns standard UDP port 161
                item = dict(item)
                item["port"] = int(item.get("docker_port", 161))
                item["bind_ip"] = "0.0.0.0"

            req = CreateDeviceRequest(
                id=dev_id,
                name=item.get("name", dev_id),
                profile=item["profile"],
                port=int(item["port"]),
                bind_ip=item.get("bind_ip", "0.0.0.0"),
                display_ip=item.get("display_ip", "127.0.0.1"),
                auto_start=bool(item.get("auto_start", True)),
                engine_id=item.get("engine_id") or None,
                snmp_v2=SnmpV2Config(**(item.get("snmp_v2") or {})),
                snmp_v3_users=[
                    SnmpV3User(**u) for u in (item.get("snmp_v3_users") or [{}])
                ],
            )
            try:
                await self.create_device(req, persist=False)
            except Exception as exc:
                logger.error("Failed loading device %s: %s", dev_id, exc)

    def _make_hub_client(self, timeout: float = 5.0) -> httpx.AsyncClient:
        headers = {"X-API-Key": self.agent_token} if self.agent_token else {}
        kwargs: dict[str, Any] = {"timeout": timeout, "headers": headers}
        if self._hub_transport is not None:
            kwargs["transport"] = self._hub_transport
        return httpx.AsyncClient(**kwargs)

    async def _fetch_single_agent_devices(
        self, client: httpx.AsyncClient, base_url: str
    ) -> list[DeviceSummary]:
        clean_url = base_url.rstrip("/")
        try:
            resp = await client.get(f"{clean_url}/api/devices")
            resp.raise_for_status()
            raw_list = resp.json()
            devices = [DeviceSummary(**d) for d in raw_list]
            for d in devices:
                self.remote_agent_urls[d.id] = clean_url
            self._remote_agent_cache[clean_url] = devices
            self._remote_agent_status[clean_url] = {
                "url": clean_url,
                "reachable": True,
                "device_ids": [d.id for d in devices],
                "error": None,
            }
            return devices
        except Exception as exc:
            err_msg = str(exc) or exc.__class__.__name__
            logger.warning("Hub could not reach agent %s: %s", clean_url, err_msg)
            cached = self._remote_agent_cache.get(clean_url, [])
            self._remote_agent_status[clean_url] = {
                "url": clean_url,
                "reachable": False,
                "device_ids": [d.id for d in cached],
                "error": err_msg,
            }
            if cached:
                return [
                    d.model_copy(
                        update={
                            "running": False,
                            "reachable": False,
                            "error": f"Agent unreachable ({clean_url}): {err_msg}",
                        }
                    )
                    for d in cached
                ]
            # Never reached before: return an explicit unreachable placeholder so it stays visible
            slug = clean_url.split("://")[-1].replace(":", "-").replace("/", "-")
            return [
                DeviceSummary(
                    id=f"unreachable-{slug}",
                    name=f"Unreachable Agent ({clean_url})",
                    vendor="Unknown",
                    device_type="Agent",
                    platform=clean_url,
                    profile="unknown",
                    bind_ip="0.0.0.0",
                    display_ip=clean_url,
                    port=161,
                    running=False,
                    reachable=False,
                    error=f"Agent unreachable: {err_msg}",
                )
            ]

    async def _discover_remote_agents(self) -> list[DeviceSummary]:
        if not self.hub_agents:
            return []
        async with self._make_hub_client(timeout=3.0) as client:
            results = await asyncio.gather(
                *(self._fetch_single_agent_devices(client, u) for u in self.hub_agents),
                return_exceptions=False,
            )
        out: list[DeviceSummary] = []
        for batch in results:
            out.extend(batch)
        if self.trap_receiver.running:
            self._sync_trap_receiver_credentials()
        return out

    async def _hub_telemetry_loop(self) -> None:
        while True:
            try:
                await asyncio.sleep(max(2.0, app_cfg.TELEMETRY_INTERVAL_SEC * 2))
                if not self._ws_queues:
                    continue
                devices = await self.list_devices()
                self._publish_event("telemetry", [d.model_dump() for d in devices])
            except asyncio.CancelledError:
                break
            except Exception as exc:
                logger.debug("Hub telemetry broadcast error: %s", exc)

    def _read_trap_destinations_unlocked(self) -> dict[str, TrapDestination]:
        cfg_file = self.config_dir / "trap_destinations.yaml"
        if not cfg_file.exists():
            return {}
        data = yaml.safe_load(cfg_file.read_text(encoding="utf-8")) or {}
        loaded: dict[str, TrapDestination] = {}
        for item in data.get("destinations", []):
            dest = TrapDestination(**item)
            loaded[dest.id] = dest
        return loaded

    def _load_trap_destinations(self) -> None:
        cfg_file = self.config_dir / "trap_destinations.yaml"
        if not cfg_file.exists():
            return
        with file_lock(self.config_dir / ".trap_destinations.yaml.lock"):
            loaded = self._read_trap_destinations_unlocked()
        self.trap_destinations = loaded

    def _save_trap_destinations(self) -> None:
        cfg_file = self.config_dir / "trap_destinations.yaml"
        with file_lock(self.config_dir / ".trap_destinations.yaml.lock"):
            payload = {
                "destinations": [d.model_dump() for d in self.trap_destinations.values()]
            }
            atomic_write_text(cfg_file, yaml.safe_dump(payload, sort_keys=False))

    def _read_device_state_unlocked(self) -> dict[str, dict[str, Any]]:
        cfg_file = self.config_dir / "device_state.yaml"
        if not cfg_file.exists():
            return {}
        data = yaml.safe_load(cfg_file.read_text(encoding="utf-8")) or {}
        raw_devices = data.get("devices")
        if not isinstance(raw_devices, dict):
            return {}
        return {
            str(k): dict(v)
            for k, v in raw_devices.items()
            if isinstance(v, dict)
        }

    def _get_device_state(self, device_id: str) -> dict[str, Any]:
        with file_lock(self.config_dir / ".device_state.yaml.lock"):
            return dict(self._read_device_state_unlocked().get(device_id, {}))

    def _mutate_device_state(self, device_id: str, mutator) -> None:
        if self.sim_mode == "hub":
            return
        cfg_file = self.config_dir / "device_state.yaml"
        with file_lock(self.config_dir / ".device_state.yaml.lock"):
            state = self._read_device_state_unlocked()
            entry = dict(state.get(device_id, {}))
            mutator(entry)
            # Drop empty device entries to keep file clean
            has_content = any(bool(entry.get(k)) for k in ("custom_oids", "thresholds", "deleted_threshold_ids"))
            if has_content:
                state[device_id] = entry
            else:
                state.pop(device_id, None)
            if state:
                atomic_write_text(cfg_file, yaml.safe_dump({"devices": state}, sort_keys=False))
            elif cfg_file.exists():
                cfg_file.unlink()

    def _delete_device_state(self, device_id: str) -> None:
        if self.sim_mode == "hub":
            return
        cfg_file = self.config_dir / "device_state.yaml"
        if not cfg_file.exists():
            return
        with file_lock(self.config_dir / ".device_state.yaml.lock"):
            state = self._read_device_state_unlocked()
            if device_id not in state:
                return
            state.pop(device_id, None)
            if state:
                atomic_write_text(cfg_file, yaml.safe_dump({"devices": state}, sort_keys=False))
            else:
                cfg_file.unlink()

    def _is_base_profile_oid(self, dev: SimulatedDevice, oid_str: str) -> bool:
        prof = self.profiles.get(dev.profile_id)
        if prof is None:
            return False
        norm = oid_str.lstrip(".")
        return any(str(item.get("oid", "")).lstrip(".") == norm for item in prof.raw_oids)

    def _is_base_profile_threshold(self, dev: SimulatedDevice, rule_id: str) -> bool:
        prof = self.profiles.get(dev.profile_id)
        if prof is None:
            return False
        return any(r.id == rule_id for r in prof.thresholds)

    def _apply_persisted_device_state(self, dev: SimulatedDevice) -> None:
        saved = self._get_device_state(dev.id)
        if not saved:
            return
        for raw_oid in saved.get("custom_oids") or []:
            try:
                if not isinstance(raw_oid, dict) or "oid" not in raw_oid:
                    continue
                oid_str = str(raw_oid["oid"]).lstrip(".")
                if self._is_base_profile_oid(dev, oid_str):
                    continue
                dev.store.upsert(
                    oid=oid_str,
                    value=raw_oid.get("value", ""),
                    value_type=raw_oid.get("type", "OctetString"),
                    name=raw_oid.get("name", ""),
                    mib=raw_oid.get("mib", "CUSTOM-MIB"),
                    writable=bool(raw_oid.get("writable", True)),
                    pinned=bool(raw_oid.get("pinned", True)),
                    description=raw_oid.get("description", ""),
                    is_baseline=True,
                )
            except Exception as exc:
                logger.warning("Skipping invalid persisted custom OID for %s: %s", dev.id, exc)

        for rule_id in saved.get("deleted_threshold_ids") or []:
            dev.thresholds.pop(str(rule_id), None)

        for raw_rule in saved.get("thresholds") or []:
            try:
                if not isinstance(raw_rule, dict):
                    continue
                rule = ThresholdRule(**raw_rule)
                if rule.trap_template_id not in dev.traps:
                    continue
                if rule.recovery_trap_template_id and rule.recovery_trap_template_id not in dev.traps:
                    rule.recovery_trap_template_id = None
                rule.breached = False
                rule.last_value = None
                dev.thresholds[rule.id] = rule
            except Exception as exc:
                logger.warning("Skipping invalid persisted threshold for %s: %s", dev.id, exc)

    def _serialize_local_device(self, dev: SimulatedDevice) -> dict[str, Any]:
        return {
            "id": dev.id,
            "name": dev.name,
            "profile": dev.profile_id,
            "bind_ip": dev.bind_ip,
            "display_ip": dev.display_ip,
            "port": dev.port,
            "auto_start": dev.auto_start,
            "engine_id": dev.agent.engine_id,
            "snmp_v2": dev.agent.snmp_v2.model_dump(),
            "snmp_v3_users": [u.model_dump() for u in dev.agent.snmp_v3_users],
        }

    def _save_devices_config(self) -> None:
        if self.sim_mode == "hub":
            return
        cfg_file = self.config_dir / "devices.yaml"
        with file_lock(self.config_dir / ".devices.yaml.lock"):
            if self.sim_mode == "agent":
                # Serialize read-modify-write across sibling Docker agent containers
                existing: list[dict[str, Any]] = []
                if cfg_file.exists():
                    raw = yaml.safe_load(cfg_file.read_text(encoding="utf-8")) or {}
                    existing = list(raw.get("devices", []))
                by_id = {
                    item["id"]: dict(item)
                    for item in existing
                    if isinstance(item, dict) and "id" in item
                }
                for dev in self.local_devices.values():
                    prev = by_id.get(dev.id, {})
                    updated = self._serialize_local_device(dev)
                    # Container endpoints are fixed by docker-compose.yml; preserve existing YAML endpoint fields
                    if "bind_ip" in prev:
                        updated["bind_ip"] = prev["bind_ip"]
                    if "port" in prev:
                        updated["port"] = prev["port"]
                    if "docker_port" in prev:
                        updated["docker_port"] = prev["docker_port"]
                    by_id[dev.id] = updated
                atomic_write_text(
                    cfg_file,
                    yaml.safe_dump({"devices": list(by_id.values())}, sort_keys=False),
                )
                return

            items = [self._serialize_local_device(dev) for dev in self.local_devices.values()]
            atomic_write_text(cfg_file, yaml.safe_dump({"devices": items}, sort_keys=False))

    async def get_health(self) -> dict[str, Any]:
        if self.sim_mode == "hub":
            devices = await self.list_devices()
            reachable_agents = sum(1 for a in self._remote_agent_status.values() if a.get("reachable"))
            total_agents = len(self.hub_agents)
            overall = "ok" if reachable_agents == total_agents else "degraded"
            return {
                "status": overall,
                "mode": self.sim_mode,
                "device_count": len(devices),
                "running_count": sum(1 for d in devices if d.running),
                "trap_receiver_running": self.trap_receiver.running,
                "trap_receiver_port": self.trap_receiver_port,
                "agents": list(self._remote_agent_status.values()),
            }
        return {
            "status": "ok",
            "mode": self.sim_mode,
            "device_count": len(self.local_devices),
            "running_count": sum(1 for d in self.local_devices.values() if d.agent.running),
            "trap_receiver_running": self.trap_receiver.running,
            "trap_receiver_port": self.trap_receiver_port,
        }

    # ------------------------------------------------------------------
    # Event Streaming (WebSocket Pub/Sub)
    # ------------------------------------------------------------------
    def subscribe_ws(self) -> asyncio.Queue[dict[str, Any]]:
        q: asyncio.Queue[dict[str, Any]] = asyncio.Queue(maxsize=200)
        self._ws_queues.add(q)
        return q

    def unsubscribe_ws(self, q: asyncio.Queue[dict[str, Any]]) -> None:
        self._ws_queues.discard(q)

    def _publish_event(self, event_type: str, payload: Any) -> None:
        msg = {"type": event_type, "data": payload}
        for q in list(self._ws_queues):
            try:
                q.put_nowait(msg)
            except asyncio.QueueFull:
                try:
                    q.get_nowait()
                    q.put_nowait(msg)
                except Exception:
                    pass

    async def broadcast_telemetry(self) -> None:
        if not self._ws_queues:
            return
        summaries = [d.to_summary().model_dump() for d in self.local_devices.values()]
        self._publish_event("telemetry", summaries)

    def _handle_poll_event(self, event: PollEvent) -> None:
        dev = self.local_devices.get(event.device_id)
        if dev:
            dev.poll_count += 1
        self.poll_logs.appendleft(event)
        self._publish_event("poll", event.model_dump())

    def _handle_inbound_trap(self, entry: TrapLogEntry) -> None:
        self.trap_logs.appendleft(entry)
        self._publish_event("trap", entry.model_dump())

    # ------------------------------------------------------------------
    # Hub Proxy Helper (when SIM_MODE=hub)
    # ------------------------------------------------------------------
    async def _hub_proxy(
        self,
        device_id: str,
        method: str,
        path: str,
        json_body: Any = None,
        params: Optional[dict[str, Any]] = None,
    ):
        base = self.remote_agent_urls.get(device_id)
        if not base:
            await self._discover_remote_agents()
            base = self.remote_agent_urls.get(device_id)
        if not base:
            raise KeyError(f"Device '{device_id}' not found")
        async with self._make_hub_client(timeout=10.0) as client:
            resp = await client.request(
                method, f"{base}{path}", json=json_body, params=params
            )
            if resp.status_code >= 400:
                detail = resp.text
                try:
                    detail = resp.json().get("detail", detail)
                except Exception:
                    pass
                if resp.status_code == 404:
                    raise KeyError(str(detail))
                if resp.status_code == 409:
                    raise OSError(str(detail))
                raise ValueError(str(detail))
            return resp.json()

    # ------------------------------------------------------------------
    # Devices CRUD & Lifecycle
    # ------------------------------------------------------------------
    async def list_devices(self) -> list[DeviceSummary]:
        if self.sim_mode == "hub":
            return await self._discover_remote_agents()
        return [d.to_summary() for d in self.local_devices.values()]

    async def get_device_detail(self, device_id: str) -> DeviceDetail:
        if self.sim_mode == "hub":
            return DeviceDetail(**(await self._hub_proxy(device_id, "GET", f"/api/devices/{device_id}")))
        dev = self._require_local(device_id)
        return dev.to_detail()

    def _require_local(self, device_id: str) -> SimulatedDevice:
        dev = self.local_devices.get(device_id)
        if dev is None:
            raise KeyError(f"Device '{device_id}' not found")
        return dev

    @staticmethod
    def _endpoints_conflict(
        bind_a: str, port_a: int, bind_b: str, port_b: int
    ) -> bool:
        if port_a != port_b:
            return False
        norm_a = (bind_a or "0.0.0.0").strip()
        norm_b = (bind_b or "0.0.0.0").strip()
        return norm_a == norm_b or norm_a == "0.0.0.0" or norm_b == "0.0.0.0"

    def _find_conflicting_running(
        self, bind_ip: str, port: int, exclude_id: Optional[str] = None
    ) -> list[SimulatedDevice]:
        return [
            other
            for other in self.local_devices.values()
            if other.id != exclude_id
            and other.agent.running
            and self._endpoints_conflict(bind_ip, port, other.bind_ip, other.port)
        ]

    async def create_device(
        self, req: CreateDeviceRequest, persist: bool = True
    ) -> DeviceDetail:
        if self.sim_mode == "hub":
            raise ValueError(
                "Dynamic device creation is only supported in standalone mode; "
                "in Docker hub mode, add or remove device containers via docker-compose.yml."
            )
        if req.id in self.local_devices:
            raise ValueError(f"Device '{req.id}' already exists")
        prof = self.profiles.get(req.profile)
        if prof is None:
            raise ValueError(f"Profile '{req.profile}' not found")

        running_conflicts = self._find_conflicting_running(req.bind_ip, req.port)
        # On interactive API create with auto_start=True, reject binding onto an already-running endpoint
        if persist and req.auto_start and running_conflicts:
            holder = running_conflicts[0]
            raise OSError(
                f"UDP port {req.port} is already in use by running device '{holder.id}'"
            )

        store = prof.build_oid_store()
        # Keep sysName aligned with device id/name if default
        sys_name = store.get_entry("1.3.6.1.2.1.1.5.0")
        if sys_name is not None:
            sys_name.value = f"{req.id}.corp.local"
            sys_name.baseline_value = sys_name.value

        engine_id = req.engine_id or make_engine_id_hex(req.id)
        agent = SnmpDeviceAgent(
            device_id=req.id,
            device_name=req.name,
            bind_ip=req.bind_ip,
            port=req.port,
            store=store,
            snmp_v2=req.snmp_v2,
            snmp_v3_users=req.snmp_v3_users,
            engine_id=engine_id,
            on_poll=self._handle_poll_event,
        )
        should_start = req.auto_start
        if not persist and should_start and running_conflicts:
            names = ", ".join(c.id for c in running_conflicts)
            logger.warning(
                "Skipping auto-start for %s on %s:%d because %s already holds that endpoint; start it manually to switch",
                req.id,
                req.bind_ip,
                req.port,
                names,
            )
            should_start = False

        dev = SimulatedDevice(
            id=req.id,
            name=req.name,
            profile_id=prof.profile_id,
            vendor=prof.vendor,
            device_type=prof.device_type,
            platform=prof.platform,
            description=prof.description,
            sys_object_id=prof.sys_object_id,
            bind_ip=req.bind_ip,
            display_ip=req.display_ip,
            port=req.port,
            store=store,
            agent=agent,
            headline_metrics=copy.deepcopy(prof.headline_metrics),
            controls=copy.deepcopy(prof.controls),
            scenarios={s.id: copy.deepcopy(s) for s in prof.scenarios},
            traps={t.id: copy.deepcopy(t) for t in prof.traps},
            thresholds={r.id: copy.deepcopy(r) for r in prof.thresholds},
            auto_start=should_start,
        )

        self._apply_persisted_device_state(dev)

        # Bind UDP socket BEFORE registering in local_devices so bind failures leave no zombie device
        if should_start:
            await dev.agent.start()

        self.local_devices[req.id] = dev
        self._register_device_with_trap_receiver(dev)

        if persist:
            self._save_devices_config()
        self._publish_event("device_updated", dev.to_summary().model_dump())
        return dev.to_detail()

    async def update_device(
        self, device_id: str, req: DeviceUpdateRequest
    ) -> DeviceDetail:
        if self.sim_mode == "hub":
            data = await self._hub_proxy(
                device_id,
                "PATCH",
                f"/api/devices/{device_id}",
                req.model_dump(exclude_none=True),
            )
            detail = DeviceDetail(**data)
            self._publish_event("device_updated", DeviceSummary(**detail.model_dump()).model_dump())
            return detail

        dev = self._require_local(device_id)
        new_name = req.name.strip() if req.name is not None else dev.name
        if not new_name:
            raise ValueError("Device name cannot be empty")
        new_bind_ip = req.bind_ip.strip() if req.bind_ip is not None else dev.bind_ip
        new_display_ip = req.display_ip.strip() if req.display_ip is not None else dev.display_ip
        new_port = req.port if req.port is not None else dev.port

        if self.sim_mode == "agent" and (new_bind_ip != dev.bind_ip or new_port != dev.port):
            raise ValueError(
                "Cannot change bind_ip or UDP port in Docker agent mode; "
                "container listening endpoints are managed via docker-compose.yml."
            )

        # Check port conflicts against other running devices when this device is running
        if dev.agent.running:
            conflicts = self._find_conflicting_running(
                new_bind_ip, new_port, exclude_id=dev.id
            )
            if conflicts:
                raise OSError(
                    f"UDP port {new_port} is already in use by running device '{conflicts[0].id}'"
                )

        await dev.agent.reconfigure_endpoint(
            bind_ip=new_bind_ip,
            port=new_port,
            device_name=new_name,
        )
        dev.name = new_name
        dev.bind_ip = new_bind_ip
        dev.display_ip = new_display_ip
        dev.port = new_port
        if req.auto_start is not None:
            dev.auto_start = req.auto_start

        self._save_devices_config()
        self._publish_event("device_updated", dev.to_summary().model_dump())
        return dev.to_detail()

    async def delete_device(self, device_id: str) -> None:
        if self.sim_mode == "hub":
            raise ValueError(
                "Dynamic device deletion is only supported in standalone mode; "
                "in Docker hub mode, manage device containers via docker-compose.yml."
            )
        dev = self._require_local(device_id)
        self._cancel_all_scenario_automations(dev)
        await dev.agent.stop()
        del self.local_devices[device_id]
        self._delete_device_state(device_id)
        self._sync_trap_receiver_credentials()
        self._save_devices_config()
        self._publish_event("device_deleted", {"id": device_id})

    async def start_device(
        self, device_id: str, auto_stop_conflicting: bool = True
    ) -> DeviceSummary:
        if self.sim_mode == "hub":
            summary = DeviceSummary(
                **(
                    await self._hub_proxy(
                        device_id, "POST", f"/api/devices/{device_id}/start"
                    )
                )
            )
            self._publish_event("device_updated", summary.model_dump())
            return summary
        dev = self._require_local(device_id)
        if dev.agent.running:
            return dev.to_summary()

        conflicts = self._find_conflicting_running(
            dev.bind_ip, dev.port, exclude_id=dev.id
        )
        if conflicts and not auto_stop_conflicting:
            holder = conflicts[0]
            raise OSError(
                f"UDP {dev.bind_ip}:{dev.port} is already in use by {holder.name} ({holder.id})"
            )

        stopped: list[tuple[SimulatedDevice, bool]] = []
        for other in conflicts:
            logger.info(
                "Auto-stopping SNMP agent %s on %s:%d so %s can bind",
                other.id,
                other.bind_ip,
                other.port,
                dev.id,
            )
            prev_auto = other.auto_start
            await other.agent.stop()
            other.auto_start = False
            stopped.append((other, prev_auto))
            self._publish_event("device_updated", other.to_summary().model_dump())

        try:
            await dev.agent.start()
        except OSError:
            for other, prev_auto in stopped:
                other.auto_start = prev_auto
                try:
                    await other.agent.start()
                    self._publish_event(
                        "device_updated", other.to_summary().model_dump()
                    )
                except Exception:
                    pass
            raise

        if stopped:
            dev.auto_start = True
            self._save_devices_config()
        summary = dev.to_summary()
        self._publish_event("device_updated", summary.model_dump())
        return summary

    async def stop_device(self, device_id: str) -> DeviceSummary:
        if self.sim_mode == "hub":
            summary = DeviceSummary(**(await self._hub_proxy(device_id, "POST", f"/api/devices/{device_id}/stop")))
            self._publish_event("device_updated", summary.model_dump())
            return summary
        dev = self._require_local(device_id)
        await dev.agent.stop()
        summary = dev.to_summary()
        self._publish_event("device_updated", summary.model_dump())
        return summary

    async def set_port_mode(self, req: PortModeRequest) -> list[DeviceSummary]:
        if self.sim_mode != "standalone":
            raise ValueError("Port mode switching is only supported in standalone mode")

        devices = list(self.local_devices.values())
        if not devices:
            return []

        if req.mode == "single_161" and req.active_device_id:
            if req.active_device_id not in self.local_devices:
                raise KeyError(f"Device '{req.active_device_id}' not found")

        snapshot = [(d, d.port, d.auto_start, d.agent.running) for d in devices]

        for d in devices:
            if d.agent.running:
                await d.agent.stop()

        try:
            if req.mode == "single_161":
                target = None
                if req.active_device_id:
                    target = self.local_devices[req.active_device_id]
                else:
                    for d, _, _, was_running in snapshot:
                        if was_running:
                            target = d
                            break
                    if target is None:
                        target = devices[0]

                for d in devices:
                    d.port = req.standard_port
                    d.agent.port = req.standard_port
                    d.auto_start = d.id == target.id

                try:
                    await target.agent.start()
                except OSError as exc:
                    raise OSError(
                        f"Could not bind UDP port {req.standard_port} ({exc}). "
                        f"Ensure no OS SNMP service is holding port {req.standard_port} "
                        f"and the process has permission to bind it."
                    ) from exc
            else:
                for idx, d in enumerate(devices):
                    new_port = req.base_port + idx
                    d.port = new_port
                    d.agent.port = new_port
                    d.auto_start = True
                for d in devices:
                    await d.agent.start()
        except OSError:
            for d in devices:
                if d.agent.running:
                    await d.agent.stop()
            for d, old_port, old_auto, _ in snapshot:
                d.port = old_port
                d.agent.port = old_port
                d.auto_start = old_auto
            for d, _, _, was_running in snapshot:
                if was_running:
                    try:
                        await d.agent.start()
                    except Exception:
                        pass
            raise

        self._save_devices_config()
        summaries = [d.to_summary() for d in devices]
        self._publish_event("telemetry", [s.model_dump() for s in summaries])
        return summaries

    async def update_credentials(
        self, device_id: str, req: DeviceCredentialsUpdate
    ) -> DeviceSummary:
        if self.sim_mode == "hub":
            summary = DeviceSummary(
                **(await self._hub_proxy(device_id, "PUT", f"/api/devices/{device_id}/credentials", req.model_dump()))
            )
            await self._discover_remote_agents()
            self._publish_event("device_updated", summary.model_dump())
            return summary
        dev = self._require_local(device_id)

        # Preserve existing stored secrets when callers submit the redacted mask placeholder
        resolved_v2 = req.snmp_v2
        if resolved_v2 is not None and is_masked_secret(resolved_v2.write_community):
            resolved_v2 = resolved_v2.model_copy(
                update={"write_community": dev.agent.snmp_v2.write_community}
            )

        resolved_v3: Optional[list[SnmpV3User]] = None
        if req.snmp_v3_users is not None:
            existing_by_name = {u.username: u for u in dev.agent.snmp_v3_users}
            resolved_v3 = []
            for u in req.snmp_v3_users:
                prev = existing_by_name.get(u.username)
                auth_key = u.auth_key
                priv_key = u.priv_key
                if is_masked_secret(auth_key):
                    if prev is not None:
                        auth_key = prev.auth_key
                    elif u.auth_protocol != "NONE":
                        raise ValueError(
                            f"New SNMPv3 user '{u.username}' requires a valid auth_key"
                        )
                if is_masked_secret(priv_key):
                    if prev is not None:
                        priv_key = prev.priv_key
                    elif u.priv_protocol != "NONE":
                        raise ValueError(
                            f"New SNMPv3 user '{u.username}' requires a valid priv_key"
                        )
                resolved_v3.append(
                    u.model_copy(update={"auth_key": auth_key, "priv_key": priv_key})
                )

        await dev.agent.reload_credentials(
            snmp_v2=resolved_v2,
            snmp_v3_users=resolved_v3,
            engine_id=req.engine_id,
        )
        logger.info(
            "Reloaded SNMP credentials for %s (v2c=%s, v3_users=%d, EngineID=%s)",
            device_id,
            dev.agent.snmp_v2.enabled,
            len(dev.agent.snmp_v3_users),
            dev.agent.engine_id,
        )
        self._sync_trap_receiver_credentials()
        self._save_devices_config()
        summary = dev.to_summary()
        self._publish_event("device_updated", summary.model_dump())
        return summary

    async def get_poll_logs(
        self, device_id: str = "", status: str = "", limit: int = 200
    ) -> list[PollEvent]:
        if self.sim_mode == "hub":
            if not self.hub_agents:
                return []
            params: dict[str, Any] = {"limit": limit}
            if device_id:
                params["device_id"] = device_id
            if status:
                params["status"] = status

            async def _fetch_polls(client: httpx.AsyncClient, base_url: str) -> list[PollEvent]:
                try:
                    resp = await client.get(f"{base_url.rstrip('/')}/api/devices/logs/polls", params=params)
                    if resp.status_code == 200:
                        return [PollEvent(**item) for item in resp.json()]
                except Exception:
                    pass
                return []

            async with self._make_hub_client(timeout=4.0) as client:
                batches = await asyncio.gather(
                    *(_fetch_polls(client, u) for u in self.hub_agents)
                )
            merged: list[PollEvent] = []
            for batch in batches:
                merged.extend(batch)
            merged.sort(key=lambda e: e.timestamp, reverse=True)
            return merged[:limit]

        logs = list(self.poll_logs)
        if device_id:
            logs = [e for e in logs if e.device_id == device_id]
        if status:
            logs = [e for e in logs if e.status == status]
        return logs[:limit]

    async def clear_poll_logs(self) -> None:
        self.poll_logs.clear()
        if self.sim_mode == "hub" and self.hub_agents:
            async def _clear_one(client: httpx.AsyncClient, base_url: str) -> None:
                try:
                    await client.delete(f"{base_url.rstrip('/')}/api/devices/logs/polls")
                except Exception:
                    pass

            async with self._make_hub_client(timeout=4.0) as client:
                await asyncio.gather(*(_clear_one(client, u) for u in self.hub_agents))

    async def tail_agent_log(
        self, agent_id: str, file: str = "snmp_traffic", lines: int = 200
    ) -> dict[str, Any]:
        return await self._hub_proxy(
            agent_id,
            "GET",
            "/api/logs/tail",
            params={"file": file, "lines": lines},
        )

    async def update_chaos(self, device_id: str, req: DeviceChaosUpdate) -> DeviceDetail:
        if self.sim_mode == "hub":
            data = await self._hub_proxy(
                device_id,
                "PUT",
                f"/api/devices/{device_id}/chaos",
                req.model_dump(),
            )
            return DeviceDetail(**data)
        dev = self._require_local(device_id)
        dev.agent.update_chaos(req)
        self._publish_event("device_updated", dev.to_summary().model_dump())
        return dev.to_detail()

    # ------------------------------------------------------------------
    # OID Browser & Quick Controls Manipulation
    # ------------------------------------------------------------------
    async def list_oids(
        self, device_id: str, search: str = "", prefix: str = ""
    ) -> list[OidEntryModel]:
        if self.sim_mode == "hub":
            data = await self._hub_proxy(
                device_id, "GET", f"/api/devices/{device_id}/oids?search={search}&prefix={prefix}"
            )
            return [OidEntryModel(**x) for x in data]
        dev = self._require_local(device_id)
        return dev.store.export_models(search=search, prefix=prefix)

    async def upsert_oid(self, device_id: str, req: OidUpsertRequest) -> OidEntryModel:
        if self.sim_mode == "hub":
            data = await self._hub_proxy(
                device_id, "PUT", f"/api/devices/{device_id}/oids", req.model_dump()
            )
            return OidEntryModel(**data)
        dev = self._require_local(device_id)
        entry = dev.store.upsert(
            oid=req.oid,
            value=req.value,
            value_type=req.type,
            name=req.name,
            mib=req.mib,
            writable=req.writable,
            pinned=req.pinned,
            description=req.description,
        )
        # Hybrid persistence: persist custom OIDs (not defined in base profile); profile overrides stay ephemeral
        if not self._is_base_profile_oid(dev, entry.oid_str):
            saved_payload = {
                "oid": entry.oid_str,
                "name": entry.name,
                "mib": entry.mib,
                "type": entry.value_type,
                "value": entry.value,
                "writable": entry.writable,
                "pinned": entry.pinned,
                "description": entry.description,
            }

            def _save_oid(state: dict[str, Any]) -> None:
                items = [
                    x
                    for x in (state.get("custom_oids") or [])
                    if isinstance(x, dict) and str(x.get("oid", "")).lstrip(".") != entry.oid_str
                ]
                items.append(saved_payload)
                state["custom_oids"] = items

            self._mutate_device_state(device_id, _save_oid)
        await self.evaluate_thresholds(device_id, target_oids={entry.oid_str})
        self._publish_event("device_updated", dev.to_summary().model_dump())
        return OidEntryModel(
            oid=entry.oid_str,
            name=entry.name,
            mib=entry.mib,
            type=entry.value_type,
            value=dev.store.get_live_value(entry),
            baseline_value=entry.baseline_value,
            writable=entry.writable,
            pinned=entry.pinned,
            description=entry.description,
            generator=entry.generator,
        )

    async def unpin_oid(self, device_id: str, oid: str) -> OidEntryModel:
        if self.sim_mode == "hub":
            data = await self._hub_proxy(
                device_id, "POST", f"/api/devices/{device_id}/oids/{oid}/unpin"
            )
            entry_model = OidEntryModel(**data)
            try:
                summary = DeviceSummary(
                    **(await self._hub_proxy(device_id, "GET", f"/api/devices/{device_id}"))
                )
                self._publish_event("device_updated", summary.model_dump())
            except Exception:
                pass
            return entry_model
        dev = self._require_local(device_id)
        entry = dev.store.unpin(oid)
        if entry.generator is None:
            restored = dev.store.restore_oid_baseline(oid)
            if restored is not None:
                entry = restored
        await self.evaluate_thresholds(device_id, target_oids={entry.oid_str})
        self._publish_event("device_updated", dev.to_summary().model_dump())
        return OidEntryModel(
            oid=entry.oid_str,
            name=entry.name,
            mib=entry.mib,
            type=entry.value_type,
            value=dev.store.get_live_value(entry),
            baseline_value=entry.baseline_value,
            writable=entry.writable,
            pinned=entry.pinned,
            description=entry.description,
            generator=entry.generator,
        )

    async def delete_oid(self, device_id: str, oid: str) -> bool:
        if self.sim_mode == "hub":
            res = await self._hub_proxy(device_id, "DELETE", f"/api/devices/{device_id}/oids/{oid}")
            return bool(res.get("deleted"))
        dev = self._require_local(device_id)
        deleted = dev.store.delete(oid)
        if deleted and not self._is_base_profile_oid(dev, oid):
            norm = oid.lstrip(".")

            def _remove_oid(state: dict[str, Any]) -> None:
                items = [
                    x
                    for x in (state.get("custom_oids") or [])
                    if isinstance(x, dict) and str(x.get("oid", "")).lstrip(".") != norm
                ]
                if items:
                    state["custom_oids"] = items
                else:
                    state.pop("custom_oids", None)

            self._mutate_device_state(device_id, _remove_oid)
        return deleted

    async def update_control(
        self, device_id: str, control_id: str, req: ControlUpdateRequest
    ) -> DeviceDetail:
        if self.sim_mode == "hub":
            data = await self._hub_proxy(
                device_id,
                "POST",
                f"/api/devices/{device_id}/controls/{control_id}",
                req.model_dump(),
            )
            return DeviceDetail(**data)

        dev = self._require_local(device_id)
        ctrl = next((c for c in dev.controls if c.id == control_id), None)
        if ctrl is None:
            raise KeyError(f"Control '{control_id}' not found on {device_id}")

        if ctrl.controls_rate_mbps:
            bytes_per_sec = float(req.value) * 1_000_000.0 / 8.0
            targets = ctrl.rate_oids or [ctrl.oid]
            for roid in targets:
                entry = dev.store.get_entry(roid)
                if entry and entry.generator:
                    entry.generator.rate_per_sec = bytes_per_sec
        else:
            dev.store.set_value(ctrl.oid, req.value, pin=req.pin)
            for loid in ctrl.linked_oids:
                if dev.store.get_entry(loid):
                    dev.store.set_value(loid, req.value, pin=req.pin)

        # Optionally emit coupled trap on toggle transitions
        if req.emit_trap:
            trap_id = None
            if str(req.value) == str(ctrl.on_value) and ctrl.on_trap_id:
                trap_id = ctrl.on_trap_id
            elif str(req.value) == str(ctrl.off_value) and ctrl.off_trap_id:
                trap_id = ctrl.off_trap_id
            if trap_id and trap_id in dev.traps:
                await self.send_template_trap(
                    TrapSendRequest(device_id=device_id, template_id=trap_id)
                )

        if not ctrl.controls_rate_mbps:
            touched = {ctrl.oid.lstrip("."), *(loid.lstrip(".") for loid in ctrl.linked_oids)}
            await self.evaluate_thresholds(device_id, target_oids=touched)

        self._publish_event("device_updated", dev.to_summary().model_dump())
        return dev.to_detail()

    # ------------------------------------------------------------------
    # Fault Scenarios, Auto-Recovery & Flapping
    # ------------------------------------------------------------------
    def _cancel_scenario_automation(self, dev: SimulatedDevice, scenario_id: str) -> None:
        auto = dev.scenario_automations.pop(scenario_id, None)
        if auto is not None and not auto.task.done():
            auto.task.cancel()

    def _cancel_all_scenario_automations(self, dev: SimulatedDevice) -> None:
        for sc_id in list(dev.scenario_automations.keys()):
            self._cancel_scenario_automation(dev, sc_id)

    def _apply_scenario_fault_state(self, dev: SimulatedDevice, sc: ScenarioDefinition) -> None:
        for action in sc.actions:
            if dev.store.get_entry(action.oid) is not None:
                dev.store.set_value(
                    action.oid,
                    action.value,
                    pin=action.pin,
                    rate_per_sec=action.rate_per_sec,
                )
        dev.active_scenarios.add(sc.id)
        # Prevent duplicate trap when a threshold rule maps to the same trap template
        if sc.trap_template_id:
            for rule in dev.thresholds.values():
                if rule.enabled and rule.trap_template_id == sc.trap_template_id:
                    entry = dev.store.get_entry(rule.oid)
                    if entry is not None:
                        try:
                            val = float(dev.store.get_live_value(entry))
                            if _compare_threshold(val, rule.operator, rule.threshold):
                                rule.breached = True
                                rule.last_value = val
                        except (TypeError, ValueError):
                            pass

    async def _apply_scenario_recovery_state(
        self, dev: SimulatedDevice, sc: ScenarioDefinition
    ) -> list[TrapLogEntry]:
        for action in sc.actions:
            dev.store.restore_oid_baseline(action.oid)
        dev.active_scenarios.discard(sc.id)
        # Prevent duplicate recovery trap when a threshold rule maps to the same recovery template
        if sc.recovery_trap_template_id:
            for rule in dev.thresholds.values():
                if (
                    rule.enabled
                    and rule.breached
                    and rule.recovery_trap_template_id == sc.recovery_trap_template_id
                ):
                    entry = dev.store.get_entry(rule.oid)
                    if entry is not None:
                        try:
                            val = float(dev.store.get_live_value(entry))
                            if not _compare_threshold(val, rule.operator, rule.threshold):
                                rule.breached = False
                                rule.last_value = val
                        except (TypeError, ValueError):
                            pass
        return await self.evaluate_thresholds(dev.id)

    async def _run_auto_recover(
        self,
        device_id: str,
        scenario_id: str,
        duration_sec: int,
        emit_trap: bool,
        destination_ids: Optional[list[str]],
    ) -> None:
        try:
            await asyncio.sleep(duration_sec)
            dev = self.local_devices.get(device_id)
            if dev is None:
                return
            sc = dev.scenarios.get(scenario_id)
            if sc is None:
                return
            dev.scenario_automations.pop(scenario_id, None)
            await self._apply_scenario_recovery_state(dev, sc)
            if (
                emit_trap
                and sc.recovery_trap_template_id
                and sc.recovery_trap_template_id in dev.traps
            ):
                await self.send_template_trap(
                    TrapSendRequest(
                        device_id=device_id,
                        template_id=sc.recovery_trap_template_id,
                        destination_ids=destination_ids,
                    )
                )
            logger.info("Auto-recovered scenario %s on %s after %ds", scenario_id, device_id, duration_sec)
            self._publish_event("device_updated", dev.to_summary().model_dump())
        except asyncio.CancelledError:
            pass
        except Exception as exc:
            logger.warning("Auto-recover task error for %s/%s: %s", device_id, scenario_id, exc)

    async def _run_flap_loop(
        self,
        device_id: str,
        scenario_id: str,
        flap_interval_sec: int,
        duration_sec: Optional[int],
        emit_trap: bool,
        destination_ids: Optional[list[str]],
    ) -> None:
        end_mono = (time.monotonic() + duration_sec) if duration_sec else None
        try:
            while True:
                if end_mono is not None:
                    remaining = end_mono - time.monotonic()
                    if remaining <= 0:
                        break
                    sleep_for = min(float(flap_interval_sec), remaining)
                else:
                    sleep_for = float(flap_interval_sec)

                await asyncio.sleep(sleep_for)

                dev = self.local_devices.get(device_id)
                if dev is None:
                    return
                sc = dev.scenarios.get(scenario_id)
                auto = dev.scenario_automations.get(scenario_id)
                if sc is None or auto is None:
                    return

                if end_mono is not None and time.monotonic() >= end_mono:
                    break

                if scenario_id in dev.active_scenarios:
                    # Transition fault -> recovered
                    await self._apply_scenario_recovery_state(dev, sc)
                    auto.flap_count += 1
                    if (
                        emit_trap
                        and sc.recovery_trap_template_id
                        and sc.recovery_trap_template_id in dev.traps
                    ):
                        await self.send_template_trap(
                            TrapSendRequest(
                                device_id=device_id,
                                template_id=sc.recovery_trap_template_id,
                                destination_ids=destination_ids,
                            )
                        )
                else:
                    # Transition recovered -> fault
                    self._apply_scenario_fault_state(dev, sc)
                    await self.evaluate_thresholds(dev.id)
                    auto.flap_count += 1
                    if emit_trap and sc.trap_template_id and sc.trap_template_id in dev.traps:
                        await self.send_template_trap(
                            TrapSendRequest(
                                device_id=device_id,
                                template_id=sc.trap_template_id,
                                destination_ids=destination_ids,
                            )
                        )
                self._publish_event("device_updated", dev.to_summary().model_dump())

            # Duration elapsed: ensure scenario is cleanly recovered
            dev = self.local_devices.get(device_id)
            if dev is not None:
                dev.scenario_automations.pop(scenario_id, None)
                sc = dev.scenarios.get(scenario_id)
                if sc is not None:
                    was_active = scenario_id in dev.active_scenarios
                    await self._apply_scenario_recovery_state(dev, sc)
                    if (
                        was_active
                        and emit_trap
                        and sc.recovery_trap_template_id
                        and sc.recovery_trap_template_id in dev.traps
                    ):
                        await self.send_template_trap(
                            TrapSendRequest(
                                device_id=device_id,
                                template_id=sc.recovery_trap_template_id,
                                destination_ids=destination_ids,
                            )
                        )
                self._publish_event("device_updated", dev.to_summary().model_dump())
        except asyncio.CancelledError:
            pass
        except Exception as exc:
            logger.warning("Flap task error for %s/%s: %s", device_id, scenario_id, exc)

    async def list_scenarios(self, device_id: str) -> list[ScenarioDefinition]:
        if self.sim_mode == "hub":
            data = await self._hub_proxy(device_id, "GET", f"/api/devices/{device_id}/scenarios")
            return [ScenarioDefinition(**x) for x in data]
        dev = self._require_local(device_id)
        out = []
        for s in dev.scenarios.values():
            sc = copy.deepcopy(s)
            sc.active = s.id in dev.active_scenarios
            auto = dev.scenario_automations.get(s.id)
            if auto is not None:
                sc.auto_recover_at = auto.auto_recover_at
                sc.flapping = auto.flapping
                sc.flap_interval_sec = auto.flap_interval_sec
                sc.flap_count = auto.flap_count
            for action in sc.actions:
                entry = dev.store.get_entry(action.oid)
                if entry is not None:
                    action.name = entry.name or None
                    action.mib = entry.mib or None
            if sc.trap_template_id and sc.trap_template_id in dev.traps:
                sc.trap_oid = dev.traps[sc.trap_template_id].trap_oid
            if sc.recovery_trap_template_id and sc.recovery_trap_template_id in dev.traps:
                sc.recovery_trap_oid = dev.traps[sc.recovery_trap_template_id].trap_oid
            out.append(sc)
        return out

    async def trigger_scenario(
        self, device_id: str, scenario_id: str, req: ScenarioTriggerRequest
    ) -> dict[str, Any]:
        if self.sim_mode == "hub":
            res = await self._hub_proxy(
                device_id,
                "POST",
                f"/api/devices/{device_id}/scenarios/{scenario_id}/trigger",
                req.model_dump(),
            )
            for t in res.get("traps_sent", []):
                entry = TrapLogEntry(**t)
                self.trap_logs.appendleft(entry)
                self._publish_event("trap", entry.model_dump())
            return res
        dev = self._require_local(device_id)
        sc = dev.scenarios.get(scenario_id)
        if sc is None:
            raise KeyError(f"Scenario '{scenario_id}' not found on {device_id}")

        self._cancel_scenario_automation(dev, scenario_id)
        self._apply_scenario_fault_state(dev, sc)
        threshold_traps = await self.evaluate_thresholds(device_id)

        trap_logs: list[TrapLogEntry] = list(threshold_traps)
        if req.emit_trap and sc.trap_template_id and sc.trap_template_id in dev.traps:
            trap_logs.extend(
                await self.send_template_trap(
                    TrapSendRequest(
                        device_id=device_id,
                        template_id=sc.trap_template_id,
                        destination_ids=req.destination_ids,
                    )
                )
            )

        auto_recover_at: Optional[str] = None
        if req.duration_sec:
            auto_recover_at = (
                datetime.datetime.now(datetime.timezone.utc)
                + datetime.timedelta(seconds=req.duration_sec)
            ).isoformat()

        if req.flap_interval_sec:
            task = asyncio.create_task(
                self._run_flap_loop(
                    device_id=device_id,
                    scenario_id=scenario_id,
                    flap_interval_sec=req.flap_interval_sec,
                    duration_sec=req.duration_sec,
                    emit_trap=req.emit_trap,
                    destination_ids=req.destination_ids,
                ),
                name=f"flap-{device_id}-{scenario_id}",
            )
            dev.scenario_automations[scenario_id] = ScenarioAutomationState(
                task=task,
                flapping=True,
                flap_interval_sec=req.flap_interval_sec,
                auto_recover_at=auto_recover_at,
                flap_count=0,
            )
        elif req.duration_sec:
            task = asyncio.create_task(
                self._run_auto_recover(
                    device_id=device_id,
                    scenario_id=scenario_id,
                    duration_sec=req.duration_sec,
                    emit_trap=req.emit_trap,
                    destination_ids=req.destination_ids,
                ),
                name=f"autorecover-{device_id}-{scenario_id}",
            )
            dev.scenario_automations[scenario_id] = ScenarioAutomationState(
                task=task,
                flapping=False,
                auto_recover_at=auto_recover_at,
            )

        self._publish_event("device_updated", dev.to_summary().model_dump())
        return {
            "device": dev.to_detail().model_dump(),
            "scenario_id": scenario_id,
            "active": True,
            "flapping": bool(req.flap_interval_sec),
            "auto_recover_at": auto_recover_at,
            "traps_sent": [t.model_dump() for t in trap_logs],
        }

    async def recover_scenario(
        self, device_id: str, scenario_id: str, req: ScenarioTriggerRequest
    ) -> dict[str, Any]:
        if self.sim_mode == "hub":
            res = await self._hub_proxy(
                device_id,
                "POST",
                f"/api/devices/{device_id}/scenarios/{scenario_id}/recover",
                req.model_dump(),
            )
            for t in res.get("traps_sent", []):
                entry = TrapLogEntry(**t)
                self.trap_logs.appendleft(entry)
                self._publish_event("trap", entry.model_dump())
            return res
        dev = self._require_local(device_id)
        sc = dev.scenarios.get(scenario_id)
        if sc is None:
            raise KeyError(f"Scenario '{scenario_id}' not found on {device_id}")

        self._cancel_scenario_automation(dev, scenario_id)
        threshold_traps = await self._apply_scenario_recovery_state(dev, sc)

        trap_logs: list[TrapLogEntry] = list(threshold_traps)
        if (
            req.emit_trap
            and sc.recovery_trap_template_id
            and sc.recovery_trap_template_id in dev.traps
        ):
            trap_logs.extend(
                await self.send_template_trap(
                    TrapSendRequest(
                        device_id=device_id,
                        template_id=sc.recovery_trap_template_id,
                        destination_ids=req.destination_ids,
                    )
                )
            )

        self._publish_event("device_updated", dev.to_summary().model_dump())
        return {
            "device": dev.to_detail().model_dump(),
            "scenario_id": scenario_id,
            "active": False,
            "traps_sent": [t.model_dump() for t in trap_logs],
        }

    async def reset_device_baseline(self, device_id: str) -> DeviceDetail:
        if self.sim_mode == "hub":
            return DeviceDetail(
                **(await self._hub_proxy(device_id, "POST", f"/api/devices/{device_id}/reset"))
            )
        dev = self._require_local(device_id)
        self._cancel_all_scenario_automations(dev)
        dev.store.restore_all_baselines()
        dev.active_scenarios.clear()
        for rule in dev.thresholds.values():
            rule.breached = False
        self._publish_event("device_updated", dev.to_summary().model_dump())
        return dev.to_detail()

    # ------------------------------------------------------------------
    # Threshold-Triggered Traps
    # ------------------------------------------------------------------
    def _enrich_threshold(self, dev: SimulatedDevice, rule: ThresholdRule) -> ThresholdRule:
        out = copy.deepcopy(rule)
        entry = dev.store.get_entry(out.oid)
        if entry is not None:
            out.oid_name = entry.name or None
            try:
                out.last_value = float(dev.store.get_live_value(entry))
            except (TypeError, ValueError):
                pass
        if out.trap_template_id in dev.traps:
            out.trap_oid = dev.traps[out.trap_template_id].trap_oid
        if out.recovery_trap_template_id and out.recovery_trap_template_id in dev.traps:
            out.recovery_trap_oid = dev.traps[out.recovery_trap_template_id].trap_oid
        return out

    async def list_thresholds(self, device_id: str) -> list[ThresholdRule]:
        if self.sim_mode == "hub":
            data = await self._hub_proxy(device_id, "GET", f"/api/devices/{device_id}/thresholds")
            return [ThresholdRule(**x) for x in data]
        dev = self._require_local(device_id)
        return [self._enrich_threshold(dev, r) for r in dev.thresholds.values()]

    async def upsert_threshold(
        self, device_id: str, req: ThresholdRuleUpsertRequest
    ) -> ThresholdRule:
        if self.sim_mode == "hub":
            data = await self._hub_proxy(
                device_id,
                "PUT",
                f"/api/devices/{device_id}/thresholds",
                req.model_dump(),
            )
            return ThresholdRule(**data)
        dev = self._require_local(device_id)
        if req.trap_template_id not in dev.traps:
            raise ValueError(f"Trap template '{req.trap_template_id}' not found on {device_id}")
        if req.recovery_trap_template_id and req.recovery_trap_template_id not in dev.traps:
            raise ValueError(
                f"Recovery trap template '{req.recovery_trap_template_id}' not found on {device_id}"
            )
        rule_id = (req.id or "").strip() or f"thr-{uuid.uuid4().hex[:8]}"
        existing = dev.thresholds.get(rule_id)
        rule = ThresholdRule(
            id=rule_id,
            name=req.name,
            oid=req.oid.lstrip("."),
            operator=req.operator,
            threshold=req.threshold,
            trap_template_id=req.trap_template_id,
            recovery_trap_template_id=req.recovery_trap_template_id or None,
            cooldown_sec=req.cooldown_sec,
            enabled=req.enabled,
            breached=existing.breached if existing else False,
            last_triggered_at=existing.last_triggered_at if existing else None,
            trigger_count=existing.trigger_count if existing else 0,
        )
        dev.thresholds[rule_id] = rule
        saved_rule = {
            "id": rule.id,
            "name": rule.name,
            "oid": rule.oid,
            "operator": rule.operator,
            "threshold": rule.threshold,
            "trap_template_id": rule.trap_template_id,
            "recovery_trap_template_id": rule.recovery_trap_template_id,
            "cooldown_sec": rule.cooldown_sec,
            "enabled": rule.enabled,
        }

        def _save_rule(state: dict[str, Any]) -> None:
            rules = [
                x
                for x in (state.get("thresholds") or [])
                if isinstance(x, dict) and x.get("id") != rule.id
            ]
            rules.append(saved_rule)
            state["thresholds"] = rules
            deleted_ids = [
                str(x)
                for x in (state.get("deleted_threshold_ids") or [])
                if str(x) != rule.id
            ]
            if deleted_ids:
                state["deleted_threshold_ids"] = deleted_ids
            else:
                state.pop("deleted_threshold_ids", None)

        self._mutate_device_state(device_id, _save_rule)
        await self.evaluate_thresholds(device_id, target_oids={rule.oid})
        return self._enrich_threshold(dev, dev.thresholds[rule_id])

    async def delete_threshold(self, device_id: str, rule_id: str) -> bool:
        if self.sim_mode == "hub":
            res = await self._hub_proxy(
                device_id, "DELETE", f"/api/devices/{device_id}/thresholds/{rule_id}"
            )
            return bool(res.get("deleted"))
        dev = self._require_local(device_id)
        if rule_id not in dev.thresholds:
            return False
        del dev.thresholds[rule_id]
        dev.threshold_last_fired_mono.pop(rule_id, None)
        is_base = self._is_base_profile_threshold(dev, rule_id)

        def _remove_rule(state: dict[str, Any]) -> None:
            rules = [
                x
                for x in (state.get("thresholds") or [])
                if isinstance(x, dict) and x.get("id") != rule_id
            ]
            if rules:
                state["thresholds"] = rules
            else:
                state.pop("thresholds", None)
            if is_base:
                deleted_ids = [str(x) for x in (state.get("deleted_threshold_ids") or [])]
                if rule_id not in deleted_ids:
                    deleted_ids.append(rule_id)
                state["deleted_threshold_ids"] = deleted_ids

        self._mutate_device_state(device_id, _remove_rule)
        return True

    async def evaluate_thresholds(
        self, device_id: str, target_oids: Optional[set[str]] = None
    ) -> list[TrapLogEntry]:
        dev = self.local_devices.get(device_id)
        if dev is None or not dev.thresholds:
            return []
        fired: list[TrapLogEntry] = []
        now_mono = time.monotonic()
        for rule in list(dev.thresholds.values()):
            if not rule.enabled:
                continue
            clean_oid = rule.oid.lstrip(".")
            if target_oids is not None and clean_oid not in target_oids:
                continue
            entry = dev.store.get_entry(clean_oid)
            if entry is None:
                continue
            try:
                val = float(dev.store.get_live_value(entry))
            except (TypeError, ValueError):
                continue
            rule.last_value = val
            is_breached = _compare_threshold(val, rule.operator, rule.threshold)

            if is_breached and not rule.breached:
                last_mono = dev.threshold_last_fired_mono.get(rule.id, -1e9)
                if rule.cooldown_sec == 0 or (now_mono - last_mono) >= rule.cooldown_sec:
                    rule.breached = True
                    rule.trigger_count += 1
                    rule.last_triggered_at = datetime.datetime.now(
                        datetime.timezone.utc
                    ).isoformat()
                    dev.threshold_last_fired_mono[rule.id] = now_mono
                    if rule.trap_template_id in dev.traps:
                        logger.info(
                            "Threshold '%s' breached on %s (OID .%s = %s %s %s) -> trap %s",
                            rule.name,
                            device_id,
                            clean_oid,
                            val,
                            rule.operator,
                            rule.threshold,
                            rule.trap_template_id,
                        )
                        logs = await self.send_template_trap(
                            TrapSendRequest(
                                device_id=device_id,
                                template_id=rule.trap_template_id,
                            )
                        )
                        fired.extend(logs)
            elif not is_breached and rule.breached:
                rule.breached = False
                if rule.recovery_trap_template_id and rule.recovery_trap_template_id in dev.traps:
                    logger.info(
                        "Threshold '%s' cleared on %s (OID .%s = %s) -> recovery trap %s",
                        rule.name,
                        device_id,
                        clean_oid,
                        val,
                        rule.recovery_trap_template_id,
                    )
                    logs = await self.send_template_trap(
                        TrapSendRequest(
                            device_id=device_id,
                            template_id=rule.recovery_trap_template_id,
                        )
                    )
                    fired.extend(logs)
        return fired

    async def evaluate_all_thresholds(self) -> None:
        for dev_id, dev in list(self.local_devices.items()):
            if dev.agent.running and dev.thresholds:
                try:
                    await self.evaluate_thresholds(dev_id)
                except Exception as exc:
                    logger.debug("Threshold evaluation error on %s: %s", dev_id, exc)

    # ------------------------------------------------------------------
    # Traps & Destinations
    # ------------------------------------------------------------------
    def list_destinations(self, redact_secrets: bool = True) -> list[TrapDestination]:
        if redact_secrets:
            return [d.redacted() for d in self.trap_destinations.values()]
        return list(self.trap_destinations.values())

    def upsert_destination(self, dest: TrapDestination) -> TrapDestination:
        cfg_file = self.config_dir / "trap_destinations.yaml"
        with file_lock(self.config_dir / ".trap_destinations.yaml.lock"):
            current = (
                self._read_trap_destinations_unlocked()
                if cfg_file.exists()
                else dict(self.trap_destinations)
            )
            existing = current.get(dest.id)
            auth_key = dest.v3_auth_key
            priv_key = dest.v3_priv_key
            if is_masked_secret(auth_key):
                if existing is not None:
                    auth_key = existing.v3_auth_key
                elif dest.version == "v3" and dest.v3_auth_protocol != "NONE":
                    raise ValueError("New SNMPv3 trap destination requires a valid v3_auth_key")
            if is_masked_secret(priv_key):
                if existing is not None:
                    priv_key = existing.v3_priv_key
                elif dest.version == "v3" and dest.v3_priv_protocol != "NONE":
                    raise ValueError("New SNMPv3 trap destination requires a valid v3_priv_key")

            stored = dest.model_copy(update={"v3_auth_key": auth_key, "v3_priv_key": priv_key})
            current[stored.id] = stored
            payload = {"destinations": [d.model_dump() for d in current.values()]}
            atomic_write_text(cfg_file, yaml.safe_dump(payload, sort_keys=False))
            self.trap_destinations = current

        self._sync_trap_receiver_credentials()
        return stored.redacted()

    def delete_destination(self, dest_id: str) -> bool:
        cfg_file = self.config_dir / "trap_destinations.yaml"
        with file_lock(self.config_dir / ".trap_destinations.yaml.lock"):
            current = (
                self._read_trap_destinations_unlocked()
                if cfg_file.exists()
                else dict(self.trap_destinations)
            )
            if dest_id not in current:
                self.trap_destinations = current
                return False
            del current[dest_id]
            payload = {"destinations": [d.model_dump() for d in current.values()]}
            atomic_write_text(cfg_file, yaml.safe_dump(payload, sort_keys=False))
            self.trap_destinations = current

        self._sync_trap_receiver_credentials()
        return True

    async def list_device_trap_templates(self, device_id: str) -> list[TrapTemplate]:
        if self.sim_mode == "hub":
            data = await self._hub_proxy(device_id, "GET", f"/api/traps/templates/{device_id}")
            return [TrapTemplate(**x) for x in data]
        dev = self._require_local(device_id)
        return list(dev.traps.values())

    def _targets_local_receiver(self, destination_label: str) -> bool:
        host_port = (destination_label or "").split(" ", 1)[0].strip()
        suffix = f":{self.trap_receiver_port}"
        if not host_port.endswith(suffix):
            return False
        host = host_port[: -len(suffix)].strip("[]").lower()
        return host in ("127.0.0.1", "localhost", "::1", "0.0.0.0")

    def _resolve_destinations(
        self,
        destination_ids: Optional[list[str]],
        resolved_destinations: Optional[list[TrapDestination]] = None,
    ) -> list[TrapDestination]:
        if resolved_destinations is not None:
            return list(resolved_destinations)
        if self.sim_mode == "agent":
            # Reload shared trap_destinations.yaml so agent containers pick up hub edits
            self._load_trap_destinations()
        if destination_ids:
            return [
                self.trap_destinations[did]
                for did in destination_ids
                if did in self.trap_destinations
            ]
        return [d for d in self.trap_destinations.values() if d.enabled]

    async def send_template_trap(self, req: TrapSendRequest) -> list[TrapLogEntry]:
        if self.sim_mode == "hub":
            dests = self._resolve_destinations(req.destination_ids, req.resolved_destinations)
            if not dests:
                return []
            forward = req.model_copy(update={"resolved_destinations": dests})
            raw = await self._hub_proxy(
                req.device_id, "POST", "/api/traps/send", forward.model_dump()
            )
            logs = [TrapLogEntry(**item) for item in raw]
            for entry in logs:
                if (
                    self.trap_receiver.running
                    and entry.direction == "outbound"
                    and entry.status == "sent"
                    and entry.pdu_type != "inform"
                    and self._targets_local_receiver(entry.destination)
                ):
                    entry.delivery_note = None
                self.trap_logs.appendleft(entry)
                self._publish_event("trap", entry.model_dump())
            return logs

        dev = self._require_local(req.device_id)
        tpl = dev.traps.get(req.template_id)
        if tpl is None:
            raise KeyError(
                f"Trap template '{req.template_id}' not found on {req.device_id}"
            )
        dests = self._resolve_destinations(req.destination_ids, req.resolved_destinations)
        if not dests:
            return []

        varbinds = req.override_varbinds if req.override_varbinds is not None else tpl.varbinds
        logs = await self.trap_sender.send_burst(
            destinations=dests,
            trap_oid=tpl.trap_oid,
            varbinds=varbinds,
            repeat_count=req.repeat_count,
            interval_ms=req.interval_ms,
            device_id=dev.id,
            device_name=dev.name,
            source_label=f"{dev.display_ip}:{dev.port}",
            engine_id_hex=dev.agent.engine_id,
            trap_name=tpl.name,
            severity=tpl.severity,
            uptime_ticks=dev.store.uptime_ticks,
            known_receiver_port=self.trap_receiver_port if self.trap_receiver.running else None,
        )
        dev.trap_count += len(logs)
        for entry in logs:
            self.trap_logs.appendleft(entry)
            self._publish_event("trap", entry.model_dump())
        self._publish_event("device_updated", dev.to_summary().model_dump())
        return logs

    async def send_custom_trap(self, req: CustomTrapRequest) -> list[TrapLogEntry]:
        if self.sim_mode == "hub":
            dests = self._resolve_destinations(req.destination_ids, req.resolved_destinations)
            if not dests:
                return []
            forward = req.model_copy(update={"resolved_destinations": dests})
            raw = await self._hub_proxy(
                req.device_id, "POST", "/api/traps/send/custom", forward.model_dump()
            )
            logs = [TrapLogEntry(**item) for item in raw]
            for entry in logs:
                if (
                    self.trap_receiver.running
                    and entry.direction == "outbound"
                    and entry.status == "sent"
                    and entry.pdu_type != "inform"
                    and self._targets_local_receiver(entry.destination)
                ):
                    entry.delivery_note = None
                self.trap_logs.appendleft(entry)
                self._publish_event("trap", entry.model_dump())
            return logs

        dev = self._require_local(req.device_id)
        dests = self._resolve_destinations(req.destination_ids, req.resolved_destinations)
        if not dests:
            return []

        logs = await self.trap_sender.send_burst(
            destinations=dests,
            trap_oid=req.trap_oid,
            varbinds=req.varbinds,
            repeat_count=req.repeat_count,
            interval_ms=req.interval_ms,
            device_id=dev.id,
            device_name=dev.name,
            source_label=f"{dev.display_ip}:{dev.port}",
            engine_id_hex=dev.agent.engine_id,
            trap_name=f"Custom ({req.trap_oid})",
            severity="info",
            uptime_ticks=dev.store.uptime_ticks,
            known_receiver_port=self.trap_receiver_port if self.trap_receiver.running else None,
        )
        dev.trap_count += len(logs)
        for entry in logs:
            self.trap_logs.appendleft(entry)
            self._publish_event("trap", entry.model_dump())
        self._publish_event("device_updated", dev.to_summary().model_dump())
        return logs

    # ------------------------------------------------------------------
    # Built-In Live SNMP Self-Poller
    # ------------------------------------------------------------------
    async def self_poll_device(
        self, device_id: str, req: SelfPollRequest
    ) -> SelfPollResponse:
        if self.sim_mode == "hub":
            return SelfPollResponse(
                **(
                    await self._hub_proxy(
                        device_id, "POST", f"/api/devices/{device_id}/poll", req.model_dump()
                    )
                )
            )
        dev = self._require_local(device_id)
        if not dev.agent.running:
            return SelfPollResponse(
                ok=False,
                device_id=device_id,
                target=f"127.0.0.1:{dev.port}",
                operation=req.operation,
                version=req.version,
                duration_ms=0.0,
                error="Device SNMP agent is stopped. Start it before polling.",
            )
        target_host = "127.0.0.1" if dev.bind_ip in ("0.0.0.0", "") else dev.bind_ip
        return await run_self_poll(
            device_id=device_id,
            host=target_host,
            port=dev.port,
            oid=req.oid,
            operation=req.operation,
            version=req.version,
            snmp_v2=dev.agent.snmp_v2,
            snmp_v3_users=dev.agent.snmp_v3_users,
            community=req.community,
            username=req.username,
            max_results=req.max_results,
        )

    # ------------------------------------------------------------------
    # Profiles Management
    # ------------------------------------------------------------------
    def list_profiles(self) -> list[dict[str, Any]]:
        return [
            {
                "id": p.profile_id,
                "vendor": p.vendor,
                "device_type": p.device_type,
                "platform": p.platform,
                "default_port": p.default_port,
                "sys_object_id": p.sys_object_id,
                "description": p.description,
                "oid_count": len(p.raw_oids),
                "scenario_count": len(p.scenarios),
                "trap_count": len(p.traps),
            }
            for p in self.profiles.values()
        ]

    def get_profile_yaml(self, profile_id: str) -> str:
        prof = self.profiles.get(profile_id)
        if prof is None:
            raise KeyError(f"Profile '{profile_id}' not found")
        return prof.raw_yaml

    def _apply_profile_to_device(self, dev: SimulatedDevice, prof: LoadedProfile) -> None:
        self._cancel_all_scenario_automations(dev)
        new_store = prof.build_oid_store()
        sys_name = new_store.get_entry("1.3.6.1.2.1.1.5.0")
        if sys_name is not None:
            sys_name.value = f"{dev.id}.corp.local"
            sys_name.baseline_value = sys_name.value
        dev.vendor = prof.vendor
        dev.device_type = prof.device_type
        dev.platform = prof.platform
        dev.description = prof.description
        dev.sys_object_id = prof.sys_object_id
        dev.store = new_store
        dev.agent.store = new_store
        dev.headline_metrics = copy.deepcopy(prof.headline_metrics)
        dev.controls = copy.deepcopy(prof.controls)
        dev.scenarios = {s.id: copy.deepcopy(s) for s in prof.scenarios}
        dev.traps = {t.id: copy.deepcopy(t) for t in prof.traps}
        dev.thresholds = {r.id: copy.deepcopy(r) for r in prof.thresholds}
        dev.active_scenarios.clear()
        self._apply_persisted_device_state(dev)

    async def reload_profile_devices(self, profile_id: str) -> list[str]:
        if self.sim_mode == "hub":
            reloaded: list[str] = []
            async def _reload_agent(client: httpx.AsyncClient, base_url: str) -> list[str]:
                try:
                    resp = await client.post(f"{base_url.rstrip('/')}/api/profiles/{profile_id}/reload")
                    if resp.status_code == 200:
                        return list(resp.json().get("reloaded_devices", []))
                except Exception:
                    pass
                return []

            async with self._make_hub_client(timeout=10.0) as client:
                batches = await asyncio.gather(
                    *(_reload_agent(client, u) for u in self.hub_agents)
                )
            for b in batches:
                reloaded.extend(b)
            return reloaded

        # Refresh profile from disk if present so agents pick up shared volume edits
        self.profiles = load_all_profiles(self.profiles_dir)
        prof = self.profiles.get(profile_id)
        if prof is None:
            raise KeyError(f"Profile '{profile_id}' not found")

        reloaded_ids: list[str] = []
        for dev in self.local_devices.values():
            if dev.profile_id != profile_id:
                continue
            was_running = dev.agent.running
            if was_running:
                await dev.agent.stop()
            self._apply_profile_to_device(dev, prof)
            if was_running:
                await dev.agent.start()
            reloaded_ids.append(dev.id)
            self._publish_event("device_updated", dev.to_summary().model_dump())
        return reloaded_ids

    async def save_profile(
        self, profile_id: str, yaml_text: str, reload_devices: bool = False
    ) -> dict[str, Any]:
        loaded = save_profile_yaml(self.profiles_dir, profile_id, yaml_text)
        self.profiles[loaded.profile_id] = loaded
        reloaded: list[str] = []
        if reload_devices:
            reloaded = await self.reload_profile_devices(loaded.profile_id)
        return {
            "id": loaded.profile_id,
            "vendor": loaded.vendor,
            "device_type": loaded.device_type,
            "platform": loaded.platform,
            "oid_count": len(loaded.raw_oids),
            "reloaded_devices": reloaded,
        }

    async def import_profile_walk(
        self,
        profile_id: str,
        content: str,
        fmt: str = "auto",
        vendor: Optional[str] = None,
        device_type: Optional[str] = None,
        platform: Optional[str] = None,
        default_port: int = 161,
        overwrite: bool = False,
    ) -> dict[str, Any]:
        from backend.simulation.walk_importer import convert_walk_to_profile

        result = convert_walk_to_profile(
            profile_id=profile_id,
            content=content,
            fmt=fmt,  # type: ignore[arg-type]
            vendor=vendor,
            device_type=device_type,
            platform=platform,
            default_port=default_port,
        )
        safe_id = result.profile.profile_id
        target = self.profiles_dir / f"{safe_id}.yaml"
        if target.exists() and not overwrite:
            raise FileExistsError(
                f"Profile '{safe_id}' already exists. Enable overwrite to replace it."
            )
        saved = save_profile_yaml(self.profiles_dir, safe_id, result.yaml_content)
        self.profiles[saved.profile_id] = saved
        return {
            "id": saved.profile_id,
            "format": result.detected_format,
            "vendor": saved.vendor,
            "device_type": saved.device_type,
            "platform": saved.platform,
            "sys_object_id": saved.sys_object_id,
            "oid_count": result.oid_count,
            "skipped_lines": result.skipped_lines,
            "warnings": result.warnings,
        }

    async def delete_profile(self, profile_id: str) -> bool:
        if profile_id not in self.profiles:
            raise KeyError(f"Profile '{profile_id}' not found")
        devices = await self.list_devices()
        in_use = [d.id for d in devices if d.profile == profile_id]
        if in_use:
            raise ValueError(
                f"Cannot delete profile '{profile_id}' while in use by device(s): {', '.join(in_use)}"
            )
        deleted = delete_profile_yaml(self.profiles_dir, profile_id)
        self.profiles.pop(profile_id, None)
        return deleted
