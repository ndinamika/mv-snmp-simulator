"""OID utilities and ASN.1 / PySNMP type conversion helpers."""

from __future__ import annotations

import re
from typing import Any

from pysnmp.entity import config
from pysnmp.hlapi.v3arch.asyncio import (
    usmAesCfb128Protocol,
    usmAesCfb192Protocol,
    usmAesCfb256Protocol,
    usmDESPrivProtocol,
    usmHMAC128SHA224AuthProtocol,
    usmHMAC192SHA256AuthProtocol,
    usmHMAC256SHA384AuthProtocol,
    usmHMAC384SHA512AuthProtocol,
    usmHMACMD5AuthProtocol,
    usmHMACSHAAuthProtocol,
    usmNoAuthProtocol,
    usmNoPrivProtocol,
)
from pysnmp.proto.api import v2c

from backend.models.device import AuthProtocol, PrivProtocol, SnmpValueType

OidTuple = tuple[int, ...]

_HEX_OCTET_COMPACT_RE = re.compile(r"^0[xX]((?:[0-9a-fA-F]{2})+)$")
_HEX_OCTET_SPACED_RE = re.compile(r"^0[xX][0-9a-fA-F]{2}(?:\s+0[xX][0-9a-fA-F]{2})+$")

AUTH_PROTOCOL_MAP: dict[AuthProtocol, Any] = {
    "NONE": config.USM_AUTH_NONE,
    "MD5": config.USM_AUTH_HMAC96_MD5,
    "SHA": config.USM_AUTH_HMAC96_SHA,
    "SHA224": config.USM_AUTH_HMAC128_SHA224,
    "SHA256": config.USM_AUTH_HMAC192_SHA256,
    "SHA384": config.USM_AUTH_HMAC256_SHA384,
    "SHA512": config.USM_AUTH_HMAC384_SHA512,
}

PRIV_PROTOCOL_MAP: dict[PrivProtocol, Any] = {
    "NONE": config.USM_PRIV_NONE,
    "DES": config.USM_PRIV_CBC56_DES,
    "AES128": config.USM_PRIV_CFB128_AES,
    "AES192": config.USM_PRIV_CFB192_AES,
    "AES256": config.USM_PRIV_CFB256_AES,
}

HL_AUTH_PROTOCOL_MAP: dict[AuthProtocol, Any] = {
    "NONE": usmNoAuthProtocol,
    "MD5": usmHMACMD5AuthProtocol,
    "SHA": usmHMACSHAAuthProtocol,
    "SHA224": usmHMAC128SHA224AuthProtocol,
    "SHA256": usmHMAC192SHA256AuthProtocol,
    "SHA384": usmHMAC256SHA384AuthProtocol,
    "SHA512": usmHMAC384SHA512AuthProtocol,
}

HL_PRIV_PROTOCOL_MAP: dict[PrivProtocol, Any] = {
    "NONE": usmNoPrivProtocol,
    "DES": usmDESPrivProtocol,
    "AES128": usmAesCfb128Protocol,
    "AES192": usmAesCfb192Protocol,
    "AES256": usmAesCfb256Protocol,
}


def parse_oid(oid: str | OidTuple | v2c.ObjectIdentifier) -> OidTuple:
    """Convert a dotted OID string or tuple into a canonical integer tuple."""
    if isinstance(oid, tuple):
        return tuple(int(x) for x in oid)
    if isinstance(oid, v2c.ObjectIdentifier):
        return tuple(int(x) for x in oid)
    cleaned = str(oid).strip().lstrip(".")
    if not cleaned:
        raise ValueError("OID cannot be empty")
    return tuple(int(part) for part in cleaned.split("."))


def format_oid(oid: OidTuple | str) -> str:
    """Format an OID tuple as a canonical dotted string without leading dot."""
    if isinstance(oid, str):
        return oid.strip().lstrip(".")
    return ".".join(str(x) for x in oid)


