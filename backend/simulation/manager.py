"""Central SimulatorManager coordinating local/hub SNMP devices, scenarios, traps, and WebSockets."""

from __future__ import annotations

import asyncio
import copy
import datetime
import logging
import uuid
from collections import deque
from pathlib import Path
from typing import Any, Optional

import httpx

from backend import config as app_cfg
from backend.logging_config import (
    VALID_PYSNMP_DEBUG_FLAGS,
    get_logging_info,
    setup_logging,
    validate_pysnmp_debug_flags,
)
from backend.models.device import (
    ControlUpdateRequest,
    CreateDeviceRequest,
    DeviceChaosUpdate,
    DeviceCredentialsUpdate,
    DeviceDetail,
    DeviceSummary,
    DeviceUpdateRequest,
    OidEntryModel,
    OidUpsertRequest,
    PollEvent,
    PortModeRequest,
    SelfPollRequest,
    SelfPollResponse,
    SnmpV2Config,
    SnmpV3User,
    is_masked_secret,
)
from backend.models.scenario import (
    ScenarioDefinition,
    ScenarioTriggerRequest,
    ThresholdRule,
    ThresholdRuleUpsertRequest,
)
from backend.models.settings import (
    ConfigImportRequest,
    LoggingSettingsUpdate,
    RuntimeSettingsUpdate,
)
from backend.models.trap import (
    CustomTrapRequest,
    InternalCustomTrapRequest,
    InternalTrapSendRequest,
    TrapDestination,
    TrapLogEntry,
    TrapSendRequest,
    TrapTemplate,
)
from backend.simulation.device_model import (
    ScenarioAutomationState,
    SimulatedDevice,
)
from backend.simulation.device_model import compare_threshold as _compare_threshold
from backend.simulation.hub_client import HubProxyClient
from backend.simulation.persistence import ConfigPersistence
from backend.simulation.profile_loader import (
    LoadedProfile,
    delete_profile_yaml,
    load_all_profiles,
    save_profile_yaml,
)
from backend.simulation.scenario_runner import ScenarioRunner
from backend.simulation.telemetry import TelemetryEngine
from backend.snmp.agent import SnmpDeviceAgent
from backend.snmp.poller import run_self_poll
from backend.snmp.trap_receiver import BuiltInTrapReceiver
from backend.snmp.trap_sender import SnmpTrapSender
from backend.snmp.types import make_engine_id_hex

logger = logging.getLogger(__name__)

