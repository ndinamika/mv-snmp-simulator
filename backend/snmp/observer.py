"""PySNMP 7 MetaObserver helpers for NMS <-> Simulator packet, auth, and VACM troubleshooting."""

from __future__ import annotations

import datetime
import uuid
from typing import Any, Callable, Optional

from pyasn1.codec.ber import decoder as ber_decoder
from pysnmp.proto import errind
from pysnmp.proto.secmod.rfc3414.service import UsmSecurityParameters

from backend.logging_config import get_traffic_logger
from backend.models.device import PollEvent
from backend.models.trap import TrapLogEntry
from backend.snmp.types import format_oid, parse_oid

traffic_logger = get_traffic_logger()

_SECURITY_LEVEL_MAP = {
    1: "noAuthNoPriv",
    2: "authNoPriv",
    3: "authPriv",
}

_PDU_NAME_MAP = {
    "GetRequestPDU": "GET",
    "GetNextRequestPDU": "GETNEXT",
    "GetBulkRequestPDU": "GETBULK",
    "SetRequestPDU": "SET",
    "SNMPv2TrapPDU": "TRAP",
    "TrapPDU": "TRAP",
    "InformRequestPDU": "INFORM",
}

# RFC 3416 / RFC 1905 error-status codes we surface when VACM/engine rejects before instrum runs
_ACCESS_ERROR_STATUS = {
    6: "noAccess",
    16: "authorizationError",
}


def format_transport_address(transport_addr: Any) -> str:
    """Format a PySNMP transportAddress tuple as 'ip:port'."""
    if isinstance(transport_addr, (tuple, list)) and len(transport_addr) >= 2:
        return f"{transport_addr[0]}:{transport_addr[1]}"
    return str(transport_addr or "unknown")


def security_model_to_version(security_model: Any, mp_model: Any = None) -> str:
    """Map PySNMP securityModel / messageProcessingModel to 'v1', 'v2c', or 'v3'."""
    try:
        sm = int(security_model)
    except Exception:
        sm = 2
    if sm == 1:
        return "v1"
    if sm == 3:
        return "v3"
    if mp_model is not None:
        try:
            mp = int(mp_model)
            if mp == 0:
                return "v1"
            if mp == 3:
                return "v3"
        except Exception:
            pass
    return "v2c"


def security_level_to_str(security_level: Any) -> str:
    try:
        return _SECURITY_LEVEL_MAP.get(int(security_level), str(security_level))
    except Exception:
        return str(security_level or "")


def _safe_str(val: Any) -> str:
    if val is None:
        return ""
    if isinstance(val, (bytes, bytearray)):
        return val.decode("utf-8", errors="replace")
    if hasattr(val, "asOctets"):
        try:
            return val.asOctets().decode("utf-8", errors="replace")
        except Exception:
            pass
    if hasattr(val, "prettyPrint"):
        try:
            return str(val.prettyPrint())
        except Exception:
            pass
    return str(val)


def _safe_hex(val: Any) -> str:
    if val is None:
        return ""
    if isinstance(val, (bytes, bytearray)):
        return val.hex()
    if hasattr(val, "asOctets"):
        try:
            return val.asOctets().hex()
        except Exception:
            pass
    return ""


def decode_v3_security_params(sec_params: Any) -> tuple[str, str, int, int]:
    """Extract (engine_id_hex, username, boots, time) from BER-encoded UsmSecurityParameters."""
    if not sec_params:
        return "", "", 0, 0
    try:
        raw = sec_params.asOctets() if hasattr(sec_params, "asOctets") else bytes(sec_params)
        parsed, _ = ber_decoder.decode(raw, asn1Spec=UsmSecurityParameters())
        engine_id_hex = _safe_hex(parsed.getComponentByName("msgAuthoritativeEngineId"))
        username = _safe_str(parsed.getComponentByName("msgUserName"))
        boots = int(parsed.getComponentByName("msgAuthoritativeEngineBoots"))
        eng_time = int(parsed.getComponentByName("msgAuthoritativeEngineTime"))
        return engine_id_hex, username, boots, eng_time
    except Exception:
        return "", "", 0, 0


