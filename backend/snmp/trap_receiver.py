"""Built-in asyncio SNMPv2c / SNMPv3 UDP Trap & Inform Receiver for local testing."""

from __future__ import annotations

import datetime
import logging
import uuid
from typing import Callable, Optional

from pysnmp.carrier.asyncio.dgram import udp
from pysnmp.carrier.asyncio.dispatch import AsyncioDispatcher
from pysnmp.entity import config, engine
from pysnmp.entity.rfc3413 import ntfrcv
from pysnmp.proto.api import v2c

from backend.logging_config import get_traffic_logger
from backend.models.device import SnmpV3User
from backend.models.trap import TrapLogEntry
from backend.snmp.observer import extract_request_context, register_trap_receiver_observers
from backend.snmp.types import AUTH_PROTOCOL_MAP, PRIV_PROTOCOL_MAP, format_oid, parse_oid

logger = logging.getLogger(__name__)
traffic_logger = get_traffic_logger()

SNMP_TRAP_OID = "1.3.6.1.6.3.1.1.4.1.0"


class BuiltInTrapReceiver:
    """Listens on a local UDP port to capture and decode SNMPv2c & SNMPv3 traps/informs."""

    def __init__(
        self,
        bind_ip: str = "0.0.0.0",
        port: int = 1160,
        on_trap: Optional[Callable[[TrapLogEntry], None]] = None,
    ) -> None:
        self.bind_ip = bind_ip
        self.port = port
        self._on_trap = on_trap
        self._engine: Optional[engine.SnmpEngine] = None
        self._running = False
        self._community_seq = 0
        self._registered_communities: dict[str, str] = {}
        self._registered_v3_users: dict[tuple[str, str], tuple[str, str, str, str]] = {}

    @property
    def running(self) -> bool:
        return self._running

    async def start(
        self,
        communities: Optional[list[str]] = None,
        v3_users: Optional[list[tuple[SnmpV3User, Optional[str]]]] = None,
    ) -> None:
        if self._running:
            return

        snmp_engine = engine.SnmpEngine()
        dispatcher = AsyncioDispatcher()
        snmp_engine.register_transport_dispatcher(dispatcher)

        transport = udp.UdpAsyncioTransport().open_server_mode((self.bind_ip, self.port))
        config.add_transport(snmp_engine, udp.DOMAIN_NAME, transport)

        if getattr(transport, "_lport", None) is not None:
            await transport._lport

        self._engine = snmp_engine
        self._community_seq = 0
        self._registered_communities.clear()
        self._registered_v3_users.clear()

        for comm in communities or ["public", "private"]:
            self.register_community(comm)

        for user, eng_id_hex in v3_users or []:
            self.register_v3_user(user, eng_id_hex)

        register_trap_receiver_observers(
            snmp_engine=snmp_engine,
            bind_ip=self.bind_ip,
            port=self.port,
            on_trap=self._on_trap,
        )
        ntfrcv.NotificationReceiver(snmp_engine, self._cb_fun)
        self._running = True
        logger.info("Built-in SNMP Trap Receiver listening on %s:%d", self.bind_ip, self.port)

    def register_community(self, community: str) -> None:
        if self._engine is None or not community or community in self._registered_communities:
            return
        self._community_seq += 1
        idx = f"trap-area-{self._community_seq}"
        config.add_v1_system(self._engine, idx, community)
        self._registered_communities[community] = idx

    def unregister_community(self, community: str) -> None:
        if self._engine is None:
            return
        idx = self._registered_communities.pop(community, None)
        if idx is not None:
            try:
                config.del_v1_system(self._engine, idx)
            except Exception as exc:
                logger.debug("Error removing trap community %r: %s", community, exc)

    def register_v3_user(
        self, user: SnmpV3User, security_engine_id_hex: Optional[str] = None
    ) -> None:
        if self._engine is None or not user.username:
            return
        eng_key = (security_engine_id_hex or "").lower()
        key = (user.username, eng_key)
        cred_sig = (
            user.auth_protocol,
            user.auth_key,
            user.priv_protocol,
            user.priv_key,
        )
        if self._registered_v3_users.get(key) == cred_sig:
            return

        auth_proto = AUTH_PROTOCOL_MAP[user.auth_protocol]
        priv_proto = PRIV_PROTOCOL_MAP[user.priv_protocol]
        auth_key = user.auth_key if user.auth_protocol != "NONE" else None
        priv_key = (
            user.priv_key
            if user.priv_protocol != "NONE" and user.auth_protocol != "NONE"
            else None
        )
        sec_eng = (
            v2c.OctetString(bytes.fromhex(eng_key))
            if eng_key
            else None
        )

        # Register or overwrite USM credentials (supports live SNMPv3 key rotation)
        config.add_v3_user(
            self._engine,
            user.username,
            auth_proto,
            auth_key,
            priv_proto,
            priv_key,
            securityEngineId=sec_eng,
        )
        self._registered_v3_users[key] = cred_sig

    def unregister_v3_user(
        self, username: str, security_engine_id_hex: Optional[str] = None
    ) -> None:
        if self._engine is None:
            return
        eng_key = (security_engine_id_hex or "").lower()
        key = (username, eng_key)
        if key not in self._registered_v3_users:
            return
        self._registered_v3_users.pop(key, None)
        sec_eng = v2c.OctetString(bytes.fromhex(eng_key)) if eng_key else None
        try:
            config.del_v3_user(self._engine, username, securityEngineId=sec_eng)
        except Exception as exc:
            logger.debug("Error removing trap v3 user %r: %s", username, exc)

    def sync_credentials(
        self,
        communities: list[str],
        v3_users: list[tuple[SnmpV3User, Optional[str]]],
    ) -> None:
        """Synchronize registered trap receiver credentials (adds, updates, and revokes)."""
        if self._engine is None or not self._running:
            return

        desired_comms = {c for c in communities if c}
        for stale_comm in list(self._registered_communities.keys()):
            if stale_comm not in desired_comms:
                self.unregister_community(stale_comm)
        for comm in sorted(desired_comms):
            self.register_community(comm)

        desired_v3_keys: set[tuple[str, str]] = set()
        for user, eng_id_hex in v3_users:
            if not user.username:
                continue
            eng_key = (eng_id_hex or "").lower()
            desired_v3_keys.add((user.username, eng_key))
            self.register_v3_user(user, eng_key or None)

        for stale_key in list(self._registered_v3_users.keys()):
            if stale_key not in desired_v3_keys:
                self.unregister_v3_user(stale_key[0], stale_key[1] or None)

    def _cb_fun(
        self,
        snmpEngine,
        stateReference,
        contextEngineId,
        contextName,
        varBinds,
        cbCtx,
    ) -> None:
        req_ctx = extract_request_context(snmpEngine)
        source_str = req_ctx.get("source") or "unknown"
        version = req_ctx.get("version") or "v2c"
        security_name = req_ctx.get("security_name", "")
        security_level = req_ctx.get("security_level", "")
        engine_id = req_ctx.get("engine_id", "")
        pdu_type = "inform" if req_ctx.get("pdu_op") == "INFORM" else "trap"

        trap_oid = ""
        vb_list: list[dict[str, str]] = []
        for oid, val in varBinds:
            oid_str = format_oid(parse_oid(oid))
            val_str = val.prettyPrint()
            if oid_str == SNMP_TRAP_OID:
                trap_oid = format_oid(parse_oid(val))
            vb_list.append(
                {
                    "oid": oid_str,
                    "name": oid_str,
                    "type": val.__class__.__name__,
                    "value": val_str,
                }
            )

        entry = TrapLogEntry(
            id=str(uuid.uuid4())[:8],
            timestamp=datetime.datetime.now(datetime.timezone.utc).isoformat(),
            direction="inbound",
            source=source_str,
            destination=f"{self.bind_ip}:{self.port} (Built-In Receiver)",
            version=version,
            pdu_type=pdu_type,
            trap_oid=trap_oid or "unknown",
            trap_name=trap_oid or "Incoming Trap",
            severity="info",
            varbinds=vb_list,
            status="received",
            security_name=security_name,
            security_level=security_level,
            engine_id=engine_id,
        )
        traffic_logger.info(
            "[TRAP_IN] port=%d src=%s ver=%s pdu=%s sec=%r level=%s engine_id=%s oid=.%s varbinds=%d",
            self.port,
            source_str,
            version,
            pdu_type,
            security_name,
            security_level or "-",
            engine_id or "-",
            entry.trap_oid,
            len(vb_list),
        )
        if self._on_trap:
            try:
                self._on_trap(entry)
            except Exception:
                pass

    async def stop(self) -> None:
        if not self._running:
            return
        self._running = False
        if self._engine is not None:
            try:
                self._engine.close_dispatcher()
            except Exception:
                pass
            self._engine = None
        logger.info("Stopped Built-in SNMP Trap Receiver")
