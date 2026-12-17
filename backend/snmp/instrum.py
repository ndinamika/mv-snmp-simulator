"""Custom PySNMP 7 AbstractMibInstrumController backed by OidStore."""

from __future__ import annotations

import datetime
import time
from typing import Callable, Optional

from pysnmp.proto.api import v2c
from pysnmp.smi import error as smi_error
from pysnmp.smi import exval, instrum

from backend.models.device import PollEvent
from backend.snmp.oid_store import OidStore
from backend.snmp.types import format_oid, from_pysnmp_value, parse_oid, to_pysnmp_value


class DynamicMibInstrumController(instrum.AbstractMibInstrumController):
    """Routes incoming SNMP GET / GETNEXT / GETBULK / SET directly to a device's OidStore."""

    def __init__(
        self,
        device_id: str,
        device_name: str,
        store: OidStore,
        on_poll: Optional[Callable[[PollEvent], None]] = None,
    ) -> None:
        self.device_id = device_id
        self.device_name = device_name
        self.store = store
        self._on_poll = on_poll

    def _emit_poll(
        self,
        operation: str,
        req_oids: list[str],
        results: list[dict[str, str]],
        start_ts: float,
    ) -> None:
        if self._on_poll is None:
            return
        latency_ms = round((time.perf_counter() - start_ts) * 1000.0, 2)
        event = PollEvent(
            timestamp=datetime.datetime.now(datetime.timezone.utc).isoformat(),
            device_id=self.device_id,
            device_name=self.device_name,
            operation=operation,  # type: ignore[arg-type]
            requested_oids=req_oids,
            results=results,
            latency_ms=latency_ms,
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

        for oid, _val in varBinds:
            oid_tuple = parse_oid(oid)
            oid_str = format_oid(oid_tuple)
            req_oids.append(oid_str)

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
                # RFC 3416: distinguish noSuchInstance vs noSuchObject
                if self.store.has_prefix(oid_tuple[:-1]) if len(oid_tuple) > 1 else False:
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

        for oid, val in varBinds:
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

            hit = self.store.get_next_pysnmp(oid_tuple)
            if hit is not None:
                next_oid, pysnmp_val = hit
                rsp.append((v2c.ObjectIdentifier(next_oid), pysnmp_val))
                res_summary.append(
                    {
                        "oid": format_oid(next_oid),
                        "type": pysnmp_val.__class__.__name__,
                        "value": pysnmp_val.prettyPrint(),
                    }
                )
            else:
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

        for idx, (oid, val) in enumerate(varBinds):
            oid_tuple = parse_oid(oid)
            oid_str = format_oid(oid_tuple)
            req_oids.append(oid_str)

            entry = self.store.get_entry(oid_tuple)
            if entry is None:
                raise smi_error.NoSuchObjectError(idx=idx, name=oid)
            if not entry.writable:
                raise smi_error.NotWritableError(idx=idx, name=oid)

            _, py_val = from_pysnmp_value(val)
            try:
                coerced = to_pysnmp_value(entry.value_type, py_val)
            except Exception as exc:
                raise smi_error.WrongValueError(idx=idx, name=oid) from exc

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