def _troubleshooting_hint(error_indication: Any, version: str) -> str:
    err_type = error_indication.__class__.__name__ if error_indication is not None else ""
    if error_indication == errind.unknownCommunityName or err_type == "UnknownCommunityName":
        return "check NMS community string or SNMP version (v1 vs v2c)"
    if (
        error_indication in (errind.unknownUserName, errind.unknownSecurityName)
        or err_type in ("UnknownUserName", "UnknownSecurityName")
    ):
        return "check SNMPv3 username configured on NMS"
    if (
        error_indication in (errind.wrongDigest, errind.authenticationFailure)
        or err_type in ("WrongDigest", "AuthenticationFailure")
    ):
        return "check SNMPv3 auth protocol (MD5/SHA/SHA256) and auth passphrase"
    if error_indication == errind.decryptionError or err_type == "DecryptionError":
        return "check SNMPv3 priv protocol (DES/AES128/AES256) and priv passphrase"
    if error_indication == errind.unsupportedSecurityLevel or err_type == "UnsupportedSecurityLevel":
        return "check SNMPv3 securityLevel (noAuthNoPriv / authNoPriv / authPriv)"
    if error_indication == errind.notInTimeWindow or err_type == "NotInTimeWindow":
        return "SNMPv3 engineBoots/engineTime out of window (NMS may need engine re-discovery)"
    if error_indication == errind.unknownEngineID or err_type == "UnknownEngineID":
        return "authoritative SNMPv3 EngineID mismatch"
    if version == "v1":
        return "agent only has SNMPv2c/v3 enabled"
    return "verify SNMP credentials and protocol settings"


def _attach_sec_context_observers(snmp_engine: Any) -> None:
    """Capture communityName / USM userName while PySNMP's secmod execution context is live."""
    sec_cache: dict[str, str] = {}
    snmp_engine._sim_sec_cache = sec_cache

    def _on_v2_sec(_engine: Any, _execpoint: str, variables: dict[str, Any], _cb_ctx: Any) -> None:
        # PySNMP invokes secmod processIncomingMsg before rfc3412.receiveMessage:request;
        # clear stale state here so each incoming message starts with a clean cache.
        sec_cache.clear()
        comm = _safe_str(variables.get("communityName"))
        if comm:
            sec_cache["community"] = comm
            sec_cache["v2_sec_name"] = _safe_str(variables.get("securityName"))

    def _on_v3_sec(_engine: Any, _execpoint: str, variables: dict[str, Any], _cb_ctx: Any) -> None:
        sec_cache.clear()
        uname = _safe_str(variables.get("userName"))
        if uname:
            sec_cache["v3_user"] = uname
        eid = _safe_hex(variables.get("securityEngineId"))
        if eid:
            sec_cache["v3_engine_id"] = eid

    snmp_engine.observer.register_observer(_on_v2_sec, "rfc2576.processIncomingMsg")
    snmp_engine.observer.register_observer(_on_v3_sec, "rfc3414.processIncomingMsg")


def extract_request_context(snmp_engine: Any) -> dict[str, str]:
    """Read source IP:port, SNMP version, community/username, security level, and PDU op from observer."""
    ctx = {
        "source": "",
        "version": "",
        "security_name": "",
        "security_level": "",
        "pdu_op": "",
        "engine_id": "",
    }
    if snmp_engine is None:
        return ctx

    try:
        req_ctx = snmp_engine.observer.get_execution_context("rfc3412.receiveMessage:request")
    except Exception:
        req_ctx = {}

    if req_ctx:
        ctx["source"] = format_transport_address(req_ctx.get("transportAddress"))
        ctx["version"] = security_model_to_version(
            req_ctx.get("securityModel"), req_ctx.get("messageProcessingModel")
        )
        ctx["security_name"] = _safe_str(req_ctx.get("securityName"))
        ctx["security_level"] = security_level_to_str(req_ctx.get("securityLevel"))
        pdu = req_ctx.get("pdu")
        if pdu is not None:
            ctx["pdu_op"] = _PDU_NAME_MAP.get(pdu.__class__.__name__, "")

    sec_cache: dict[str, str] = getattr(snmp_engine, "_sim_sec_cache", {})

    # Prefer the actual community string (instead of internal 'ro-area'/'rw-area') for v1/v2c
    if ctx["version"] in ("v1", "v2c", ""):
        comm = ""
        try:
            v2_ctx = snmp_engine.observer.get_execution_context("rfc2576.processIncomingMsg")
            comm = _safe_str(v2_ctx.get("communityName"))
        except Exception:
            pass
        if not comm and sec_cache.get("v2_sec_name") == ctx["security_name"]:
            comm = sec_cache.get("community", "")
        if comm:
            ctx["security_name"] = comm

    # Prefer actual USM userName and authoritative securityEngineId for v3
    if ctx["version"] == "v3":
        uname = ""
        eid = ""
        try:
            v3_ctx = snmp_engine.observer.get_execution_context("rfc3414.processIncomingMsg")
            uname = _safe_str(v3_ctx.get("userName"))
            eid = _safe_hex(v3_ctx.get("securityEngineId"))
        except Exception:
            pass
        if not uname:
            uname = sec_cache.get("v3_user", "")
        if not eid:
            eid = sec_cache.get("v3_engine_id", "")
        if uname:
            ctx["security_name"] = uname
        if eid:
            ctx["engine_id"] = eid

    return ctx


