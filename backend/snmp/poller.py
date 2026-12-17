"""Built-in real UDP SNMP client (GET & WALK) for UI self-testing and verification."""

from __future__ import annotations

import logging
import time
from typing import Optional

from pysnmp.hlapi.v3arch.asyncio import (
    CommunityData,
    ContextData,
    ObjectIdentity,
    ObjectType,
    SnmpEngine,
    UdpTransportTarget,
    UsmUserData,
    get_cmd,
    walk_cmd,
)

from backend.models.device import SelfPollResponse, SnmpV2Config, SnmpV3User
from backend.snmp.types import (
    HL_AUTH_PROTOCOL_MAP,
    HL_PRIV_PROTOCOL_MAP,
    format_oid,
    parse_oid,
)

logger = logging.getLogger(__name__)


async def run_self_poll(
    device_id: str,
    host: str,
    port: int,
    oid: str,
    operation: str = "GET",
    version: str = "v2c",
    snmp_v2: Optional[SnmpV2Config] = None,
    snmp_v3_users: Optional[list[SnmpV3User]] = None,
    community: Optional[str] = None,
    username: Optional[str] = None,
    max_results: int = 100,
) -> SelfPollResponse:
    start_ts = time.perf_counter()
    target_str = f"{host}:{port}"
    clean_oid = format_oid(parse_oid(oid))
    snmp_engine = SnmpEngine()

    try:
        if version == "v3":
            users = snmp_v3_users or []
            chosen = next(
                (u for u in users if not username or u.username == username),
                users[0] if users else SnmpV3User(),
            )
            sec_data = UsmUserData(
                userName=chosen.username,
                authKey=chosen.auth_key if chosen.auth_protocol != "NONE" else None,
                privKey=chosen.priv_key
                if chosen.priv_protocol != "NONE" and chosen.auth_protocol != "NONE"
                else None,
                authProtocol=HL_AUTH_PROTOCOL_MAP[chosen.auth_protocol],
                privProtocol=HL_PRIV_PROTOCOL_MAP[chosen.priv_protocol],
            )
        else:
            comm = community or (snmp_v2.read_community if snmp_v2 else "public")
            sec_data = CommunityData(comm, mpModel=1)

        target = await UdpTransportTarget.create((host, port), timeout=2.0, retries=1)
        results: list[dict[str, str]] = []

        if operation == "GET":
            err_ind, err_stat, err_idx, var_binds = await get_cmd(
                snmp_engine,
                sec_data,
                target,
                ContextData(),
                ObjectType(ObjectIdentity(clean_oid)),
            )
            if err_ind:
                raise RuntimeError(str(err_ind))
            if err_stat:
                raise RuntimeError(f"{err_stat.prettyPrint()} at {err_idx}")
            for vb_oid, vb_val in var_binds:
                results.append(
                    {
                        "oid": format_oid(parse_oid(vb_oid)),
                        "type": vb_val.__class__.__name__,
                        "value": vb_val.prettyPrint(),
                    }
                )
        else:
            async for err_ind, err_stat, err_idx, var_binds in walk_cmd(
                snmp_engine,
                sec_data,
                target,
                ContextData(),
                ObjectType(ObjectIdentity(clean_oid)),
                lexicographicMode=False,
            ):
                if err_ind:
                    raise RuntimeError(str(err_ind))
                if err_stat:
                    raise RuntimeError(f"{err_stat.prettyPrint()} at {err_idx}")
                for vb_oid, vb_val in var_binds:
                    results.append(
                        {
                            "oid": format_oid(parse_oid(vb_oid)),
                            "type": vb_val.__class__.__name__,
                            "value": vb_val.prettyPrint(),
                        }
                    )
                if len(results) >= max_results:
                    break

        duration_ms = round((time.perf_counter() - start_ts) * 1000.0, 2)
        logger.debug(
            "Self-poll OK: device=%s target=%s op=%s ver=%s oid=.%s results=%d latency=%.2fms",
            device_id,
            target_str,
            operation,
            version,
            clean_oid,
            len(results),
            duration_ms,
        )
        return SelfPollResponse(
            ok=True,
            device_id=device_id,
            target=target_str,
            operation=operation,
            version=version,
            duration_ms=duration_ms,
            results=results,
        )
    except Exception as exc:
        duration_ms = round((time.perf_counter() - start_ts) * 1000.0, 2)
        logger.warning(
            "Self-poll FAILED: device=%s target=%s op=%s ver=%s oid=.%s error=%s latency=%.2fms",
            device_id,
            target_str,
            operation,
            version,
            clean_oid,
            exc,
            duration_ms,
        )
        return SelfPollResponse(
            ok=False,
            device_id=device_id,
            target=target_str,
            operation=operation,
            version=version,
            duration_ms=duration_ms,
            error=str(exc),
        )
    finally:
        try:
            snmp_engine.close_dispatcher()
        except Exception:
            pass
