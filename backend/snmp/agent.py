"""Per-device PySNMP 7 asyncio SNMPv2c / SNMPv3 UDP Agent."""

from __future__ import annotations

import asyncio
import datetime
import logging
import random
from typing import Callable, Optional

from pysnmp.carrier.asyncio.dgram import udp
from pysnmp.carrier.asyncio.dispatch import AsyncioDispatcher
from pysnmp.entity import config, engine
from pysnmp.entity.rfc3413 import cmdrsp, context
from pysnmp.proto.api import v2c

from backend.logging_config import get_traffic_logger
from backend.models.device import (
    DeviceChaosConfig,
    DeviceChaosUpdate,
    PollEvent,
    SnmpV2Config,
    SnmpV3User,
    validate_engine_id_hex,
    validate_v3_user_resolved,
)
from backend.snmp.instrum import DynamicMibInstrumController
from backend.snmp.observer import format_transport_address, register_agent_observers
from backend.snmp.oid_store import OidStore
from backend.snmp.types import AUTH_PROTOCOL_MAP, PRIV_PROTOCOL_MAP, make_engine_id_hex

logger = logging.getLogger(__name__)
traffic_logger = get_traffic_logger()


class ChaosUdpAsyncioTransport(udp.UdpAsyncioTransport):
    """UDP transport supporting non-blocking latency, jitter, packet loss, and blackhole drop."""

    def __init__(
        self,
        device_id: str,
        device_name: str,
        chaos: DeviceChaosConfig,
        on_poll: Optional[Callable[[PollEvent], None]] = None,
    ) -> None:
        super().__init__()
        self._device_id = device_id
        self._device_name = device_name
        self._chaos = chaos
        self._on_poll = on_poll
        self._pending_handles: set[asyncio.TimerHandle] = set()

    def _emit_drop(self, transport_address, reason: str) -> None:
        src = format_transport_address(transport_address)
        traffic_logger.warning(
            "[CHAOS_DROP] device=%s src=%s reason=%s",
            self._device_id,
            src,
            reason,
        )
        if self._on_poll is None:
            return
        event = PollEvent(
            timestamp=datetime.datetime.now(datetime.timezone.utc).isoformat(),
            device_id=self._device_id,
            device_name=self._device_name,
            operation="CHAOS_DROP",
            requested_oids=[],
            results=[],
            latency_ms=0.0,
            source=src,
            status="error",
            error=reason,
        )
        try:
            self._on_poll(event)
        except Exception:
            pass

    def datagram_received(self, datagram, transportAddress):
        chaos = self._chaos
        if chaos.blackhole:
            chaos.dropped_packets += 1
            self._emit_drop(transportAddress, "Blackhole active — packet silently dropped")
            return

        if chaos.packet_loss_pct > 0.0 and random.random() * 100.0 < chaos.packet_loss_pct:
            chaos.dropped_packets += 1
            self._emit_drop(
                transportAddress,
                f"Simulated packet loss ({chaos.packet_loss_pct:g}%)",
            )
            return

        delay_ms = float(chaos.latency_ms)
        if chaos.jitter_ms > 0:
            delay_ms = max(0.0, delay_ms + random.uniform(-chaos.jitter_ms, chaos.jitter_ms))

        if delay_ms > 0.0:
            if self._callback_function is None:
                super().datagram_received(datagram, transportAddress)
                return
            chaos.delayed_packets += 1
            cb = self._callback_function
            applied_delay = delay_ms

            def _deliver() -> None:
                self._pending_handles.discard(handle)
                if self._callback_function is None:
                    return
                if self.transport is not None and self.transport.is_closing():
                    return
                engine_ref = getattr(self, "_sim_engine", None)
                if engine_ref is not None:
                    engine_ref._sim_last_chaos_delay_ms = applied_delay
                cb(self, transportAddress, datagram)

            handle = self.loop.call_later(delay_ms / 1000.0, _deliver)
            self._pending_handles.add(handle)
            return

        super().datagram_received(datagram, transportAddress)

    def close_transport(self):
        for handle in list(self._pending_handles):
            handle.cancel()
        self._pending_handles.clear()
        super().close_transport()


