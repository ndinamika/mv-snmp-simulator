"""Per-device PySNMP 7 asyncio SNMPv2c / SNMPv3 UDP Agent."""

from __future__ import annotations

import logging
from typing import Callable, Optional

from pysnmp.carrier.asyncio.dgram import udp
from pysnmp.carrier.asyncio.dispatch import AsyncioDispatcher
from pysnmp.entity import config, engine
from pysnmp.entity.rfc3413 import cmdrsp, context
from pysnmp.proto.api import v2c

from backend.models.device import PollEvent, SnmpV2Config, SnmpV3User
from backend.snmp.instrum import DynamicMibInstrumController
from backend.snmp.observer import register_agent_observers
from backend.snmp.oid_store import OidStore
from backend.snmp.types import AUTH_PROTOCOL_MAP, PRIV_PROTOCOL_MAP, make_engine_id_hex

logger = logging.getLogger(__name__)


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

        self._engine: Optional[engine.SnmpEngine] = None
        self._transport: Optional[udp.UdpAsyncioTransport] = None
        self._running: bool = False

    @property
    def running(self) -> bool:
        return self._running

    async def start(self) -> None:
        if self._running:
            return

        engine_id_bytes = bytes.fromhex(self.engine_id)
        snmp_engine = engine.SnmpEngine(snmpEngineID=v2c.OctetString(engine_id_bytes))

        dispatcher = AsyncioDispatcher()
        snmp_engine.register_transport_dispatcher(dispatcher)

        transport = udp.UdpAsyncioTransport().open_server_mode((self.bind_ip, self.port))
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
        )

        cmdrsp.GetCommandResponder(snmp_engine, snmp_context)
        cmdrsp.NextCommandResponder(snmp_engine, snmp_context)
        cmdrsp.BulkCommandResponder(snmp_engine, snmp_context)
        cmdrsp.SetCommandResponder(snmp_engine, snmp_context)

        self._engine = snmp_engine
        self._transport = transport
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
        self._transport = None
        logger.info("Stopped SNMP agent %s on port %d", self.device_id, self.port)

    async def reload_credentials(
        self,
        snmp_v2: Optional[SnmpV2Config] = None,
        snmp_v3_users: Optional[list[SnmpV3User]] = None,
        engine_id: Optional[str] = None,
    ) -> None:
        was_running = self._running
        if was_running:
            await self.stop()
        if snmp_v2 is not None:
            self.snmp_v2 = snmp_v2
        if snmp_v3_users is not None:
            self.snmp_v3_users = list(snmp_v3_users)
        if engine_id is not None:
            self.engine_id = engine_id
        if was_running:
            await self.start()