def _extract_pdu_oids(pdu: Any) -> list[str]:
    oids: list[str] = []
    if pdu is None:
        return oids
    try:
        from pysnmp.proto.api import v2c

        for oid, _ in v2c.apiPDU.get_varbinds(pdu):
            oids.append(format_oid(parse_oid(oid)))
    except Exception:
        pass
    return oids


def register_agent_observers(
    snmp_engine: Any,
    device_id: str,
    device_name: str,
    port: int,
    engine_id: str,
    on_poll: Optional[Callable[[PollEvent], None]] = None,
    device_name_ref: Optional[dict[str, str]] = None,
) -> None:
    """Attach PySNMP observer callbacks to log auth/USM/VACM failures for an SNMP device agent."""

    def _current_device_name() -> str:
        if device_name_ref is not None:
            return device_name_ref.get("device_name") or device_name
        return device_name

    def _emit_error_event(
        operation: str,
        source: str,
        version: str,
        security_name: str,
        security_level: str,
        error_msg: str,
        oids: Optional[list[str]] = None,
    ) -> None:
        if on_poll is None:
            return
        event = PollEvent(
            timestamp=datetime.datetime.now(datetime.timezone.utc).isoformat(),
            device_id=device_id,
            device_name=_current_device_name(),
            operation=operation,  # type: ignore[arg-type]
            requested_oids=oids or [],
            results=[],
            latency_ms=0.0,
            source=source,
            version=version,
            security_name=security_name,
            security_level=security_level,
            status="error",
            error=error_msg,
        )
        try:
            on_poll(event)
        except Exception:
            pass

    def _on_v2_sm_failure(_engine: Any, _execpoint: str, variables: dict[str, Any], _cb_ctx: Any) -> None:
        source = format_transport_address(variables.get("transportAddress"))
        version = security_model_to_version(variables.get("securityModel"))
        sec_params = variables.get("securityParameters")
        community = ""
        if isinstance(sec_params, (tuple, list)) and len(sec_params) >= 1:
            community = _safe_str(sec_params[0])

        status_info = variables.get("statusInformation")
        err_ind = status_info.get("errorIndication") if status_info is not None and hasattr(status_info, "get") else status_info
        reason = str(err_ind) if err_ind else "SNMPv1/v2c security check failed"
        hint = _troubleshooting_hint(err_ind, version)
        detail = f"{reason} ({hint})"

        traffic_logger.warning(
            "[AUTH_FAIL] device=%s port=%d src=%s ver=%s community=%r reason=%s",
            device_id,
            port,
            source,
            version,
            community,
            detail,
        )
        _emit_error_event(
            operation="AUTH_FAIL",
            source=source,
            version=version,
            security_name=community,
            security_level="noAuthNoPriv",
            error_msg=detail,
        )

    def _on_v3_sm_failure(_engine: Any, _execpoint: str, variables: dict[str, Any], _cb_ctx: Any) -> None:
        source = format_transport_address(variables.get("transportAddress"))
        sec_level = security_level_to_str(variables.get("securityLevel"))
        req_eid, username, boots, eng_time = decode_v3_security_params(
            variables.get("securityParameters")
        )

        status_info = variables.get("statusInformation")
        err_ind = status_info.get("errorIndication") if status_info is not None and hasattr(status_info, "get") else status_info
        err_name = err_ind.__class__.__name__ if err_ind is not None else ""
        reason = str(err_ind) if err_ind else "SNMPv3 USM failure"

        # Normal RFC 3414 initial EngineID discovery probe (empty engineID and empty username)
        if (err_ind == errind.unknownEngineID or err_name == "UnknownEngineID") and not req_eid and not username:
            traffic_logger.debug(
                "[V3_DISCOVERY] device=%s port=%d src=%s initial EngineID discovery probe -> replied with EngineID=%s",
                device_id,
                port,
                source,
                engine_id,
            )
            return

        # Normal time synchronization probe with boots=0, time=0 after EngineID discovery
        if (
            (err_ind == errind.notInTimeWindow or err_name == "NotInTimeWindow")
            and boots == 0
            and eng_time == 0
        ):
            traffic_logger.debug(
                "[V3_TIME_SYNC] device=%s port=%d src=%s user=%r time-window sync probe",
                device_id,
                port,
                source,
                username,
            )
            return

        hint = _troubleshooting_hint(err_ind, "v3")
        eid_info = f" req_engine_id={req_eid or 'none'} expected_engine_id={engine_id}"
        detail = f"{reason} ({hint})"

        traffic_logger.warning(
            "[AUTH_FAIL] device=%s port=%d src=%s ver=v3 user=%r level=%s%s reason=%s",
            device_id,
            port,
            source,
            username,
            sec_level,
            eid_info,
            detail,
        )
        _emit_error_event(
            operation="AUTH_FAIL",
            source=source,
            version="v3",
            security_name=username,
            security_level=sec_level,
            error_msg=detail,
        )

    def _on_response_pdu(_engine: Any, _execpoint: str, variables: dict[str, Any], _cb_ctx: Any) -> None:
        pdu = variables.get("pdu")
        if pdu is None:
            return
        try:
            err_status = int(pdu.getComponentByPosition(1))
        except Exception:
            return
        if err_status not in _ACCESS_ERROR_STATUS:
            return

        status_label = _ACCESS_ERROR_STATUS[err_status]
        source = format_transport_address(variables.get("transportAddress"))
        version = security_model_to_version(
            variables.get("securityModel"), variables.get("messageProcessingModel")
        )
        sec_level = security_level_to_str(variables.get("securityLevel"))
        sec_name = _safe_str(variables.get("securityName"))
        # Resolve actual community string if available in current context or sec cache
        if version in ("v1", "v2c"):
            sec_cache: dict[str, str] = getattr(_engine, "_sim_sec_cache", {})
            if sec_cache.get("v2_sec_name") == sec_name and sec_cache.get("community"):
                sec_name = sec_cache["community"]
        oids = _extract_pdu_oids(pdu)
        detail = f"{status_label}: VACM denied access (check read/write community or SNMPv3 writable permission)"

        traffic_logger.warning(
            "[ACCESS_DENIED] device=%s port=%d src=%s ver=%s sec=%r level=%s oids=%s reason=%s",
            device_id,
            port,
            source,
            version,
            sec_name,
            sec_level,
            oids,
            detail,
        )
        _emit_error_event(
            operation="ACCESS_DENIED",
            source=source,
            version=version,
            security_name=sec_name,
            security_level=sec_level,
            error_msg=detail,
            oids=oids,
        )

    _attach_sec_context_observers(snmp_engine)

    def _on_response_cleanup(_engine: Any, _execpoint: str, variables: dict[str, Any], _cb_ctx: Any) -> None:
        _on_response_pdu(_engine, _execpoint, variables, _cb_ctx)
        sec_cache = getattr(_engine, "_sim_sec_cache", None)
        if isinstance(sec_cache, dict):
            sec_cache.clear()

    snmp_engine.observer.register_observer(
        _on_v2_sm_failure, "rfc2576.prepareDataElements:sm-failure"
    )
    snmp_engine.observer.register_observer(
        _on_v3_sm_failure, "rfc3412.prepareDataElements:sm-failure"
    )
    snmp_engine.observer.register_observer(
        _on_response_cleanup, "rfc3412.returnResponsePdu"
    )