class SnmpDeviceAgent:
    """Asyncio SNMP agent hosting a single simulated device on a dedicated UDP port."""

    def __init__(
        self,
        device_id: str,
        device_name: str,
        bind_ip: str,
        port: int,
        store: OidStore,
        snmp_v2: SnmpV2Config,
        snmp_v3_users: list[SnmpV3User],
        engine_id: Optional[str] = None,
        on_poll: Optional[Callable[[PollEvent], None]] = None,
    ) -> None:
        self.device_id = device_id
        self.device_name = device_name
        self.bind_ip = bind_ip
        self.port = port
        self.store = store
        self.snmp_v2 = snmp_v2
        self.snmp_v3_users = list(snmp_v3_users)
        self.engine_id = engine_id or make_engine_id_hex(device_id)
        self._on_poll = on_poll
        self.chaos = DeviceChaosConfig()

        self._engine: Optional[engine.SnmpEngine] = None
        self._transport: Optional[udp.UdpAsyncioTransport] = None
        self._instrum_ctrl: Optional[DynamicMibInstrumController] = None
        self._observer_ctx: dict[str, str] = {"device_name": self.device_name}
        self._running: bool = False

    def update_chaos(self, req: DeviceChaosUpdate) -> DeviceChaosConfig:
        if req.latency_ms is not None:
            self.chaos.latency_ms = req.latency_ms
        if req.jitter_ms is not None:
            self.chaos.jitter_ms = req.jitter_ms
        if req.packet_loss_pct is not None:
            self.chaos.packet_loss_pct = req.packet_loss_pct
        if req.blackhole is not None:
            self.chaos.blackhole = req.blackhole
        if req.reset_counters:
            self.chaos.dropped_packets = 0
            self.chaos.delayed_packets = 0
        logger.info(
            "Updated chaos settings for %s (latency=%dms±%dms, loss=%.1f%%, blackhole=%s)",
            self.device_id,
            self.chaos.latency_ms,
            self.chaos.jitter_ms,
            self.chaos.packet_loss_pct,
            self.chaos.blackhole,
        )
        return self.chaos.model_copy()

    @property
    def running(self) -> bool:
        return self._running

    async def start(self) -> None:
        if self._running:
            return

        # Validate credentials and EngineID BEFORE binding any UDP socket
        validate_engine_id_hex(self.engine_id)
        for user in self.snmp_v3_users:
            validate_v3_user_resolved(user)

        engine_id_bytes = bytes.fromhex(self.engine_id)
        snmp_engine = engine.SnmpEngine(snmpEngineID=v2c.OctetString(engine_id_bytes))

        dispatcher = AsyncioDispatcher()
        snmp_engine.register_transport_dispatcher(dispatcher)

        transport = ChaosUdpAsyncioTransport(
            device_id=self.device_id,
            device_name=self.device_name,
            chaos=self.chaos,
            on_poll=self._on_poll,
        )
        try:
            transport.open_server_mode((self.bind_ip, self.port))
            transport._sim_engine = snmp_engine
            config.add_transport(snmp_engine, udp.DOMAIN_NAME, transport)

            # Wait until the asyncio UDP datagram endpoint is actually bound
            if getattr(transport, "_lport", None) is not None:
                await transport._lport

            # Configure SNMPv2c communities
            if self.snmp_v2.enabled:
                if self.snmp_v2.read_community:
                    config.add_v1_system(
                        snmp_engine,
                        "ro-area",
                        self.snmp_v2.read_community,
                    )
                    config.add_vacm_user(
                        snmp_engine,
                        2,
                        "ro-area",
                        "noAuthNoPriv",
                        readSubTree=(1, 3, 6),
                        writeSubTree=(1, 3, 6)
                        if self.snmp_v2.read_community == self.snmp_v2.write_community
                        else (),
                    )
                if (
                    self.snmp_v2.write_community
                    and self.snmp_v2.write_community != self.snmp_v2.read_community
                ):
                    config.add_v1_system(
                        snmp_engine,
                        "rw-area",
                        self.snmp_v2.write_community,
                    )
                    config.add_vacm_user(
                        snmp_engine,
                        2,
                        "rw-area",
                        "noAuthNoPriv",
                        readSubTree=(1, 3, 6),
                        writeSubTree=(1, 3, 6),
                    )

            # Configure SNMPv3 USM users
            for user in self.snmp_v3_users:
                auth_proto = AUTH_PROTOCOL_MAP[user.auth_protocol]
                priv_proto = PRIV_PROTOCOL_MAP[user.priv_protocol]
                auth_key = user.auth_key if user.auth_protocol != "NONE" else None
                priv_key = user.priv_key if user.priv_protocol != "NONE" else None

                if user.auth_protocol == "NONE":
                    sec_level = "noAuthNoPriv"
                    priv_proto = config.USM_PRIV_NONE
                    priv_key = None
                elif user.priv_protocol == "NONE":
                    sec_level = "authNoPriv"
                else:
                    sec_level = "authPriv"

                config.add_v3_user(
                    snmp_engine,
                    user.username,
                    auth_proto,
                    auth_key,
                    priv_proto,
                    priv_key,
                )
                config.add_vacm_user(
                    snmp_engine,
                    3,
                    user.username,
                    sec_level,
                    readSubTree=(1, 3, 6),
                    writeSubTree=(1, 3, 6) if user.writable else (),
                )

            # Replace default context "" instrumentation with our dynamic OidStore controller
            snmp_context = context.SnmpContext(snmp_engine)
            self._observer_ctx["device_name"] = self.device_name
            instrum_ctrl = DynamicMibInstrumController(
                device_id=self.device_id,
                device_name=self.device_name,
                store=self.store,
                on_poll=self._on_poll,
                snmp_engine=snmp_engine,
            )
            snmp_context.unregister_context_name(v2c.OctetString(""))
            snmp_context.register_context_name(v2c.OctetString(""), instrum_ctrl)

            register_agent_observers(
                snmp_engine=snmp_engine,
                device_id=self.device_id,
                device_name=self.device_name,
                port=self.port,
                engine_id=self.engine_id,
                on_poll=self._on_poll,
                device_name_ref=self._observer_ctx,
            )

            cmdrsp.GetCommandResponder(snmp_engine, snmp_context)
            cmdrsp.NextCommandResponder(snmp_engine, snmp_context)
            cmdrsp.BulkCommandResponder(snmp_engine, snmp_context)
            cmdrsp.SetCommandResponder(snmp_engine, snmp_context)
        except Exception:
            try:
                snmp_engine.close_dispatcher()
            except Exception:
                pass
            try:
                transport.close_transport()
            except Exception:
                pass
            self._engine = None
            self._transport = None
            self._instrum_ctrl = None
            self._running = False
            raise

        self._engine = snmp_engine
        self._transport = transport
        self._instrum_ctrl = instrum_ctrl
        self._running = True
        v3_summary = [
            f"{u.username}({u.auth_protocol}/{u.priv_protocol}{',rw' if u.writable else ',ro'})"
            for u in self.snmp_v3_users
        ]
        logger.info(
            "Started SNMP agent %s (%s) on %s:%d (EngineID=%s, v2c=%s, v3_users=%s)",
            self.device_id,
            self.device_name,
            self.bind_ip,
            self.port,
            self.engine_id,
            self.snmp_v2.enabled,
            v3_summary,
        )

    async def stop(self) -> None:
        if not self._running:
            return
        self._running = False
        if self._engine is not None:
            try:
                self._engine.close_dispatcher()
            except Exception as exc:
                logger.debug("Error closing dispatcher for %s: %s", self.device_id, exc)
            self._engine = None
        if self._transport is not None:
            try:
                self._transport.close_transport()
            except Exception:
                pass
            self._transport = None
        self._instrum_ctrl = None
        logger.info("Stopped SNMP agent %s on port %d", self.device_id, self.port)

    async def reload_credentials(
        self,
        snmp_v2: Optional[SnmpV2Config] = None,
        snmp_v3_users: Optional[list[SnmpV3User]] = None,
        engine_id: Optional[str] = None,
    ) -> None:
        # Validate EngineID and SNMPv3 credentials BEFORE stopping the running SNMP agent
        validated_engine_id = (
            validate_engine_id_hex(engine_id) if engine_id is not None else None
        )
        if snmp_v3_users is not None:
            for user in snmp_v3_users:
                validate_v3_user_resolved(user)

        prev_v2 = self.snmp_v2
        prev_v3 = list(self.snmp_v3_users)
        prev_engine_id = self.engine_id

        was_running = self._running
        if was_running:
            await self.stop()

        if snmp_v2 is not None:
            self.snmp_v2 = snmp_v2
        if snmp_v3_users is not None:
            self.snmp_v3_users = list(snmp_v3_users)
        if validated_engine_id is not None:
            self.engine_id = validated_engine_id

        if was_running:
            try:
                await self.start()
            except Exception:
                # Roll back credentials and restore agent so it isn't left dead
                self.snmp_v2 = prev_v2
                self.snmp_v3_users = prev_v3
                self.engine_id = prev_engine_id
                try:
                    await self.start()
                except Exception:
                    pass
                raise

    async def reconfigure_endpoint(
        self,
        bind_ip: str,
        port: int,
        device_name: Optional[str] = None,
    ) -> None:
        """Update listening bind_ip/port (and optional device name) with rollback on bind failure."""
        prev_ip = self.bind_ip
        prev_port = self.port
        prev_name = self.device_name
        endpoint_changed = (bind_ip != prev_ip) or (port != prev_port)

        if device_name is not None:
            self.device_name = device_name
            self._observer_ctx["device_name"] = device_name
            if self._instrum_ctrl is not None:
                self._instrum_ctrl.device_name = device_name
            if isinstance(self._transport, ChaosUdpAsyncioTransport):
                self._transport._device_name = device_name

        if not endpoint_changed:
            return

        was_running = self._running
        if was_running:
            await self.stop()

        self.bind_ip = bind_ip
        self.port = port

        if was_running:
            try:
                await self.start()
            except Exception:
                self.bind_ip = prev_ip
                self.port = prev_port
                self.device_name = prev_name
                try:
                    await self.start()
                except Exception:
                    pass
                raise
