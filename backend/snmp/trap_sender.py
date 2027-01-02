"""Asyncio SNMPv2c / SNMPv3 Trap & Inform Originator using PySNMP 7."""

from __future__ import annotations

import asyncio
import datetime
import hashlib
import uuid
from typing import Literal, Optional

from pysnmp.hlapi.v3arch.asyncio import (
    CommunityData,
    ContextData,
    NotificationType,
    ObjectIdentity,
    ObjectType,
    SnmpEngine,
    UdpTransportTarget,
    UsmUserData,
    send_notification,
)
from pysnmp.proto.api import v2c

from backend.logging_config import get_traffic_logger
from backend.models.trap import TrapDestination, TrapLogEntry, TrapVarBind
from backend.snmp.types import (
    HL_AUTH_PROTOCOL_MAP,
    HL_PRIV_PROTOCOL_MAP,
    format_oid,
    parse_oid,
    to_pysnmp_value,
)

traffic_logger = get_traffic_logger()


class SnmpTrapSender:
    """Sends SNMPv2c and SNMPv3 Traps or Informs to configured destinations.

    Maintains a persistent ``SnmpEngine`` per authoritative EngineID so
    RFC 3414 ``snmpEngineBoots`` / ``snmpEngineTime`` advance monotonically
    across traps and bursts do not churn dispatcher sockets.
    """

    def __init__(self) -> None:
        self._engines: dict[str, SnmpEngine] = {}

    def _get_engine(self, engine_id_hex: Optional[str]) -> tuple[SnmpEngine, str]:
        if engine_id_hex:
            key = engine_id_hex.lower()
            cached = self._engines.get(key)
            if cached is not None:
                return cached, key
            snmp_engine = SnmpEngine(snmpEngineID=v2c.OctetString(bytes.fromhex(key)))
            self._engines[key] = snmp_engine
            return snmp_engine, key

        key = "__default__"
        cached = self._engines.get(key)
        if cached is not None:
            return cached, cached.snmpEngineID.asOctets().hex()
        snmp_engine = SnmpEngine()
        self._engines[key] = snmp_engine
        return snmp_engine, snmp_engine.snmpEngineID.asOctets().hex()

    def remove_engine(self, engine_id_hex: Optional[str]) -> None:
        if not engine_id_hex:
            return
        eng = self._engines.pop(engine_id_hex.lower(), None)
        if eng is not None:
            try:
                eng.close_dispatcher()
            except Exception:
                pass

    def close(self) -> None:
        for eng in list(self._engines.values()):
            try:
                eng.close_dispatcher()
            except Exception:
                pass
        self._engines.clear()

    async def send_trap(
        self,
        destination: TrapDestination,
        trap_oid: str,
        varbinds: list[TrapVarBind],
        device_id: Optional[str] = None,
        device_name: Optional[str] = None,
        source_label: str = "simulator",
        engine_id_hex: Optional[str] = None,
        trap_name: str = "",
        severity: str = "info",
        uptime_ticks: Optional[int] = None,
        known_receiver_port: Optional[int] = None,
    ) -> TrapLogEntry:
        clean_trap_oid = format_oid(parse_oid(trap_oid))
        ts = datetime.datetime.now(datetime.timezone.utc).isoformat()

        # Reuse persistent engine ID for TRAPs so SNMPv3 trap receivers see monotonic
        # engineBoots/engineTime. Use an isolated short-lived engine for INFORMs because
        # the receiver is authoritative (RFC 3414) and an isolated UDP socket avoids
        # Windows ProactorEventLoop WinError 10054 poisoning from prior unreachable traps.
        ephemeral_engine: Optional[SnmpEngine] = None
        if destination.pdu_type == "inform":
            if engine_id_hex:
                effective_engine_id = engine_id_hex.lower()
                ephemeral_engine = SnmpEngine(
                    snmpEngineID=v2c.OctetString(bytes.fromhex(effective_engine_id))
                )
            else:
                ephemeral_engine = SnmpEngine()
                effective_engine_id = ephemeral_engine.snmpEngineID.asOctets().hex()
            snmp_engine = ephemeral_engine
        else:
            snmp_engine, effective_engine_id = self._get_engine(engine_id_hex)
        if destination.version == "v3":
            security_name = destination.v3_username
            if destination.v3_auth_protocol == "NONE":
                security_level = "noAuthNoPriv"
            elif destination.v3_priv_protocol == "NONE":
                security_level = "authNoPriv"
            else:
                security_level = "authPriv"
        else:
            security_name = destination.community
            security_level = "noAuthNoPriv"

        try:
            if destination.version == "v3":
                auth_proto = HL_AUTH_PROTOCOL_MAP[destination.v3_auth_protocol]
                priv_proto = HL_PRIV_PROTOCOL_MAP[destination.v3_priv_protocol]
                auth_key = (
                    destination.v3_auth_key
                    if destination.v3_auth_protocol != "NONE"
                    else None
                )
                priv_key = (
                    destination.v3_priv_key
                    if destination.v3_priv_protocol != "NONE"
                    and destination.v3_auth_protocol != "NONE"
                    else None
                )
                sec_data = UsmUserData(
                    userName=destination.v3_username,
                    authKey=auth_key,
                    privKey=priv_key,
                    authProtocol=auth_proto,
                    privProtocol=priv_proto,
                    securityEngineId=v2c.OctetString(bytes.fromhex(engine_id_hex))
                    if (engine_id_hex and destination.pdu_type == "trap")
                    else None,
                )
            else:
                # Scope SNMPv2c communityIndex per (host, port, community) so PySNMP's
                # SNMP-COMMUNITY-MIB transport tag never collides across destinations
                # sharing a community string (which would otherwise drop INFORM ACKs).
                comm_index = (
                    "c"
                    + hashlib.sha256(
                        f"{destination.host}:{destination.port}:{destination.community}".encode(
                            "utf-8"
                        )
                    ).hexdigest()[:16]
                )
                sec_data = CommunityData(comm_index, destination.community, mpModel=1)

            target = await UdpTransportTarget.create(
                (destination.host, destination.port), timeout=2.0, retries=1
            )

            # Build raw OID varbinds so we never depend on external compiled MIB files
            pysnmp_vbs: list[ObjectType] = []
            if uptime_ticks is not None:
                pysnmp_vbs.append(
                    ObjectType(
                        ObjectIdentity("1.3.6.1.2.1.1.3.0"),
                        v2c.TimeTicks(int(uptime_ticks) % (2**32)),
                    )
                )

            vb_log: list[dict[str, str]] = []
            for vb in varbinds:
                vb_oid_str = format_oid(parse_oid(vb.oid))
                vb_val = to_pysnmp_value(vb.type, vb.value)
                pysnmp_vbs.append(ObjectType(ObjectIdentity(vb_oid_str), vb_val))
                vb_log.append(
                    {
                        "oid": vb_oid_str,
                        "name": vb.name or vb_oid_str,
                        "type": vb.type,
                        "value": vb_val.prettyPrint()
                        if isinstance(vb.value, bytes)
                        else str(vb.value),
                    }
                )

            notif = NotificationType(ObjectIdentity(clean_trap_oid)).add_varbinds(*pysnmp_vbs)

            error_indication, error_status, error_index, _ = await send_notification(
                snmp_engine,
                sec_data,
                target,
                ContextData(),
                destination.pdu_type,
                notif,
            )

            status: Literal["sent", "received", "error"]
            if error_indication:
                err_msg = str(error_indication)
                status = "error"
            elif error_status:
                err_msg = f"{error_status.prettyPrint()} at index {error_index}"
                status = "error"
            else:
                err_msg = None
                status = "sent"

        except Exception as exc:
            err_msg = str(exc)
            status = "error"
            vb_log = [
                {
                    "oid": vb.oid,
                    "name": vb.name or vb.oid,
                    "type": vb.type,
                    "value": str(vb.value),
                }
                for vb in varbinds
            ]
        finally:
            if ephemeral_engine is not None:
                try:
                    ephemeral_engine.close_dispatcher()
                except Exception:
                    pass

        delivery_note: Optional[str] = None
        if status == "sent":
            delivery_note = "inform ack" if destination.pdu_type == "inform" else "udp trap"
        elif status == "error" and destination.pdu_type == "inform":
            delivery_note = "no ack"

        entry = TrapLogEntry(
            id=str(uuid.uuid4())[:8],
            timestamp=ts,
            direction="outbound",
            device_id=device_id,
            device_name=device_name,
            source=source_label,
            destination=f"{destination.host}:{destination.port} ({destination.name})",
            version=destination.version,
            pdu_type=destination.pdu_type,
            trap_oid=clean_trap_oid,
            trap_name=trap_name or clean_trap_oid,
            severity=severity,
            varbinds=vb_log,
            status=status,
            delivery_note=delivery_note,
            error=err_msg,
            security_name=security_name,
            security_level=security_level,
            engine_id=effective_engine_id if destination.version == "v3" else "",
        )
        if status == "error":
            traffic_logger.error(
                "[TRAP_OUT_ERR] device=%s dst=%s:%d (%s) ver=%s pdu=%s sec=%r level=%s engine_id=%s oid=.%s error=%s%s",
                device_id or "simulator",
                destination.host,
                destination.port,
                destination.name,
                destination.version,
                destination.pdu_type,
                security_name,
                security_level,
                entry.engine_id or "-",
                clean_trap_oid,
                err_msg,
                f' note="{delivery_note}"' if delivery_note else "",
            )
        else:
            traffic_logger.info(
                "[TRAP_OUT] device=%s dst=%s:%d (%s) ver=%s pdu=%s sec=%r level=%s engine_id=%s oid=.%s varbinds=%d status=sent%s",
                device_id or "simulator",
                destination.host,
                destination.port,
                destination.name,
                destination.version,
                destination.pdu_type,
                security_name,
                security_level,
                entry.engine_id or "-",
                clean_trap_oid,
                len(vb_log),
                f' note="{delivery_note}"' if delivery_note else "",
            )
        return entry

    async def send_burst(
        self,
        destinations: list[TrapDestination],
        trap_oid: str,
        varbinds: list[TrapVarBind],
        repeat_count: int = 1,
        interval_ms: int = 500,
        allow_disabled: bool = False,
        **kwargs,
    ) -> list[TrapLogEntry]:
        logs: list[TrapLogEntry] = []
        target_dests = destinations if allow_disabled else [d for d in destinations if d.enabled]
        for i in range(repeat_count):
            tasks = [
                self.send_trap(dest, trap_oid, varbinds, **kwargs)
                for dest in target_dests
            ]
            if tasks:
                batch = await asyncio.gather(*tasks)
                logs.extend(batch)
            if i < repeat_count - 1:
                await asyncio.sleep(interval_ms / 1000.0)
        return logs
