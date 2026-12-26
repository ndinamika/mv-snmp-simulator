"""Custom PySNMP 7 AbstractMibInstrumController backed by OidStore."""

from __future__ import annotations

import datetime
import time
from typing import Any, Callable, Optional

from pysnmp.proto.api import v2c
from pysnmp.smi import error as smi_error
from pysnmp.smi import exval, instrum

from backend.logging_config import get_traffic_logger
from backend.models.device import PollEvent
from backend.snmp.observer import extract_request_context
from backend.snmp.oid_store import OidStore
from backend.snmp.types import format_oid, from_pysnmp_value, parse_oid, to_pysnmp_value

traffic_logger = get_traffic_logger()


def _summarize_results(results: list[dict[str, str]], max_items: int = 4) -> str:
    parts = [f"{r['oid']}={r['value']}({r['type']})" for r in results[:max_items]]
    if len(results) > max_items:
        parts.append(f"...+{len(results) - max_items} more")
    return ", ".join(parts)


class DynamicMibInstrumController(instrum.AbstractMibInstrumController):
    """Routes incoming SNMP GET / GETNEXT / GETBULK / SET directly to a device's OidStore."""

    def __init__(
        self,
        device_id: str,
        device_name: str,
        store: OidStore,
        on_poll: Optional[Callable[[PollEvent], None]] = None,
        snmp_engine: Any = None,
    ) -> None:
        self.device_id = device_id
        self.device_name = device_name
        self.store = store
        self._on_poll = on_poll
        self._snmp_engine = snmp_engine

    def _emit_poll(
        self,
        operation: str,
        req_oids: list[str],
        results: list[dict[str, str]],
        start_ts: float,
        status: str = "ok",
        error_msg: Optional[str] = None,
    ) -> None:
        raw_latency_ms = (time.perf_counter() - start_ts) * 1000.0
        chaos_delay_ms = 0.0
        if self._snmp_engine is not None:
            delay_val = getattr(self._snmp_engine, "_sim_last_chaos_delay_ms", 0.0)
            if isinstance(delay_val, (int, float)) and delay_val > 0:
                chaos_delay_ms = float(delay_val)
                self._snmp_engine._sim_last_chaos_delay_ms = 0.0
        latency_ms = round(max(0.0, raw_latency_ms + chaos_delay_ms), 2)
        req_ctx = extract_request_context(self._snmp_engine)
        effective_op = operation
        if operation == "GETNEXT" and req_ctx.get("pdu_op") == "GETBULK":
            effective_op = "GETBULK"

        source = req_ctx.get("source", "")
        version = req_ctx.get("version", "")
        security_name = req_ctx.get("security_name", "")
        security_level = req_ctx.get("security_level", "")

        if status == "error":
            traffic_logger.warning(
                "[POLL_ERR] device=%s src=%s ver=%s sec=%r level=%s op=%s oids=%s error=%s latency=%.2fms",
                self.device_id,
                source or "unknown",
                version or "?",
                security_name,
                security_level or "-",
                effective_op,
                req_oids,
                error_msg,
                latency_ms,
            )
        else:
            missing = [
                r["oid"]
                for r in results
                if r.get("type") in ("NoSuchObject", "NoSuchInstance")
            ]
            if missing:
                traffic_logger.info(
                    "[POLL_MISS] device=%s src=%s ver=%s sec=%r op=%s missing_oids=%s results=[%s] latency=%.2fms",
                    self.device_id,
                    source or "unknown",
                    version or "?",
                    security_name,
                    effective_op,
                    missing,
                    _summarize_results(results),
                    latency_ms,
                )
            else:
                traffic_logger.info(
                    "[POLL] device=%s src=%s ver=%s sec=%r op=%s oids=%s results=[%s] latency=%.2fms",
                    self.device_id,
                    source or "unknown",
                    version or "?",
                    security_name,
                    effective_op,
                    req_oids[:4] if len(req_oids) > 4 else req_oids,
                    _summarize_results(results),
                    latency_ms,
                )

        if self._on_poll is None:
            return

        event = PollEvent(
            timestamp=datetime.datetime.now(datetime.timezone.utc).isoformat(),
            device_id=self.device_id,
            device_name=self.device_name,
            operation=effective_op,  # type: ignore[arg-type]
            requested_oids=req_oids,
            results=results,
            latency_ms=latency_ms,
            source=source,
            version=version,
            security_name=security_name,
            security_level=security_level,
            status=status,  # type: ignore[arg-type]
            error=error_msg,
        )
        try:
            self._on_poll(event)
        except Exception:
            pass

    def read_variables(self, *varBinds, **context):
        start_ts = time.perf_counter()
        rsp = []
        req_oids: list[str] = []
        res_summary: list[dict[str, str]] = []
        ac_fun = context.get("acFun")

        for idx, (oid, val) in enumerate(varBinds):
            oid_tuple = parse_oid(oid)
            oid_str = format_oid(oid_tuple)
            req_oids.append(oid_str)

            # Enforce VACM readSubTree per RFC 3415/3416
            if ac_fun is not None and ac_fun("read", (oid, val), idx=idx, **context):
                raise smi_error.NoAccessError(idx=idx, name=oid)

            hit = self.store.get_pysnmp(oid_tuple)
            if hit is not None:
                hit_oid, pysnmp_val = hit
                rsp.append((v2c.ObjectIdentifier(hit_oid), pysnmp_val))
                res_summary.append(
                    {
                        "oid": format_oid(hit_oid),
                        "type": pysnmp_val.__class__.__name__,
                        "value": pysnmp_val.prettyPrint(),
                    }
                )
            else:
                # RFC 3416: distinguish noSuchInstance vs noSuchObject accurately
                if len(oid_tuple) > 1 and self.store.has_object_instance(oid_tuple[:-1]):
                    ex = exval.noSuchInstance
                else:
                    ex = exval.noSuchObject
                rsp.append((v2c.ObjectIdentifier(oid_tuple), ex))
                res_summary.append(
                    {"oid": oid_str, "type": ex.__class__.__name__, "value": ex.prettyPrint()}
                )

        self._emit_poll("GET", req_oids, res_summary, start_ts)
        return rsp

    def read_next_variables(self, *varBinds, **context):
        start_ts = time.perf_counter()
        rsp = []
        req_oids: list[str] = []
        res_summary: list[dict[str, str]] = []
        ac_fun = context.get("acFun")

        for idx, (oid, val) in enumerate(varBinds):
            oid_tuple = parse_oid(oid)
            oid_str = format_oid(oid_tuple)
            req_oids.append(oid_str)

            # In BulkCommandResponder loops, a previous iteration may have already hit endOfMibView
            if exval.endOfMibView.isSameTypeWith(val):
                rsp.append((v2c.ObjectIdentifier(oid_tuple), exval.endOfMibView))
                res_summary.append(
                    {"oid": oid_str, "type": "EndOfMibView", "value": "endOfMibView"}
                )
                continue

            cursor = oid_tuple
            found = False
            while True:
                hit = self.store.get_next_pysnmp(cursor)
                if hit is None:
                    break
                next_oid, pysnmp_val = hit
                next_oid_obj = v2c.ObjectIdentifier(next_oid)
                if ac_fun is not None and ac_fun("read", (next_oid_obj, pysnmp_val), idx=idx, **context):
                    cursor = next_oid
                    continue
                rsp.append((next_oid_obj, pysnmp_val))
                res_summary.append(
                    {
                        "oid": format_oid(next_oid),
                        "type": pysnmp_val.__class__.__name__,
                        "value": pysnmp_val.prettyPrint(),
                    }
                )
                found = True
                break

            if not found:
                rsp.append((v2c.ObjectIdentifier(oid_tuple), exval.endOfMibView))
                res_summary.append(
                    {"oid": oid_str, "type": "EndOfMibView", "value": "endOfMibView"}
                )

        self._emit_poll("GETNEXT", req_oids, res_summary, start_ts)
        return rsp

    def write_variables(self, *varBinds, **context):
        start_ts = time.perf_counter()
        rsp = []
        req_oids: list[str] = []
        res_summary: list[dict[str, str]] = []
        ac_fun = context.get("acFun")
        planned_writes: list[tuple[tuple[int, ...], str, Any, Any]] = []

        # Phase 1: Validate every varbind atomically before mutating OidStore (RFC 3416)
        for idx, (oid, val) in enumerate(varBinds):
            oid_tuple = parse_oid(oid)
            oid_str = format_oid(oid_tuple)
            req_oids.append(oid_str)

            # Enforce VACM writeSubTree (blocks SET on read-only community or non-writable v3 user)
            # PySNMP's verify_access returns True on notInView (denied) and None when allowed.
            if ac_fun is not None:
                if ac_fun("write", (oid, val), idx=idx, **context):
                    raise smi_error.NoAccessError(idx=idx, name=oid)

            entry = self.store.get_entry(oid_tuple)
            if entry is None:
                self._emit_poll(
                    "SET",
                    req_oids,
                    res_summary,
                    start_ts,
                    status="error",
                    error_msg=f"noSuchObject: OID .{oid_str} does not exist on {self.device_id}",
                )
                raise smi_error.NoSuchObjectError(idx=idx, name=oid)
            if not entry.writable:
                self._emit_poll(
                    "SET",
                    req_oids,
                    res_summary,
                    start_ts,
                    status="error",
                    error_msg=f"notWritable: OID .{oid_str} is read-only on {self.device_id}",
                )
                raise smi_error.NotWritableError(idx=idx, name=oid)

            _, py_val = from_pysnmp_value(val)
            try:
                coerced = to_pysnmp_value(entry.value_type, py_val)
            except Exception as exc:
                self._emit_poll(
                    "SET",
                    req_oids,
                    res_summary,
                    start_ts,
                    status="error",
                    error_msg=(
                        f"wrongValue: cannot coerce {py_val!r} to {entry.value_type} for .{oid_str}"
                    ),
                )
                raise smi_error.WrongValueError(idx=idx, name=oid) from exc

            planned_writes.append((oid_tuple, oid_str, py_val, coerced))

        # Phase 2: All varbinds validated — commit writes together
        for oid_tuple, oid_str, py_val, coerced in planned_writes:
            self.store.set_value(oid_tuple, py_val, pin=True)
            rsp.append((v2c.ObjectIdentifier(oid_tuple), coerced))
            res_summary.append(
                {
                    "oid": oid_str,
                    "type": coerced.__class__.__name__,
                    "value": coerced.prettyPrint(),
                }
            )

        self._emit_poll("SET", req_oids, res_summary, start_ts)
        return rsp