def register_trap_receiver_observers(
    snmp_engine: Any,
    bind_ip: str,
    port: int,
    on_trap: Optional[Callable[[TrapLogEntry], None]] = None,
) -> None:
    """Attach PySNMP observer callbacks to log dropped/unauthenticated inbound traps."""

    def _emit_trap_error(
        source: str,
        version: str,
        security_name: str,
        security_level: str,
        engine_id: str,
        error_msg: str,
    ) -> None:
        if on_trap is None:
            return
        entry = TrapLogEntry(
            id=str(uuid.uuid4())[:8],
            timestamp=datetime.datetime.now(datetime.timezone.utc).isoformat(),
            direction="inbound",
            source=source,
            destination=f"{bind_ip}:{port} (Built-In Receiver)",
            version=version,
            pdu_type="trap",
            trap_oid="auth-error",
            trap_name="Inbound Trap Auth Failed",
            severity="warning",
            varbinds=[],
            status="error",
            error=error_msg,
            security_name=security_name,
            security_level=security_level,
            engine_id=engine_id,
        )
        try:
            on_trap(entry)
        except Exception:
            pass

    def _on_v2_trap_sm_failure(_engine: Any, _execpoint: str, variables: dict[str, Any], _cb_ctx: Any) -> None:
        source = format_transport_address(variables.get("transportAddress"))
        version = security_model_to_version(variables.get("securityModel"))
        sec_params = variables.get("securityParameters")
        community = ""
        if isinstance(sec_params, (tuple, list)) and len(sec_params) >= 1:
            community = _safe_str(sec_params[0])

        status_info = variables.get("statusInformation")
        err_ind = status_info.get("errorIndication") if status_info is not None and hasattr(status_info, "get") else status_info
        reason = str(err_ind) if err_ind else "Inbound trap community check failed"
        detail = f"{reason} ({_troubleshooting_hint(err_ind, version)})"

        traffic_logger.warning(
            "[TRAP_IN_AUTH_FAIL] port=%d src=%s ver=%s community=%r reason=%s",
            port,
            source,
            version,
            community,
            detail,
        )
        _emit_trap_error(
            source=source,
            version=version,
            security_name=community,
            security_level="noAuthNoPriv",
            engine_id="",
            error_msg=detail,
        )

    def _on_v3_trap_sm_failure(_engine: Any, _execpoint: str, variables: dict[str, Any], _cb_ctx: Any) -> None:
        source = format_transport_address(variables.get("transportAddress"))
        sec_level = security_level_to_str(variables.get("securityLevel"))
        req_eid, username, boots, eng_time = decode_v3_security_params(
            variables.get("securityParameters")
        )

        status_info = variables.get("statusInformation")
        err_ind = status_info.get("errorIndication") if status_info is not None and hasattr(status_info, "get") else status_info
        err_name = err_ind.__class__.__name__ if err_ind is not None else ""
        reason = str(err_ind) if err_ind else "Inbound SNMPv3 trap USM failure"

        # Normal SNMPv3 INFORM engine discovery probe
        if (err_ind == errind.unknownEngineID or err_name == "UnknownEngineID") and not req_eid and not username:
            traffic_logger.debug(
                "[TRAP_RX_V3_DISCOVERY] port=%d src=%s SNMPv3 INFORM EngineID discovery probe",
                port,
                source,
            )
            return
        if (
            (err_ind == errind.notInTimeWindow or err_name == "NotInTimeWindow")
            and boots == 0
            and eng_time == 0
        ):
            traffic_logger.debug(
                "[TRAP_RX_V3_TIME_SYNC] port=%d src=%s user=%r time-window sync probe",
                port,
                source,
                username,
            )
            return

        detail = f"{reason} ({_troubleshooting_hint(err_ind, 'v3')})"
        traffic_logger.warning(
            "[TRAP_IN_AUTH_FAIL] port=%d src=%s ver=v3 user=%r level=%s engine_id=%s reason=%s",
            port,
            source,
            username,
            sec_level,
            req_eid or "none",
            detail,
        )
        _emit_trap_error(
            source=source,
            version="v3",
            security_name=username,
            security_level=sec_level,
            engine_id=req_eid,
            error_msg=detail,
        )

    _attach_sec_context_observers(snmp_engine)
    snmp_engine.observer.register_observer(
        _on_v2_trap_sm_failure, "rfc2576.prepareDataElements:sm-failure"
    )
    snmp_engine.observer.register_observer(
        _on_v3_trap_sm_failure, "rfc3412.prepareDataElements:sm-failure"
    )
