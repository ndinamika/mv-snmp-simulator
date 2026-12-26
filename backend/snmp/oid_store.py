"""Sorted in-memory OID store supporting RFC 3416 GET/GETNEXT/GETBULK/SET and live manipulation."""

from __future__ import annotations

import bisect
import copy
import time
from dataclasses import dataclass
from typing import Any, Optional

from backend.models.device import OidEntryModel, OidGeneratorConfig, SnmpValueType
from backend.snmp.types import OidTuple, format_oid, parse_oid, to_pysnmp_value


@dataclass
class StoredOid:
    oid_tuple: OidTuple
    oid_str: str
    name: str
    mib: str
    value_type: SnmpValueType
    value: Any
    baseline_value: Any
    writable: bool = False
    pinned: bool = False
    description: str = ""
    generator: Optional[OidGeneratorConfig] = None
    baseline_rate_per_sec: Optional[float] = None


class OidStore:
    """Thread-safe / asyncio-safe sorted OID store for a single simulated SNMP device."""

    def __init__(self) -> None:
        self._keys: list[OidTuple] = []
        self._entries: dict[OidTuple, StoredOid] = {}
        self._started_at: float = time.monotonic()

    @property
    def uptime_ticks(self) -> int:
        """SysUpTime in hundredths of a second (TimeTicks, wraps at 2^32)."""
        return int((time.monotonic() - self._started_at) * 100) % (2**32)

    def reset_uptime(self) -> None:
        self._started_at = time.monotonic()

    def __len__(self) -> int:
        return len(self._keys)

    def upsert(
        self,
        oid: str | OidTuple,
        value: Any,
        value_type: SnmpValueType = "OctetString",
        name: str = "",
        mib: str = "",
        writable: bool = False,
        pinned: bool = False,
        description: str = "",
        generator: Optional[OidGeneratorConfig] = None,
        is_baseline: bool = False,
    ) -> StoredOid:
        oid_tuple = parse_oid(oid)
        oid_str = format_oid(oid_tuple)
        # Validate that the value can be encoded as the declared SMIv2 type before mutating store
        coerced_asn = to_pysnmp_value(value_type, value)
        normalized_value = int(coerced_asn) if value_type in (
            "Integer32",
            "Gauge32",
            "Counter32",
            "Counter64",
            "TimeTicks",
        ) else value

        existing = self._entries.get(oid_tuple)
        if existing is not None:
            existing.value = normalized_value
            existing.value_type = value_type
            if name:
                existing.name = name
            if mib:
                existing.mib = mib
            existing.writable = writable
            existing.pinned = pinned
            if description:
                existing.description = description
            if generator is not None:
                existing.generator = generator
                if is_baseline:
                    existing.baseline_rate_per_sec = generator.rate_per_sec
            if is_baseline:
                existing.baseline_value = copy.deepcopy(normalized_value)
            return existing

        entry = StoredOid(
            oid_tuple=oid_tuple,
            oid_str=oid_str,
            name=name or oid_str,
            mib=mib,
            value_type=value_type,
            value=normalized_value,
            baseline_value=copy.deepcopy(normalized_value),
            writable=writable,
            pinned=pinned,
            description=description,
            generator=generator,
            baseline_rate_per_sec=generator.rate_per_sec if generator else None,
        )
        bisect.insort(self._keys, oid_tuple)
        self._entries[oid_tuple] = entry
        return entry

    def delete(self, oid: str | OidTuple) -> bool:
        oid_tuple = parse_oid(oid)
        if oid_tuple not in self._entries:
            return False
        idx = bisect.bisect_left(self._keys, oid_tuple)
        if idx < len(self._keys) and self._keys[idx] == oid_tuple:
            self._keys.pop(idx)
        del self._entries[oid_tuple]
        return True

    def get_entry(self, oid: str | OidTuple) -> Optional[StoredOid]:
        return self._entries.get(parse_oid(oid))

    def get_live_value(self, entry: StoredOid) -> Any:
        if entry.generator and entry.generator.kind == "uptime" and not entry.pinned:
            return self.uptime_ticks
        return entry.value

    def get_pysnmp(self, oid: str | OidTuple):
        """Return (oid_tuple, pysnmp_val) or None if not found."""
        oid_tuple = parse_oid(oid)
        entry = self._entries.get(oid_tuple)
        if entry is None:
            return None
        val = self.get_live_value(entry)
        return oid_tuple, to_pysnmp_value(entry.value_type, val)

    def has_prefix(self, oid: str | OidTuple) -> bool:
        """True if any stored OID starts with the given OID prefix."""
        oid_tuple = parse_oid(oid)
        idx = bisect.bisect_left(self._keys, oid_tuple)
        if idx >= len(self._keys):
            return False
        candidate = self._keys[idx]
        return candidate[: len(oid_tuple)] == oid_tuple

    def has_object_instance(self, oid: str | OidTuple) -> bool:
        """True if any stored OID is a direct scalar/column instance under ``oid``."""
        parent = parse_oid(oid)
        parent_len = len(parent)
        idx = bisect.bisect_left(self._keys, parent)
        while idx < len(self._keys):
            candidate = self._keys[idx]
            if candidate[:parent_len] != parent:
                return False
            if len(candidate) == parent_len + 1:
                return True
            idx += 1
        return False

    def get_next_pysnmp(self, oid: str | OidTuple):
        """Return lexicographic strictly greater (next_oid_tuple, pysnmp_val) or None."""
        oid_tuple = parse_oid(oid)
        idx = bisect.bisect_right(self._keys, oid_tuple)
        if idx >= len(self._keys):
            return None
        next_key = self._keys[idx]
        entry = self._entries[next_key]
        val = self.get_live_value(entry)
        return next_key, to_pysnmp_value(entry.value_type, val)

    def set_value(
        self,
        oid: str | OidTuple,
        value: Any,
        pin: Optional[bool] = None,
        rate_per_sec: Optional[float] = None,
    ) -> StoredOid:
        oid_tuple = parse_oid(oid)
        entry = self._entries.get(oid_tuple)
        if entry is None:
            raise KeyError(f"OID {format_oid(oid_tuple)} not found")
        coerced_asn = to_pysnmp_value(entry.value_type, value)
        entry.value = int(coerced_asn) if entry.value_type in (
            "Integer32",
            "Gauge32",
            "Counter32",
            "Counter64",
            "TimeTicks",
        ) else value
        if pin is not None:
            entry.pinned = pin
        if rate_per_sec is not None and entry.generator is not None:
            entry.generator.rate_per_sec = float(rate_per_sec)
        return entry

    def unpin(self, oid: str | OidTuple) -> StoredOid:
        oid_tuple = parse_oid(oid)
        entry = self._entries.get(oid_tuple)
        if entry is None:
            raise KeyError(f"OID {format_oid(oid_tuple)} not found")
        entry.pinned = False
        return entry

    def restore_oid_baseline(self, oid: str | OidTuple) -> Optional[StoredOid]:
        oid_tuple = parse_oid(oid)
        entry = self._entries.get(oid_tuple)
        if entry is None:
            return None
        entry.value = copy.deepcopy(entry.baseline_value)
        entry.pinned = False
        if entry.generator is not None and entry.baseline_rate_per_sec is not None:
            entry.generator.rate_per_sec = entry.baseline_rate_per_sec
        return entry

    def restore_all_baselines(self) -> None:
        for entry in self._entries.values():
            entry.value = copy.deepcopy(entry.baseline_value)
            entry.pinned = False
            if entry.generator is not None and entry.baseline_rate_per_sec is not None:
                entry.generator.rate_per_sec = entry.baseline_rate_per_sec

    def iter_entries(self) -> list[StoredOid]:
        return [self._entries[k] for k in self._keys]

    def export_models(self, search: str = "", prefix: str = "") -> list[OidEntryModel]:
        q = search.strip().lower()
        p = prefix.strip().lstrip(".")
        out: list[OidEntryModel] = []
        for k in self._keys:
            e = self._entries[k]
            if p and not (e.oid_str == p or e.oid_str.startswith(p + ".")):
                continue
            if q and not (
                q in e.oid_str.lower()
                or q in e.name.lower()
                or q in e.mib.lower()
                or q in str(e.value).lower()
                or q in e.description.lower()
            ):
                continue
            out.append(
                OidEntryModel(
                    oid=e.oid_str,
                    name=e.name,
                    mib=e.mib,
                    type=e.value_type,
                    value=self.get_live_value(e),
                    baseline_value=e.baseline_value,
                    writable=e.writable,
                    pinned=e.pinned,
                    description=e.description,
                    generator=e.generator,
                )
            )
        return out
