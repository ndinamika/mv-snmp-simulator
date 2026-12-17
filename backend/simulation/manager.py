"""Central SimulatorManager coordinating local/hub SNMP devices, scenarios, traps, and WebSockets."""

from __future__ import annotations

import asyncio
import copy
import logging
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
    DeviceCredentialsUpdate,
    DeviceDetail,
    DeviceSummary,
    OidEntryModel,
    OidUpsertRequest,
    PollEvent,
    SelfPollRequest,
    SelfPollResponse,
    SnmpV2Config,
    SnmpV3User,
)
from backend.models.scenario import ScenarioDefinition, ScenarioTriggerRequest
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
    load_all_profiles,
    save_profile_yaml,
)
from backend.simulation.telemetry import TelemetryEngine
from backend.snmp.agent import SnmpDeviceAgent
from backend.snmp.oid_store import OidStore
from backend.snmp.poller import run_self_poll
from backend.snmp.trap_receiver import BuiltInTrapReceiver
from backend.snmp.trap_sender import SnmpTrapSender
from backend.snmp.types import make_engine_id_hex

logger = logging.getLogger(__name__)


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
    active_scenarios: set[str] = field(default_factory=set)
    poll_count: int = 0
    trap_count: int = 0

    def compute_headline_metrics(self) -> dict[str, Any]:
        out: dict[str, Any] = {}
        for spec in self.headline_metrics:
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

    def to_summary(self) -> DeviceSummary:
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
            running=self.agent.running,
            engine_id=self.agent.engine_id,
            snmp_v2=self.agent.snmp_v2,
            snmp_v3_users=self.agent.snmp_v3_users,
            active_scenarios=sorted(self.active_scenarios),
            oid_count=len(self.store),
            poll_count=self.poll_count,
            trap_count=self.trap_count,
            metrics=self.compute_headline_metrics(),
        )

    def to_detail(self) -> DeviceDetail:
        base = self.to_summary().model_dump()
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
    ) -> None:
        self.profiles_dir = profiles_dir or app_cfg.PROFILES_DIR
        self.config_dir = config_dir or app_cfg.CONFIG_DIR
        self.sim_mode = (sim_mode or app_cfg.SIM_MODE).lower()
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

        self.profiles: dict[str, LoadedProfile] = {}
        self.local_devices: dict[str, SimulatedDevice] = {}
        self.remote_agent_urls: dict[str, str] = {}  # device_id -> http://172.28.0.x:9000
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

    # ------------------------------------------------------------------
    # Lifecycle
    # ------------------------------------------------------------------
    async def startup(self) -> None:
        self._loop = asyncio.get_running_loop()
        self.profiles = load_all_profiles(self.profiles_dir)
        self._load_trap_destinations()

        if self.sim_mode == "hub":
            await self._discover_remote_agents()
        else:
            await self._load_configured_devices()

        if self.enable_trap_receiver and self.sim_mode != "agent":
            await self._start_trap_receiver()

        if self.sim_mode != "hub":
            self.telemetry.start()

    async def shutdown(self) -> None:
        await self.telemetry.stop()
        if self.trap_receiver.running:
            await self.trap_receiver.stop()
        for dev in list(self.local_devices.values()):
            await dev.agent.stop()

    async def _start_trap_receiver(self) -> None:
        communities = {"public", "private"}
        v3_entries: list[tuple[SnmpV3User, Optional[str]]] = []

        for dest in self.trap_destinations.values():
            if dest.community:
                communities.add(dest.community)
            if dest.version == "v3":
                v3_entries.append(
                    (
                        SnmpV3User(
                            username=dest.v3_username,
                            auth_protocol=dest.v3_auth_protocol,
                            auth_key=dest.v3_auth_key,
                            priv_protocol=dest.v3_priv_protocol,
                            priv_key=dest.v3_priv_key,
                        ),
                        None,
                    )
                )

        for dev in self.local_devices.values():
            if dev.agent.snmp_v2.read_community:
                communities.add(dev.agent.snmp_v2.read_community)
            if dev.agent.snmp_v2.write_community:
                communities.add(dev.agent.snmp_v2.write_community)
            for u in dev.agent.snmp_v3_users:
                v3_entries.append((u, dev.agent.engine_id))
                v3_entries.append((u, None))

        try:
            await self.trap_receiver.start(
                communities=sorted(communities),
                v3_users=v3_entries,
            )
        except Exception as exc:
            logger.warning(
                "Could not bind built-in trap receiver on port %d: %s",
                self.trap_receiver_port,
                exc,
            )

    def _register_device_with_trap_receiver(self, dev: SimulatedDevice) -> None:
        if not self.trap_receiver.running:
            return
        if dev.agent.snmp_v2.read_community:
            self.trap_receiver.register_community(dev.agent.snmp_v2.read_community)
        for u in dev.agent.snmp_v3_users:
            self.trap_receiver.register_v3_user(u, dev.agent.engine_id)
            self.trap_receiver.register_v3_user(u, None)

    async def _load_configured_devices(self) -> None:
        cfg_file = self.config_dir / "devices.yaml"
        if not cfg_file.exists():
            return
        data = yaml.safe_load(cfg_file.read_text(encoding="utf-8")) or {}
        for item in data.get("devices", []):
            dev_id = item["id"]
            if self.sim_mode == "agent":
                if app_cfg.SIM_AGENT_DEVICE_ID and dev_id != app_cfg.SIM_AGENT_DEVICE_ID:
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
                snmp_v2=SnmpV2Config(**(item.get("snmp_v2") or {})),
                snmp_v3_users=[
                    SnmpV3User(**u) for u in (item.get("snmp_v3_users") or [{}])
                ],
            )
            try:
                await self.create_device(req, persist=False)
            except Exception as exc:
                logger.error("Failed loading device %s: %s", dev_id, exc)

    async def _discover_remote_agents(self) -> None:
        async with httpx.AsyncClient(timeout=3.0) as client:
            for base_url in app_cfg.SIM_HUB_AGENTS:
                try:
                    resp = await client.get(f"{base_url}/api/devices")
                    if resp.status_code == 200:
                        for d in resp.json():
                            self.remote_agent_urls[d["id"]] = base_url
                except Exception as exc:
                    logger.warning("Hub could not reach agent %s: %s", base_url, exc)

    def _load_trap_destinations(self) -> None:
        cfg_file = self.config_dir / "trap_destinations.yaml"
        if not cfg_file.exists():
            return
        data = yaml.safe_load(cfg_file.read_text(encoding="utf-8")) or {}
        for item in data.get("destinations", []):
            dest = TrapDestination(**item)
            self.trap_destinations[dest.id] = dest

    def _save_trap_destinations(self) -> None:
        self.config_dir.mkdir(parents=True, exist_ok=True)
        cfg_file = self.config_dir / "trap_destinations.yaml"
        payload = {
            "destinations": [d.model_dump() for d in self.trap_destinations.values()]
        }
        cfg_file.write_text(yaml.safe_dump(payload, sort_keys=False), encoding="utf-8")

    def _save_devices_config(self) -> None:
        if self.sim_mode != "standalone":
            return
        self.config_dir.mkdir(parents=True, exist_ok=True)
        cfg_file = self.config_dir / "devices.yaml"
        items = []
        for dev in self.local_devices.values():
            items.append(
                {
                    "id": dev.id,
                    "name": dev.name,
                    "profile": dev.profile_id,
                    "bind_ip": dev.bind_ip,
                    "display_ip": dev.display_ip,
                    "port": dev.port,
                    "auto_start": dev.agent.running,
                    "snmp_v2": dev.agent.snmp_v2.model_dump(),
                    "snmp_v3_users": [u.model_dump() for u in dev.agent.snmp_v3_users],
                }
            )
        cfg_file.write_text(
            yaml.safe_dump({"devices": items}, sort_keys=False), encoding="utf-8"
        )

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
    async def _hub_proxy(self, device_id: str, method: str, path: str, json_body: Any = None):
        base = self.remote_agent_urls.get(device_id)
        if not base:
            await self._discover_remote_agents()
            base = self.remote_agent_urls.get(device_id)
        if not base:
            raise KeyError(f"Device '{device_id}' not found")
        async with httpx.AsyncClient(timeout=10.0) as client:
            resp = await client.request(method, f"{base}{path}", json=json_body)
            if resp.status_code >= 400:
                raise ValueError(resp.text)
            return resp.json()

    # ------------------------------------------------------------------
    # Devices CRUD & Lifecycle
    # ------------------------------------------------------------------
    async def list_devices(self) -> list[DeviceSummary]:
        if self.sim_mode == "hub":
            out: list[DeviceSummary] = []
            async with httpx.AsyncClient(timeout=3.0) as client:
                for base_url in app_cfg.SIM_HUB_AGENTS:
                    try:
                        resp = await client.get(f"{base_url}/api/devices")
                        if resp.status_code == 200:
                            for d in resp.json():
                                self.remote_agent_urls[d["id"]] = base_url
                                out.append(DeviceSummary(**d))
                    except Exception:
                        pass
            return out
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

    async def create_device(
        self, req: CreateDeviceRequest, persist: bool = True
    ) -> DeviceDetail:
        if req.id in self.local_devices:
            raise ValueError(f"Device '{req.id}' already exists")
        prof = self.profiles.get(req.profile)
        if prof is None:
            raise ValueError(f"Profile '{req.profile}' not found")

        store = prof.build_oid_store()
        # Keep sysName aligned with device id/name if default
        sys_name = store.get_entry("1.3.6.1.2.1.1.5.0")
        if sys_name is not None:
            sys_name.value = f"{req.id}.corp.local"
            sys_name.baseline_value = sys_name.value

        engine_id = make_engine_id_hex(req.id)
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
        )
        self.local_devices[req.id] = dev
        self._register_device_with_trap_receiver(dev)

        if req.auto_start:
            await dev.agent.start()

        if persist:
            self._save_devices_config()
        self._publish_event("device_updated", dev.to_summary().model_dump())
        return dev.to_detail()

    async def delete_device(self, device_id: str) -> None:
        dev = self._require_local(device_id)
        await dev.agent.stop()
        del self.local_devices[device_id]
        self._save_devices_config()
        self._publish_event("device_deleted", {"id": device_id})

    async def start_device(self, device_id: str) -> DeviceSummary:
        if self.sim_mode == "hub":
            return DeviceSummary(**(await self._hub_proxy(device_id, "POST", f"/api/devices/{device_id}/start")))
        dev = self._require_local(device_id)
        await dev.agent.start()
        summary = dev.to_summary()
        self._publish_event("device_updated", summary.model_dump())
        return summary

    async def stop_device(self, device_id: str) -> DeviceSummary:
        if self.sim_mode == "hub":
            return DeviceSummary(**(await self._hub_proxy(device_id, "POST", f"/api/devices/{device_id}/stop")))
        dev = self._require_local(device_id)
        await dev.agent.stop()
        summary = dev.to_summary()
        self._publish_event("device_updated", summary.model_dump())
        return summary

    async def update_credentials(
        self, device_id: str, req: DeviceCredentialsUpdate
    ) -> DeviceSummary:
        if self.sim_mode == "hub":
            return DeviceSummary(
                **(await self._hub_proxy(device_id, "PUT", f"/api/devices/{device_id}/credentials", req.model_dump()))
            )
        dev = self._require_local(device_id)
        await dev.agent.reload_credentials(
            snmp_v2=req.snmp_v2,
            snmp_v3_users=req.snmp_v3_users,
            engine_id=req.engine_id,
        )
        logger.info(
            "Reloaded SNMP credentials for %s (v2c=%s, v3_users=%d, EngineID=%s)",
            device_id,
            dev.agent.snmp_v2.enabled,
            len(dev.agent.snmp_v3_users),
            dev.agent.engine_id,
        )
        self._register_device_with_trap_receiver(dev)
        self._save_devices_config()
        summary = dev.to_summary()
        self._publish_event("device_updated", summary.model_dump())
        return summary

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
            return OidEntryModel(**data)
        dev = self._require_local(device_id)
        entry = dev.store.unpin(oid)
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
        return dev.store.delete(oid)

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

        self._publish_event("device_updated", dev.to_summary().model_dump())
        return dev.to_detail()

    # ------------------------------------------------------------------
    # Fault Scenarios & Recovery
    # ------------------------------------------------------------------
    async def list_scenarios(self, device_id: str) -> list[ScenarioDefinition]:
        if self.sim_mode == "hub":
            data = await self._hub_proxy(device_id, "GET", f"/api/devices/{device_id}/scenarios")
            return [ScenarioDefinition(**x) for x in data]
        dev = self._require_local(device_id)
        out = []
        for s in dev.scenarios.values():
            sc = copy.deepcopy(s)
            sc.active = s.id in dev.active_scenarios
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
            return await self._hub_proxy(
                device_id,
                "POST",
                f"/api/devices/{device_id}/scenarios/{scenario_id}/trigger",
                req.model_dump(),
            )
        dev = self._require_local(device_id)
        sc = dev.scenarios.get(scenario_id)
        if sc is None:
            raise KeyError(f"Scenario '{scenario_id}' not found on {device_id}")

        for action in sc.actions:
            if dev.store.get_entry(action.oid) is not None:
                dev.store.set_value(
                    action.oid,
                    action.value,
                    pin=action.pin,
                    rate_per_sec=action.rate_per_sec,
                )

        dev.active_scenarios.add(scenario_id)
        trap_logs: list[TrapLogEntry] = []
        if req.emit_trap and sc.trap_template_id and sc.trap_template_id in dev.traps:
            trap_logs = await self.send_template_trap(
                TrapSendRequest(
                    device_id=device_id,
                    template_id=sc.trap_template_id,
                    destination_ids=req.destination_ids,
                )
            )

        self._publish_event("device_updated", dev.to_summary().model_dump())
        return {
            "device": dev.to_detail().model_dump(),
            "scenario_id": scenario_id,
            "active": True,
            "traps_sent": [t.model_dump() for t in trap_logs],
        }

    async def recover_scenario(
        self, device_id: str, scenario_id: str, req: ScenarioTriggerRequest
    ) -> dict[str, Any]:
        if self.sim_mode == "hub":
            return await self._hub_proxy(
                device_id,
                "POST",
                f"/api/devices/{device_id}/scenarios/{scenario_id}/recover",
                req.model_dump(),
            )
        dev = self._require_local(device_id)
        sc = dev.scenarios.get(scenario_id)
        if sc is None:
            raise KeyError(f"Scenario '{scenario_id}' not found on {device_id}")

        for action in sc.actions:
            dev.store.restore_oid_baseline(action.oid)

        dev.active_scenarios.discard(scenario_id)
        trap_logs: list[TrapLogEntry] = []
        if (
            req.emit_trap
            and sc.recovery_trap_template_id
            and sc.recovery_trap_template_id in dev.traps
        ):
            trap_logs = await self.send_template_trap(
                TrapSendRequest(
                    device_id=device_id,
                    template_id=sc.recovery_trap_template_id,
                    destination_ids=req.destination_ids,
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
        dev.store.restore_all_baselines()
        dev.active_scenarios.clear()
        self._publish_event("device_updated", dev.to_summary().model_dump())
        return dev.to_detail()

    # ------------------------------------------------------------------
    # Traps & Destinations
    # ------------------------------------------------------------------
    def list_destinations(self) -> list[TrapDestination]:
        return list(self.trap_destinations.values())

    def upsert_destination(self, dest: TrapDestination) -> TrapDestination:
        self.trap_destinations[dest.id] = dest
        self._save_trap_destinations()
        if self.trap_receiver.running:
            if dest.community:
                self.trap_receiver.register_community(dest.community)
            if dest.version == "v3":
                self.trap_receiver.register_v3_user(
                    SnmpV3User(
                        username=dest.v3_username,
                        auth_protocol=dest.v3_auth_protocol,
                        auth_key=dest.v3_auth_key,
                        priv_protocol=dest.v3_priv_protocol,
                        priv_key=dest.v3_priv_key,
                    ),
                    None,
                )
        return dest

    def delete_destination(self, dest_id: str) -> bool:
        if dest_id not in self.trap_destinations:
            return False
        del self.trap_destinations[dest_id]
        self._save_trap_destinations()
        return True

    async def list_device_trap_templates(self, device_id: str) -> list[TrapTemplate]:
        if self.sim_mode == "hub":
            data = await self._hub_proxy(device_id, "GET", f"/api/traps/templates/{device_id}")
            return [TrapTemplate(**x) for x in data]
        dev = self._require_local(device_id)
        return list(dev.traps.values())

    def _resolve_destinations(
        self, destination_ids: Optional[list[str]]
    ) -> list[TrapDestination]:
        if destination_ids:
            return [
                self.trap_destinations[did]
                for did in destination_ids
                if did in self.trap_destinations
            ]
        return [d for d in self.trap_destinations.values() if d.enabled]

    async def send_template_trap(self, req: TrapSendRequest) -> list[TrapLogEntry]:
        dev = self._require_local(req.device_id)
        tpl = dev.traps.get(req.template_id)
        if tpl is None:
            raise KeyError(
                f"Trap template '{req.template_id}' not found on {req.device_id}"
            )
        dests = self._resolve_destinations(req.destination_ids)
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
        )
        dev.trap_count += len(logs)
        for entry in logs:
            self.trap_logs.appendleft(entry)
            self._publish_event("trap", entry.model_dump())
        self._publish_event("device_updated", dev.to_summary().model_dump())
        return logs

    async def send_custom_trap(self, req: CustomTrapRequest) -> list[TrapLogEntry]:
        dev = self._require_local(req.device_id)
        dests = self._resolve_destinations(req.destination_ids)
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

    def save_profile(self, profile_id: str, yaml_text: str) -> dict[str, Any]:
        loaded = save_profile_yaml(self.profiles_dir, profile_id, yaml_text)
        self.profiles[loaded.profile_id] = loaded
        return {
            "id": loaded.profile_id,
            "vendor": loaded.vendor,
            "device_type": loaded.device_type,
            "platform": loaded.platform,
            "oid_count": len(loaded.raw_oids),
        }