__all__ = [
    "ScenarioAutomationState",
    "SimulatedDevice",
    "SimulatorManager",
    "_compare_threshold",
]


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
        self._explicit_trap_receiver_enabled = enable_trap_receiver is not None
        self._explicit_trap_receiver_port = trap_receiver_port is not None
        self._default_trap_receiver_enabled = self.enable_trap_receiver
        self._default_trap_receiver_port = self.trap_receiver_port
        self.max_poll_log_size = app_cfg.MAX_POLL_LOG_SIZE
        self.max_trap_log_size = app_cfg.MAX_TRAP_LOG_SIZE
        self.hub_agents: list[str] = (
            list(app_cfg.SIM_HUB_AGENTS)
            if hub_agents is None
            else [u.rstrip("/") for u in hub_agents if u.strip()]
        )
        self.agent_token: str = (
            (app_cfg.SIM_AGENT_TOKEN or app_cfg.SIM_ADMIN_TOKEN)
            if agent_token is None
            else agent_token.strip()
        )

        self.persistence = ConfigPersistence(self.config_dir, sim_mode=self.sim_mode)
        self.hub = HubProxyClient(
            hub_agents=self.hub_agents,
            agent_token=self.agent_token,
            transport=hub_transport,
            on_sync_credentials=self._sync_trap_receiver_credentials,
        )
        self.scenario_runner = ScenarioRunner(self)

        self.profiles: dict[str, LoadedProfile] = {}
        self.local_devices: dict[str, SimulatedDevice] = {}
        self.trap_destinations: dict[str, TrapDestination] = {}
        self.startup_errors: dict[str, str] = {}

        self.poll_logs: deque[PollEvent] = deque(maxlen=self.max_poll_log_size)
        self.trap_logs: deque[TrapLogEntry] = deque(maxlen=self.max_trap_log_size)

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
        self._lifecycle_lock = asyncio.Lock()
        self._device_locks: dict[str, asyncio.Lock] = {}

    # Backwards-compatible properties referencing hub client caches
    @property
    def remote_agent_urls(self) -> dict[str, str]:
        return self.hub.remote_agent_urls

    @property
    def _remote_agent_cache(self) -> dict[str, list[DeviceSummary]]:
        return self.hub.remote_agent_cache

    @property
    def _remote_agent_status(self) -> dict[str, dict[str, Any]]:
        return self.hub.remote_agent_status

    def _get_device_lock(self, device_id: str) -> asyncio.Lock:
        lock = self._device_locks.get(device_id)
        if lock is None:
            lock = asyncio.Lock()
            self._device_locks[device_id] = lock
        return lock

    # ------------------------------------------------------------------
    # Lifecycle
    # ------------------------------------------------------------------
    async def startup(self) -> None:
        self._loop = asyncio.get_running_loop()
        await asyncio.to_thread(self._apply_persisted_settings)
        self.profiles = await asyncio.to_thread(load_all_profiles, self.profiles_dir)
        await asyncio.to_thread(self._load_trap_destinations)

        if self.sim_mode == "hub":
            await self.hub.discover_agents()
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
            self.scenario_runner.cancel_all_automations(dev)
            await dev.agent.stop()
        self.trap_sender.close()

    def _collect_trap_receiver_credentials(
        self,
    ) -> tuple[list[str], list[tuple[SnmpV3User, Optional[str]]]]:
        communities = {"public", "private"}
        v3_entries: list[tuple[SnmpV3User, Optional[str]]] = []

        remote_engine_ids: set[str] = set()
        for cached_list in self.hub.remote_agent_cache.values():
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
            await self.trap_receiver.start(communities=communities, v3_users=v3_entries)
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

    async def _load_configured_devices(self) -> None:
        items = await asyncio.to_thread(self.persistence.load_devices_yaml)
        for item in items:
            dev_id = item["id"]
            if self.sim_mode == "agent":
                if self.agent_device_id and dev_id != self.agent_device_id:
                    continue
                item = dict(item)
                item["port"] = int(item.get("docker_port", 161))
                item["bind_ip"] = "0.0.0.0"

            try:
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
                await self.create_device(req, persist=False)
                self.startup_errors.pop(dev_id, None)
            except Exception as exc:
                self.startup_errors[dev_id] = str(exc)
                logger.error("Failed loading device %s: %s", dev_id, exc)

    async def _hub_telemetry_loop(self) -> None:
        while True:
            try:
                await asyncio.sleep(max(1.0, self.telemetry.interval_sec * 2))
                if not self._ws_queues:
                    continue
                devices = await self.list_devices()
                self._publish_event("telemetry", [d.model_dump() for d in devices])
            except asyncio.CancelledError:
                break
            except Exception as exc:
                logger.debug("Hub telemetry broadcast error: %s", exc)

    def _load_trap_destinations(self) -> None:
        self.trap_destinations = self.persistence.load_trap_destinations()

    def _save_devices_config(self) -> None:
        self.persistence.save_devices_config(self.local_devices)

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
        saved = self.persistence.get_device_state(dev.id)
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

    async def get_health(self) -> dict[str, Any]:
        if self.sim_mode == "hub":
            devices = await self.list_devices()
            reachable_agents = sum(
                1 for a in self.hub.remote_agent_status.values() if a.get("reachable")
            )
            total_agents = len(self.hub_agents)
            overall = "ok" if reachable_agents == total_agents else "degraded"
            return {
                "status": overall,
                "mode": self.sim_mode,
                "device_count": len(devices),
                "running_count": sum(1 for d in devices if d.running),
                "trap_receiver_running": self.trap_receiver.running,
                "trap_receiver_port": self.trap_receiver_port,
                "agents": list(self.hub.remote_agent_status.values()),
            }
        overall = "degraded" if self.startup_errors else "ok"
        payload: dict[str, Any] = {
            "status": overall,
            "mode": self.sim_mode,
            "device_count": len(self.local_devices),
            "running_count": sum(1 for d in self.local_devices.values() if d.agent.running),
            "trap_receiver_running": self.trap_receiver.running,
            "trap_receiver_port": self.trap_receiver_port,
        }
        if self.startup_errors:
            payload["startup_errors"] = dict(self.startup_errors)
        return payload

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
    # Devices CRUD & Lifecycle
    # ------------------------------------------------------------------
    async def list_devices(self) -> list[DeviceSummary]:
        if self.sim_mode == "hub":
            return await self.hub.discover_agents()
        return [d.to_summary() for d in self.local_devices.values()]

    async def get_device_detail(self, device_id: str) -> DeviceDetail:
        if self.sim_mode == "hub":
            return DeviceDetail(
                **(await self.hub.proxy(device_id, "GET", f"/api/devices/{device_id}"))
            )
        return self._require_local(device_id).to_detail()

    def _require_local(self, device_id: str) -> SimulatedDevice:
        dev = self.local_devices.get(device_id)
        if dev is None:
            raise KeyError(f"Device '{device_id}' not found")
        return dev

    @staticmethod
    def _endpoints_conflict(bind_a: str, port_a: int, bind_b: str, port_b: int) -> bool:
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
        async with self._lifecycle_lock:
            if req.id in self.local_devices:
                raise ValueError(f"Device '{req.id}' already exists")
            prof = self.profiles.get(req.profile)
            if prof is None:
                raise ValueError(f"Profile '{req.profile}' not found")

            running_conflicts = self._find_conflicting_running(req.bind_ip, req.port)
            if persist and req.auto_start and running_conflicts:
                holder = running_conflicts[0]
                raise OSError(
                    f"UDP port {req.port} is already in use by running device '{holder.id}'"
                )

            store = prof.build_oid_store()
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

            await asyncio.to_thread(self._apply_persisted_device_state, dev)

            if should_start:
                await dev.agent.start()

            self.local_devices[req.id] = dev
            self._sync_trap_receiver_credentials()

            if persist:
                await asyncio.to_thread(self._save_devices_config)
            self._publish_event("device_updated", dev.to_summary().model_dump())
            return dev.to_detail()

    async def update_device(
        self, device_id: str, req: DeviceUpdateRequest
    ) -> DeviceDetail:
        if self.sim_mode == "hub":
            data = await self.hub.proxy(
                device_id,
                "PATCH",
                f"/api/devices/{device_id}",
                req.model_dump(exclude_none=True),
            )
            detail = DeviceDetail(**data)
            self._publish_event(
                "device_updated", DeviceSummary(**detail.model_dump()).model_dump()
            )
            return detail

        async with self._lifecycle_lock:
            dev = self._require_local(device_id)
            new_name = req.name.strip() if req.name is not None else dev.name
            if not new_name:
                raise ValueError("Device name cannot be empty")
            new_bind_ip = req.bind_ip.strip() if req.bind_ip is not None else dev.bind_ip
            new_display_ip = (
                req.display_ip.strip() if req.display_ip is not None else dev.display_ip
            )
            new_port = req.port if req.port is not None else dev.port

            if self.sim_mode == "agent" and (
                new_bind_ip != dev.bind_ip or new_port != dev.port
            ):
                raise ValueError(
                    "Cannot change bind_ip or UDP port in Docker agent mode; "
                    "container listening endpoints are managed via docker-compose.yml."
                )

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

            await asyncio.to_thread(self._save_devices_config)
            self._publish_event("device_updated", dev.to_summary().model_dump())
            return dev.to_detail()

    async def delete_device(self, device_id: str) -> None:
        if self.sim_mode == "hub":
            raise ValueError(
                "Dynamic device deletion is only supported in standalone mode; "
                "in Docker hub mode, manage device containers via docker-compose.yml."
            )
        async with self._lifecycle_lock:
            dev = self._require_local(device_id)
            self.scenario_runner.cancel_all_automations(dev)
            await dev.agent.stop()
            self.trap_sender.remove_engine(dev.agent.engine_id)
            del self.local_devices[device_id]
            self._device_locks.pop(device_id, None)
            await asyncio.to_thread(self.persistence.delete_device_state, device_id)
            self._sync_trap_receiver_credentials()
            await asyncio.to_thread(self._save_devices_config)
            self._publish_event("device_deleted", {"id": device_id})

    async def start_device(
        self, device_id: str, auto_stop_conflicting: bool = True
    ) -> DeviceSummary:
        if self.sim_mode == "hub":
            summary = DeviceSummary(
                **(await self.hub.proxy(device_id, "POST", f"/api/devices/{device_id}/start"))
            )
            self._publish_event("device_updated", summary.model_dump())
            return summary

        async with self._lifecycle_lock:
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
                await asyncio.to_thread(self._save_devices_config)
            summary = dev.to_summary()
            self._publish_event("device_updated", summary.model_dump())
            return summary

    async def stop_device(self, device_id: str) -> DeviceSummary:
        if self.sim_mode == "hub":
            summary = DeviceSummary(
                **(await self.hub.proxy(device_id, "POST", f"/api/devices/{device_id}/stop"))
            )
            self._publish_event("device_updated", summary.model_dump())
            return summary
        async with self._lifecycle_lock:
            dev = self._require_local(device_id)
            await dev.agent.stop()
            summary = dev.to_summary()
            self._publish_event("device_updated", summary.model_dump())
            return summary

    async def set_port_mode(self, req: PortModeRequest) -> list[DeviceSummary]:
        if self.sim_mode != "standalone":
            raise ValueError("Port mode switching is only supported in standalone mode")

        async with self._lifecycle_lock:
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
                    target = (
                        self.local_devices[req.active_device_id]
                        if req.active_device_id
                        else next((d for d, _, _, was in snapshot if was), devices[0])
                    )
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

            await asyncio.to_thread(self._save_devices_config)
            summaries = [d.to_summary() for d in devices]
            self._publish_event("telemetry", [s.model_dump() for s in summaries])
            return summaries

    async def update_credentials(
        self, device_id: str, req: DeviceCredentialsUpdate
    ) -> DeviceSummary:
        if self.sim_mode == "hub":
            summary = DeviceSummary(
                **(
                    await self.hub.proxy(
                        device_id,
                        "PUT",
                        f"/api/devices/{device_id}/credentials",
                        req.model_dump(),
                    )
                )
            )
            await self.hub.discover_agents()
            self._publish_event("device_updated", summary.model_dump())
            return summary

        async with self._get_device_lock(device_id):
            dev = self._require_local(device_id)
            prev_engine_id = dev.agent.engine_id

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
            if dev.agent.engine_id != prev_engine_id:
                self.trap_sender.remove_engine(prev_engine_id)
            logger.info(
                "Reloaded SNMP credentials for %s (v2c=%s, v3_users=%d, EngineID=%s)",
                device_id,
                dev.agent.snmp_v2.enabled,
                len(dev.agent.snmp_v3_users),
                dev.agent.engine_id,
            )
            self._sync_trap_receiver_credentials()
            await asyncio.to_thread(self._save_devices_config)
            summary = dev.to_summary()
            self._publish_event("device_updated", summary.model_dump())
            return summary

    async def get_poll_logs(
        self, device_id: str = "", status: str = "", limit: int = 200
    ) -> list[PollEvent]:
        if self.sim_mode == "hub":
            return await self.hub.fetch_poll_logs(
                device_id=device_id, status=status, limit=limit
            )
        logs = list(self.poll_logs)
        if device_id:
            logs = [e for e in logs if e.device_id == device_id]
        if status:
            logs = [e for e in logs if e.status == status]
        return logs[:limit]

    async def clear_poll_logs(self) -> None:
        self.poll_logs.clear()
        if self.sim_mode == "hub":
            await self.hub.clear_poll_logs()

    async def tail_agent_log(
        self, agent_id: str, file: str = "snmp_traffic", lines: int = 200
    ) -> dict[str, Any]:
        return await self.hub.proxy(
            agent_id, "GET", "/api/logs/tail", params={"file": file, "lines": lines}
        )

    async def update_chaos(self, device_id: str, req: DeviceChaosUpdate) -> DeviceDetail:
        if self.sim_mode == "hub":
            data = await self.hub.proxy(
                device_id, "PUT", f"/api/devices/{device_id}/chaos", req.model_dump()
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
            data = await self.hub.proxy(
                device_id,
                "GET",
                f"/api/devices/{device_id}/oids",
                params={"search": search, "prefix": prefix},
            )
            return [OidEntryModel(**x) for x in data]
        return self._require_local(device_id).store.export_models(search=search, prefix=prefix)

    async def upsert_oid(self, device_id: str, req: OidUpsertRequest) -> OidEntryModel:
        if self.sim_mode == "hub":
            data = await self.hub.proxy(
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
                    if isinstance(x, dict)
                    and str(x.get("oid", "")).lstrip(".") != entry.oid_str
                ]
                items.append(saved_payload)
                state["custom_oids"] = items

            await asyncio.to_thread(self.persistence.mutate_device_state, device_id, _save_oid)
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
            data = await self.hub.proxy(
                device_id, "POST", f"/api/devices/{device_id}/oids/{oid}/unpin"
            )
            entry_model = OidEntryModel(**data)
            try:
                summary = DeviceSummary(
                    **(await self.hub.proxy(device_id, "GET", f"/api/devices/{device_id}"))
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
            res = await self.hub.proxy(
                device_id, "DELETE", f"/api/devices/{device_id}/oids/{oid}"
            )
            return bool(res.get("deleted"))
        dev = self._require_local(device_id)
        deleted = dev.store.delete(oid)
        if deleted:
            if not self._is_base_profile_oid(dev, oid):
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

                await asyncio.to_thread(
                    self.persistence.mutate_device_state, device_id, _remove_oid
                )
            self._publish_event("device_updated", dev.to_summary().model_dump())
        return deleted

    async def update_control(
        self, device_id: str, control_id: str, req: ControlUpdateRequest
    ) -> DeviceDetail:
        if self.sim_mode == "hub":
            data = await self.hub.proxy(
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
    async def list_scenarios(self, device_id: str) -> list[ScenarioDefinition]:
        if self.sim_mode == "hub":
            data = await self.hub.proxy(
                device_id, "GET", f"/api/devices/{device_id}/scenarios"
            )
            return [ScenarioDefinition(**x) for x in data]
        return self.scenario_runner.build_scenario_list(self._require_local(device_id))

    async def trigger_scenario(
        self, device_id: str, scenario_id: str, req: ScenarioTriggerRequest
    ) -> dict[str, Any]:
        if self.sim_mode == "hub":
            res = await self.hub.proxy(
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
        return await self.scenario_runner.trigger(
            self._require_local(device_id), scenario_id, req
        )

    async def recover_scenario(
        self, device_id: str, scenario_id: str, req: ScenarioTriggerRequest
    ) -> dict[str, Any]:
        if self.sim_mode == "hub":
            res = await self.hub.proxy(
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
        return await self.scenario_runner.recover(
            self._require_local(device_id), scenario_id, req
        )

    async def reset_device_baseline(self, device_id: str) -> DeviceDetail:
        if self.sim_mode == "hub":
            return DeviceDetail(
                **(await self.hub.proxy(device_id, "POST", f"/api/devices/{device_id}/reset"))
            )
        dev = self._require_local(device_id)
        self.scenario_runner.cancel_all_automations(dev)
        dev.store.restore_all_baselines()
        dev.active_scenarios.clear()
        for rule in dev.thresholds.values():
            rule.breached = False
        self._publish_event("device_updated", dev.to_summary().model_dump())
        return dev.to_detail()

    # ------------------------------------------------------------------
    # Threshold-Triggered Traps
    # ------------------------------------------------------------------
    async def list_thresholds(self, device_id: str) -> list[ThresholdRule]:
        if self.sim_mode == "hub":
            data = await self.hub.proxy(
                device_id, "GET", f"/api/devices/{device_id}/thresholds"
            )
            return [ThresholdRule(**x) for x in data]
        dev = self._require_local(device_id)
        return [
            self.scenario_runner.enrich_threshold(dev, r) for r in dev.thresholds.values()
        ]

    async def upsert_threshold(
        self, device_id: str, req: ThresholdRuleUpsertRequest
    ) -> ThresholdRule:
        if self.sim_mode == "hub":
            data = await self.hub.proxy(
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

        await asyncio.to_thread(self.persistence.mutate_device_state, device_id, _save_rule)
        await self.evaluate_thresholds(device_id, target_oids={rule.oid})
        return self.scenario_runner.enrich_threshold(dev, dev.thresholds[rule_id])

    async def delete_threshold(self, device_id: str, rule_id: str) -> bool:
        if self.sim_mode == "hub":
            res = await self.hub.proxy(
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

        await asyncio.to_thread(self.persistence.mutate_device_state, device_id, _remove_rule)
        return True

    async def evaluate_thresholds(
        self, device_id: str, target_oids: Optional[set[str]] = None
    ) -> list[TrapLogEntry]:
        return await self.scenario_runner.evaluate_thresholds(device_id, target_oids=target_oids)

    async def evaluate_all_thresholds(self) -> None:
        await self.scenario_runner.evaluate_all_thresholds()

    # ------------------------------------------------------------------
    # Traps & Destinations
    # ------------------------------------------------------------------
    def list_destinations(self, redact_secrets: bool = True) -> list[TrapDestination]:
        if redact_secrets:
            return [d.redacted() for d in self.trap_destinations.values()]
        return list(self.trap_destinations.values())

    def upsert_destination(self, dest: TrapDestination) -> TrapDestination:
        stored, updated = self.persistence.upsert_trap_destination(
            dest, fallback=self.trap_destinations
        )
        self.trap_destinations = updated
        self._sync_trap_receiver_credentials()
        return stored.redacted()

    def delete_destination(self, dest_id: str) -> bool:
        deleted, updated = self.persistence.delete_trap_destination(
            dest_id, fallback=self.trap_destinations
        )
        self.trap_destinations = updated
        if deleted:
            self._sync_trap_receiver_credentials()
        return deleted

    async def list_device_trap_templates(self, device_id: str) -> list[TrapTemplate]:
        if self.sim_mode == "hub":
            data = await self.hub.proxy(
                device_id, "GET", f"/api/traps/templates/{device_id}"
            )
            return [TrapTemplate(**x) for x in data]
        return list(self._require_local(device_id).traps.values())

    def _resolve_destinations(
        self,
        destination_ids: Optional[list[str]],
        resolved_destinations: Optional[list[TrapDestination]] = None,
    ) -> list[TrapDestination]:
        if resolved_destinations is not None:
            return list(resolved_destinations)
        if self.sim_mode == "agent":
            self._load_trap_destinations()
        if destination_ids is not None:
            return [
                self.trap_destinations[did]
                for did in destination_ids
                if did in self.trap_destinations
            ]
        return [d for d in self.trap_destinations.values() if d.enabled]

    async def send_template_trap(
        self,
        req: TrapSendRequest,
        resolved_destinations: Optional[list[TrapDestination]] = None,
    ) -> list[TrapLogEntry]:
        if self.sim_mode == "hub":
            dests = self._resolve_destinations(req.destination_ids, resolved_destinations)
            if not dests:
                return []
            forward = InternalTrapSendRequest(
                **req.model_dump(),
                resolved_destinations=dests,
            )
            raw = await self.hub.proxy(
                req.device_id, "POST", "/api/traps/internal/send", forward.model_dump()
            )
            logs = [TrapLogEntry(**item) for item in raw]
            for entry in logs:
                self.trap_logs.appendleft(entry)
                self._publish_event("trap", entry.model_dump())
            try:
                updated = DeviceSummary(
                    **(await self.hub.proxy(req.device_id, "GET", f"/api/devices/{req.device_id}"))
                )
                self._publish_event("device_updated", updated.model_dump())
            except Exception:
                pass
            return logs

        dev = self._require_local(req.device_id)
        tpl = dev.traps.get(req.template_id)
        if tpl is None:
            raise KeyError(f"Trap template '{req.template_id}' not found on {req.device_id}")
        dests = self._resolve_destinations(req.destination_ids, resolved_destinations)
        if not dests:
            return []

        varbinds = req.override_varbinds if req.override_varbinds is not None else tpl.varbinds
        logs = await self.trap_sender.send_burst(
            destinations=dests,
            trap_oid=tpl.trap_oid,
            varbinds=varbinds,
            repeat_count=req.repeat_count,
            interval_ms=req.interval_ms,
            allow_disabled=req.destination_ids is not None,
            device_id=dev.id,
            device_name=dev.name,
            source_label=f"{dev.display_ip}:{dev.port}",
            engine_id_hex=dev.agent.engine_id,
            trap_name=tpl.name,
            severity=tpl.severity,
            uptime_ticks=dev.store.uptime_ticks,
        )
        dev.trap_count += len(logs)
        for entry in logs:
            self.trap_logs.appendleft(entry)
            self._publish_event("trap", entry.model_dump())
        self._publish_event("device_updated", dev.to_summary().model_dump())
        return logs

    async def send_custom_trap(
        self,
        req: CustomTrapRequest,
        resolved_destinations: Optional[list[TrapDestination]] = None,
    ) -> list[TrapLogEntry]:
        if self.sim_mode == "hub":
            dests = self._resolve_destinations(req.destination_ids, resolved_destinations)
            if not dests:
                return []
            forward = InternalCustomTrapRequest(
                **req.model_dump(),
                resolved_destinations=dests,
            )
            raw = await self.hub.proxy(
                req.device_id,
                "POST",
                "/api/traps/internal/send/custom",
                forward.model_dump(),
            )
            logs = [TrapLogEntry(**item) for item in raw]
            for entry in logs:
                self.trap_logs.appendleft(entry)
                self._publish_event("trap", entry.model_dump())
            try:
                updated = DeviceSummary(
                    **(await self.hub.proxy(req.device_id, "GET", f"/api/devices/{req.device_id}"))
                )
                self._publish_event("device_updated", updated.model_dump())
            except Exception:
                pass
            return logs

        dev = self._require_local(req.device_id)
        dests = self._resolve_destinations(req.destination_ids, resolved_destinations)
        if not dests:
            return []

        logs = await self.trap_sender.send_burst(
            destinations=dests,
            trap_oid=req.trap_oid,
            varbinds=req.varbinds,
            repeat_count=req.repeat_count,
            interval_ms=req.interval_ms,
            allow_disabled=req.destination_ids is not None,
            device_id=dev.id,
            device_name=dev.name,
            source_label=f"{dev.display_ip}:{dev.port}",
            engine_id_hex=dev.agent.engine_id,
            trap_name=f"Custom ({req.trap_oid})",
            severity="info",
            uptime_ticks=dev.store.uptime_ticks,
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
                    await self.hub.proxy(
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
        self.scenario_runner.cancel_all_automations(dev)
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
            return await self.hub.reload_profile(profile_id)

        async with self._lifecycle_lock:
            self.profiles = await asyncio.to_thread(load_all_profiles, self.profiles_dir)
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
        loaded = await asyncio.to_thread(
            save_profile_yaml, self.profiles_dir, profile_id, yaml_text
        )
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
        saved = await asyncio.to_thread(
            save_profile_yaml, self.profiles_dir, safe_id, result.yaml_content
        )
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
        deleted = await asyncio.to_thread(
            delete_profile_yaml, self.profiles_dir, profile_id
        )
        self.profiles.pop(profile_id, None)
        return deleted

    # ------------------------------------------------------------------
    # Runtime, Logging & Lab Config Settings
    # ------------------------------------------------------------------
    def _apply_persisted_settings(self) -> None:
        saved = self.persistence.load_settings()
        if not saved:
            return
        try:
            if (
                not self._explicit_trap_receiver_enabled
                and isinstance(saved.get("trap_receiver_enabled"), bool)
            ):
                self.enable_trap_receiver = saved["trap_receiver_enabled"]
            if (
                not self._explicit_trap_receiver_port
                and isinstance(saved.get("trap_receiver_port"), int)
                and 1 <= saved["trap_receiver_port"] <= 65535
            ):
                self.trap_receiver_port = saved["trap_receiver_port"]
                self.trap_receiver.port = self.trap_receiver_port
            if isinstance(saved.get("telemetry_interval_sec"), (int, float)):
                val = float(saved["telemetry_interval_sec"])
                if 0.25 <= val <= 60.0:
                    self.telemetry.interval_sec = val
            if isinstance(saved.get("max_poll_log_size"), int):
                sz = saved["max_poll_log_size"]
                if 50 <= sz <= 10000:
                    self.max_poll_log_size = sz
                    self.poll_logs = deque(list(self.poll_logs)[:sz], maxlen=sz)
            if isinstance(saved.get("max_trap_log_size"), int):
                sz = saved["max_trap_log_size"]
                if 50 <= sz <= 10000:
                    self.max_trap_log_size = sz
                    self.trap_logs = deque(list(self.trap_logs)[:sz], maxlen=sz)

            saved_level = saved.get("log_level")
            saved_debug = saved.get("pysnmp_debug")
            if saved_level in ("DEBUG", "INFO", "WARNING", "ERROR") or isinstance(
                saved_debug, str
            ):
                normalized_debug = (
                    validate_pysnmp_debug_flags(saved_debug)
                    if isinstance(saved_debug, str)
                    else None
                )
                setup_logging(
                    level=saved_level if saved_level in ("DEBUG", "INFO", "WARNING", "ERROR") else None,
                    pysnmp_debug_flags=normalized_debug,
                    force=True,
                )
        except Exception as exc:
            logger.warning("Ignoring invalid persisted settings in settings.local.yaml: %s", exc)

    async def get_settings_snapshot(
        self,
        *,
        app_version: str,
        auth_enabled: bool,
        cors_origins: list[str],
    ) -> dict[str, Any]:
        health = await self.get_health()
        log_info = get_logging_info()
        persistence_info = await asyncio.to_thread(
            self.persistence.get_persistence_status, self.profiles_dir
        )
        raw_max_bytes = log_info.get("log_max_bytes")
        raw_backup_count = log_info.get("log_backup_count")
        log_max_bytes = (
            raw_max_bytes if isinstance(raw_max_bytes, int) else app_cfg.LOG_MAX_BYTES
        )
        log_backup_count = (
            raw_backup_count if isinstance(raw_backup_count, int) else app_cfg.LOG_BACKUP_COUNT
        )
        return {
            "version": app_version,
            "runtime": {
                "mode": self.sim_mode,
                "bind_host": app_cfg.SIM_BIND_HOST,
                "http_port": app_cfg.SIM_HTTP_PORT,
                "trap_receiver_enabled": self.enable_trap_receiver,
                "trap_receiver_running": self.trap_receiver.running,
                "trap_receiver_port": self.trap_receiver_port,
                "telemetry_interval_sec": self.telemetry.interval_sec,
                "max_poll_log_size": self.max_poll_log_size,
                "max_trap_log_size": self.max_trap_log_size,
                "poll_log_count": len(self.poll_logs),
                "trap_log_count": len(self.trap_logs),
                "device_count": health.get("device_count", 0),
                "running_count": health.get("running_count", 0),
                "agents": health.get("agents", []),
            },
            "logging": {
                "level": str(log_info.get("level", app_cfg.LOG_LEVEL)),
                "log_to_file": bool(log_info.get("log_to_file", False)),
                "log_dir": str(log_info.get("log_dir", app_cfg.LOG_DIR)),
                "simulator_log": log_info.get("simulator_log"),
                "snmp_traffic_log": log_info.get("snmp_traffic_log"),
                "log_max_bytes": log_max_bytes,
                "log_backup_count": log_backup_count,
                "pysnmp_debug": str(log_info.get("pysnmp_debug") or ""),
                "available_pysnmp_flags": list(VALID_PYSNMP_DEBUG_FLAGS),
            },
            "security": {
                "auth_enabled": auth_enabled,
                "agent_token_configured": bool(self.agent_token),
                "bind_host": app_cfg.SIM_BIND_HOST,
                "cors_origins": list(cors_origins),
                "exposed_without_auth": (
                    app_cfg.SIM_BIND_HOST in ("0.0.0.0", "::") and not auth_enabled
                ),
            },
            "persistence": persistence_info,
        }

    async def update_runtime_settings(self, req: RuntimeSettingsUpdate) -> dict[str, Any]:
        async with self._lifecycle_lock:
            to_persist: dict[str, Any] = {}

            if req.telemetry_interval_sec is not None:
                self.telemetry.interval_sec = float(req.telemetry_interval_sec)
                to_persist["telemetry_interval_sec"] = self.telemetry.interval_sec

            if req.max_poll_log_size is not None:
                sz = int(req.max_poll_log_size)
                self.max_poll_log_size = sz
                self.poll_logs = deque(list(self.poll_logs)[:sz], maxlen=sz)
                to_persist["max_poll_log_size"] = sz

            if req.max_trap_log_size is not None:
                sz = int(req.max_trap_log_size)
                self.max_trap_log_size = sz
                self.trap_logs = deque(list(self.trap_logs)[:sz], maxlen=sz)
                to_persist["max_trap_log_size"] = sz

            trap_changed = (
                req.trap_receiver_enabled is not None or req.trap_receiver_port is not None
            )
            if trap_changed:
                if self.sim_mode == "agent":
                    raise ValueError("Built-in trap receiver is not used in agent mode")
                new_enabled = (
                    self.enable_trap_receiver
                    if req.trap_receiver_enabled is None
                    else bool(req.trap_receiver_enabled)
                )
                new_port = (
                    self.trap_receiver_port
                    if req.trap_receiver_port is None
                    else int(req.trap_receiver_port)
                )

                prev_enabled = self.enable_trap_receiver
                prev_port = self.trap_receiver_port
                was_running = self.trap_receiver.running

                if was_running:
                    await self.trap_receiver.stop()

                self.enable_trap_receiver = new_enabled
                self.trap_receiver_port = new_port
                self.trap_receiver.port = new_port

                if new_enabled:
                    communities, v3_entries = self._collect_trap_receiver_credentials()
                    try:
                        await self.trap_receiver.start(
                            communities=communities, v3_users=v3_entries
                        )
                    except Exception as exc:
                        # Roll back to previous receiver state so we don't strand the listener
                        self.enable_trap_receiver = prev_enabled
                        self.trap_receiver_port = prev_port
                        self.trap_receiver.port = prev_port
                        if was_running:
                            try:
                                await self.trap_receiver.start(
                                    communities=communities, v3_users=v3_entries
                                )
                            except Exception:
                                pass
                        raise OSError(
                            f"Could not bind trap receiver on UDP port {new_port}: {exc}"
                        ) from exc

                to_persist["trap_receiver_enabled"] = self.enable_trap_receiver
                to_persist["trap_receiver_port"] = self.trap_receiver_port

            if to_persist:
                await asyncio.to_thread(self.persistence.save_settings, to_persist)

            return {
                "trap_receiver_enabled": self.enable_trap_receiver,
                "trap_receiver_running": self.trap_receiver.running,
                "trap_receiver_port": self.trap_receiver_port,
                "telemetry_interval_sec": self.telemetry.interval_sec,
                "max_poll_log_size": self.max_poll_log_size,
                "max_trap_log_size": self.max_trap_log_size,
            }

    async def update_logging_settings(self, req: LoggingSettingsUpdate) -> dict[str, Any]:
        normalized_debug: Optional[str] = None
        if req.pysnmp_debug is not None:
            normalized_debug = validate_pysnmp_debug_flags(req.pysnmp_debug)

        current_info = get_logging_info()
        target_level = req.level or str(current_info.get("level", app_cfg.LOG_LEVEL))
        info = setup_logging(
            level=target_level,
            pysnmp_debug_flags=normalized_debug,
            force=True,
        )

        to_persist: dict[str, Any] = {}
        if req.level is not None:
            to_persist["log_level"] = target_level
        if normalized_debug is not None:
            to_persist["pysnmp_debug"] = normalized_debug
        if to_persist:
            await asyncio.to_thread(self.persistence.save_settings, to_persist)

        agent_results: list[dict[str, Any]] = []
        if self.sim_mode == "hub" and req.apply_to_agents:
            agent_results = await self.hub.update_agents_logging(req.model_dump(exclude_none=True))

        return {
            "level": str(info.get("level", target_level)),
            "pysnmp_debug": str(info.get("pysnmp_debug") or ""),
            "agent_results": agent_results,
        }

    async def export_lab_config(self, app_version: str) -> dict[str, Any]:
        saved_settings = await asyncio.to_thread(self.persistence.load_settings)
        traps = [d.model_dump() for d in self.trap_destinations.values()]
        payload: dict[str, Any] = {
            "format": "mv-snmp-simulator-lab-config",
            "format_version": 1,
            "app_version": app_version,
            "exported_at": datetime.datetime.now(datetime.timezone.utc).isoformat(),
            "mode": self.sim_mode,
            "trap_destinations": traps,
            "settings": {
                "trap_receiver_enabled": self.enable_trap_receiver,
                "trap_receiver_port": self.trap_receiver_port,
                "telemetry_interval_sec": self.telemetry.interval_sec,
                "max_poll_log_size": self.max_poll_log_size,
                "max_trap_log_size": self.max_trap_log_size,
                "log_level": str(get_logging_info().get("level", app_cfg.LOG_LEVEL)),
                "pysnmp_debug": str(get_logging_info().get("pysnmp_debug") or ""),
                **saved_settings,
            },
        }
        if self.sim_mode != "hub":
            payload["devices"] = [
                self.persistence.serialize_local_device(dev)
                for dev in self.local_devices.values()
            ]
            payload["device_state"] = await asyncio.to_thread(
                self.persistence.load_all_device_state
            )
        else:
            payload["devices"] = None
            payload["device_state"] = None
        return payload

    async def import_lab_config(self, req: ConfigImportRequest) -> dict[str, Any]:
        if self.sim_mode == "hub" and (req.devices is not None or req.device_state is not None):
            raise ValueError(
                "Importing devices or device_state is only supported in standalone mode; "
                "in Docker Hub mode, devices are owned by agent containers."
            )

        # Validate everything before mutating live state
        validated_devices: Optional[list[CreateDeviceRequest]] = None
        if req.devices is not None:
            validated_devices = []
            seen_ids: set[str] = set()
            for raw in req.devices:
                if not isinstance(raw, dict):
                    raise ValueError("Each device entry must be an object")
                item = dict(raw)
                v2_raw = item.get("snmp_v2")
                v3_raw = item.get("snmp_v3_users")
                dev_req = CreateDeviceRequest(
                    id=str(item["id"]),
                    name=str(item.get("name") or item["id"]),
                    profile=str(item["profile"]),
                    port=int(item["port"]),
                    bind_ip=str(item.get("bind_ip", "0.0.0.0")),
                    display_ip=str(item.get("display_ip", "127.0.0.1")),
                    auto_start=bool(item.get("auto_start", True)),
                    engine_id=item.get("engine_id") or None,
                    snmp_v2=SnmpV2Config(**(v2_raw if isinstance(v2_raw, dict) else {})),
                    snmp_v3_users=[
                        SnmpV3User(**u) for u in (v3_raw if isinstance(v3_raw, list) and v3_raw else [{}])
                    ],
                )
                if dev_req.id in seen_ids:
                    raise ValueError(f"Duplicate device id '{dev_req.id}' in import bundle")
                if dev_req.profile not in self.profiles:
                    raise ValueError(
                        f"Device '{dev_req.id}' references unknown profile '{dev_req.profile}'"
                    )
                seen_ids.add(dev_req.id)
                validated_devices.append(dev_req)

        validated_traps: Optional[dict[str, TrapDestination]] = None
        if req.trap_destinations is not None:
            validated_traps = {}
            for raw in req.trap_destinations:
                if not isinstance(raw, dict):
                    raise ValueError("Each trap destination entry must be an object")
                dest = TrapDestination(**raw)
                validated_traps[dest.id] = dest

        validated_state: Optional[dict[str, dict[str, Any]]] = None
        if req.device_state is not None:
            validated_state = {}
            for dev_id, entry in req.device_state.items():
                if isinstance(entry, dict):
                    validated_state[str(dev_id)] = dict(entry)

        runtime_update: Optional[RuntimeSettingsUpdate] = None
        logging_update: Optional[LoggingSettingsUpdate] = None
        if req.settings is not None:
            s = req.settings
            runtime_fields = {
                k: s[k]
                for k in (
                    "trap_receiver_enabled",
                    "trap_receiver_port",
                    "telemetry_interval_sec",
                    "max_poll_log_size",
                    "max_trap_log_size",
                )
                if k in s and s[k] is not None
            }
            if self.sim_mode == "agent":
                runtime_fields.pop("trap_receiver_enabled", None)
                runtime_fields.pop("trap_receiver_port", None)
            if runtime_fields:
                runtime_update = RuntimeSettingsUpdate(**runtime_fields)
            log_fields: dict[str, Any] = {}
            if "log_level" in s and s["log_level"] is not None:
                log_fields["level"] = s["log_level"]
            elif "level" in s and s["level"] is not None:
                log_fields["level"] = s["level"]
            if "pysnmp_debug" in s and s["pysnmp_debug"] is not None:
                validate_pysnmp_debug_flags(str(s["pysnmp_debug"]))
                log_fields["pysnmp_debug"] = str(s["pysnmp_debug"])
            if log_fields:
                logging_update = LoggingSettingsUpdate(**log_fields)

        summary: dict[str, Any] = {
            "imported_devices": 0,
            "imported_traps": 0,
            "imported_device_state": False,
            "imported_settings": False,
        }

        if validated_traps is not None:
            if req.replace_existing:
                self.trap_destinations = validated_traps
            else:
                self.trap_destinations.update(validated_traps)
            await asyncio.to_thread(
                self.persistence.save_trap_destinations, self.trap_destinations
            )
            self._sync_trap_receiver_credentials()
            summary["imported_traps"] = len(validated_traps)

        if validated_state is not None:
            await asyncio.to_thread(self.persistence.replace_all_device_state, validated_state)
            summary["imported_device_state"] = True

        if validated_devices is not None:
            async with self._lifecycle_lock:
                if req.replace_existing:
                    for dev in list(self.local_devices.values()):
                        self.scenario_runner.cancel_all_automations(dev)
                        await dev.agent.stop()
                    self.local_devices.clear()
                else:
                    for dev_req in validated_devices:
                        existing = self.local_devices.pop(dev_req.id, None)
                        if existing is not None:
                            self.scenario_runner.cancel_all_automations(existing)
                            await existing.agent.stop()

            for dev_req in validated_devices:
                await self.create_device(dev_req, persist=False)
            await asyncio.to_thread(self._save_devices_config)
            self._sync_trap_receiver_credentials()
            await self.broadcast_telemetry()
            summary["imported_devices"] = len(validated_devices)
        elif validated_state is not None:
            # Re-apply updated device_state to already-loaded local devices
            for dev in self.local_devices.values():
                self._apply_persisted_device_state(dev)
                self._publish_event("device_updated", dev.to_summary().model_dump())

        if runtime_update is not None:
            await self.update_runtime_settings(runtime_update)
            summary["imported_settings"] = True
        if logging_update is not None:
            await self.update_logging_settings(logging_update)
            summary["imported_settings"] = True

        return summary

    async def reset_config(self, scope: str) -> dict[str, Any]:
        if self.sim_mode == "hub" and scope in ("devices", "device_state"):
            raise ValueError(
                f"Resetting '{scope}' is only supported in standalone mode; "
                "in Docker Hub mode, devices are owned by agent containers."
            )

        removed = await asyncio.to_thread(self.persistence.reset_overrides, scope)

        if scope in ("traps", "all"):
            await asyncio.to_thread(self._load_trap_destinations)
            self._sync_trap_receiver_credentials()

        if scope in ("devices", "device_state", "all") and self.sim_mode != "hub":
            async with self._lifecycle_lock:
                for dev in list(self.local_devices.values()):
                    self.scenario_runner.cancel_all_automations(dev)
                    await dev.agent.stop()
                self.local_devices.clear()
                self.startup_errors.clear()
            await self._load_configured_devices()
            self._sync_trap_receiver_credentials()
            await self.broadcast_telemetry()

        if scope in ("settings", "all"):
            default_runtime = RuntimeSettingsUpdate(
                telemetry_interval_sec=app_cfg.TELEMETRY_INTERVAL_SEC,
                max_poll_log_size=app_cfg.MAX_POLL_LOG_SIZE,
                max_trap_log_size=app_cfg.MAX_TRAP_LOG_SIZE,
                trap_receiver_enabled=(
                    self._default_trap_receiver_enabled if self.sim_mode != "agent" else None
                ),
                trap_receiver_port=(
                    self._default_trap_receiver_port if self.sim_mode != "agent" else None
                ),
            )
            await self.update_runtime_settings(default_runtime)
            setup_logging(
                level=app_cfg.LOG_LEVEL,
                pysnmp_debug_flags=app_cfg.PYSNMP_DEBUG,
                force=True,
            )
            # Remove the settings.local.yaml file that update_runtime_settings recreated
            await asyncio.to_thread(self.persistence.reset_overrides, "settings")

        return {"scope": scope, "removed_files": removed}