def _to_exact_int(value: Any, value_type: str) -> int:
    """Parse an integer without losing precision on 64-bit values."""
    if isinstance(value, bool):
        raise ValueError(f"Invalid {value_type} value {value!r}: boolean not allowed")
    if isinstance(value, int):
        return value
    if isinstance(value, float):
        if value != value or value in (float("inf"), float("-inf")):
            raise ValueError(f"Invalid {value_type} value {value!r}")
        if not value.is_integer():
            raise ValueError(f"Invalid {value_type} value {value!r}: expected an integer")
        return int(value)
    if isinstance(value, str):
        s = value.strip()
        if not s:
            raise ValueError(f"Invalid {value_type} value: empty string")
        try:
            return int(s, 10)
        except ValueError:
            try:
                f = float(s)
            except ValueError as exc:
                raise ValueError(f"Invalid {value_type} value {value!r}: not an integer") from exc
            if f != f or f in (float("inf"), float("-inf")) or not f.is_integer():
                raise ValueError(f"Invalid {value_type} value {value!r}: expected an integer")
            return int(f)
    try:
        return int(value)
    except Exception as exc:
        raise ValueError(f"Invalid {value_type} value {value!r}: not an integer") from exc


def to_pysnmp_value(value_type: SnmpValueType, value: Any):
    """Convert a Python primitive into the corresponding PySNMP SMIv2 ASN.1 object."""
    if value_type == "Integer32":
        v = _to_exact_int(value, value_type)
        if v < -(2**31) or v > 2**31 - 1:
            raise ValueError(f"Integer32 value {v} out of range [-2147483648, 2147483647]")
        return v2c.Integer32(v)
    if value_type == "Gauge32":
        v = max(0, min(0xFFFFFFFF, _to_exact_int(value, value_type)))
        return v2c.Gauge32(v)
    if value_type == "Counter32":
        v = _to_exact_int(value, value_type) % (2**32)
        return v2c.Counter32(v)
    if value_type == "Counter64":
        v = _to_exact_int(value, value_type) % (2**64)
        return v2c.Counter64(v)
    if value_type == "TimeTicks":
        v = _to_exact_int(value, value_type) % (2**32)
        return v2c.TimeTicks(v)
    if value_type == "IpAddress":
        return v2c.IpAddress(str(value).strip())
    if value_type == "ObjectIdentifier":
        return v2c.ObjectIdentifier(parse_oid(str(value)))
    # Default: OctetString
    if isinstance(value, bytes):
        return v2c.OctetString(value)
    text = str(value)
    compact_match = _HEX_OCTET_COMPACT_RE.match(text)
    if compact_match:
        return v2c.OctetString(bytes.fromhex(compact_match.group(1)))
    if _HEX_OCTET_SPACED_RE.match(text):
        hex_bytes = "".join(part[2:] for part in text.split())
        return v2c.OctetString(bytes.fromhex(hex_bytes))
    return v2c.OctetString(text)


def from_pysnmp_value(val: Any) -> tuple[SnmpValueType, Any]:
    """Convert a PySNMP ASN.1 object back into (SnmpValueType, python_primitive)."""
    cls_name = val.__class__.__name__
    if cls_name in ("Integer", "Integer32"):
        return "Integer32", int(val)
    if cls_name == "Gauge32":
        return "Gauge32", int(val)
    if cls_name == "Counter32":
        return "Counter32", int(val)
    if cls_name == "Counter64":
        return "Counter64", int(val)
    if cls_name == "TimeTicks":
        return "TimeTicks", int(val)
    if cls_name == "IpAddress":
        return "IpAddress", val.prettyPrint()
    if cls_name == "ObjectIdentifier":
        return "ObjectIdentifier", format_oid(tuple(int(x) for x in val))
    return "OctetString", val.prettyPrint()


def make_engine_id_hex(device_id: str) -> str:
    """Derive a deterministic RFC 3411 compliant SNMPv3 engine ID hex string."""
    # Enterprise ID 0x4e20 (20000, private test enterprise) + format 04 (text) + device_id bytes
    encoded = device_id.encode("ascii", errors="ignore")[:16].hex()
    return f"80004e2004{encoded}"
