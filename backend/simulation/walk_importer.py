"""Convert Net-SNMP `snmpwalk -On` output or snmpsim `.snmprec` files into MV SNMP Simulator YAML profiles."""

from __future__ import annotations

import ipaddress
import re
from dataclasses import dataclass, field
from typing import Any, Literal, Optional

import yaml

from backend.models.device import SnmpValueType
from backend.simulation.profile_loader import LoadedProfile, parse_profile_yaml, sanitize_profile_id
from backend.snmp.types import format_oid, parse_oid

MAX_IMPORT_BYTES = 2 * 1024 * 1024  # 2 MiB
MAX_IMPORT_OIDS = 2000

ImportFormat = Literal["auto", "snmpwalk", "snmprec"]

_VENDOR_PREFIXES: list[tuple[str, str]] = [
    ("1.3.6.1.4.1.9.", "Cisco"),
    ("1.3.6.1.4.1.3375.", "F5"),
    ("1.3.6.1.4.1.2620.", "Check Point"),
    ("1.3.6.1.4.1.2636.", "Juniper"),
    ("1.3.6.1.4.1.25461.", "Palo Alto"),
    ("1.3.6.1.4.1.12356.", "Fortinet"),
    ("1.3.6.1.4.1.30065.", "Arista"),
    ("1.3.6.1.4.1.11.", "HPE"),
    ("1.3.6.1.4.1.14823.", "Aruba"),
    ("1.3.6.1.4.1.47196.", "Aruba"),
    ("1.3.6.1.4.1.8072.", "Linux / Net-SNMP"),
    ("1.3.6.1.4.1.311.", "Microsoft"),
    ("1.3.6.1.4.1.318.", "APC"),
    ("1.3.6.1.4.1.6876.", "VMware"),
]

_KNOWN_SCALARS: dict[str, tuple[str, str, bool]] = {
    "1.3.6.1.2.1.1.1.0": ("sysDescr.0", "SNMPv2-MIB", False),
    "1.3.6.1.2.1.1.2.0": ("sysObjectID.0", "SNMPv2-MIB", False),
    "1.3.6.1.2.1.1.3.0": ("sysUpTime.0", "SNMPv2-MIB", False),
    "1.3.6.1.2.1.1.4.0": ("sysContact.0", "SNMPv2-MIB", True),
    "1.3.6.1.2.1.1.5.0": ("sysName.0", "SNMPv2-MIB", True),
    "1.3.6.1.2.1.1.6.0": ("sysLocation.0", "SNMPv2-MIB", True),
    "1.3.6.1.2.1.1.7.0": ("sysServices.0", "SNMPv2-MIB", False),
    "1.3.6.1.2.1.2.1.0": ("ifNumber.0", "IF-MIB", False),
}

_KNOWN_TABLE_PREFIXES: list[tuple[str, str, str, bool]] = [
    ("1.3.6.1.2.1.2.2.1.1.", "ifIndex", "IF-MIB", False),
    ("1.3.6.1.2.1.2.2.1.2.", "ifDescr", "IF-MIB", False),
    ("1.3.6.1.2.1.2.2.1.3.", "ifType", "IF-MIB", False),
    ("1.3.6.1.2.1.2.2.1.5.", "ifSpeed", "IF-MIB", False),
    ("1.3.6.1.2.1.2.2.1.7.", "ifAdminStatus", "IF-MIB", True),
    ("1.3.6.1.2.1.2.2.1.8.", "ifOperStatus", "IF-MIB", False),
    ("1.3.6.1.2.1.2.2.1.10.", "ifInOctets", "IF-MIB", False),
    ("1.3.6.1.2.1.2.2.1.14.", "ifInErrors", "IF-MIB", False),
    ("1.3.6.1.2.1.2.2.1.16.", "ifOutOctets", "IF-MIB", False),
    ("1.3.6.1.2.1.2.2.1.20.", "ifOutErrors", "IF-MIB", False),
    ("1.3.6.1.2.1.31.1.1.1.1.", "ifName", "IF-MIB", False),
    ("1.3.6.1.2.1.31.1.1.1.6.", "ifHCInOctets", "IF-MIB", False),
    ("1.3.6.1.2.1.31.1.1.1.10.", "ifHCOutOctets", "IF-MIB", False),
    ("1.3.6.1.2.1.31.1.1.1.15.", "ifHighSpeed", "IF-MIB", False),
    ("1.3.6.1.2.1.31.1.1.1.18.", "ifAlias", "IF-MIB", True),
]

_WALK_LINE_RE = re.compile(r"^\s*\.?(\d+(?:\.\d+)+)\s*=\s*(.*)$")
_SNMPREC_LINE_RE = re.compile(r"^\s*\.?(\d+(?:\.\d+)+)\|([0-9a-zA-Z]+)\|(.*)$")
_TYPED_VAL_RE = re.compile(r"^([A-Za-z][A-Za-z0-9\- ]*?):\s*(.*)$")
_TIMETICKS_RE = re.compile(r"^\((\d+)\)")
_INT_ENUM_RE = re.compile(r"(-?\d+)\)?\s*$")
_INT_PLAIN_RE = re.compile(r"^-?\d+")

_SENTINEL_PREFIXES = (
    "no such object",
    "no such instance",
    "no more variables",
    "end of mib",
)


@dataclass
class WalkImportResult:
    profile: LoadedProfile
    yaml_content: str
    detected_format: Literal["snmpwalk", "snmprec"]
    oid_count: int
    skipped_lines: int
    warnings: list[str] = field(default_factory=list)


def _detect_vendor(sys_object_id: str, sys_descr: str) -> str:
    clean_oid = sys_object_id.lstrip(".")
    for prefix, vendor in _VENDOR_PREFIXES:
        if clean_oid.startswith(prefix):
            return vendor
    descr_lower = sys_descr.lower()
    for needle, vendor in (
        ("cisco", "Cisco"),
        ("big-ip", "F5"),
        ("check point", "Check Point"),
        ("juniper", "Juniper"),
        ("junos", "Juniper"),
        ("palo alto", "Palo Alto"),
        ("pan-os", "Palo Alto"),
        ("fortigate", "Fortinet"),
        ("fortinet", "Fortinet"),
        ("arista", "Arista"),
        ("linux", "Linux / Net-SNMP"),
    ):
        if needle in descr_lower:
            return vendor
    return "Custom"


def _infer_symbol(oid_str: str) -> tuple[str, str, bool]:
    if oid_str in _KNOWN_SCALARS:
        return _KNOWN_SCALARS[oid_str]
    for prefix, col_name, mib, writable in _KNOWN_TABLE_PREFIXES:
        if oid_str.startswith(prefix):
            suffix = oid_str[len(prefix):]
            return f"{col_name}.{suffix}", mib, writable
    if oid_str.startswith("1.3.6.1.2.1.1."):
        return oid_str, "SNMPv2-MIB", False
    if oid_str.startswith("1.3.6.1.2.1.2.") or oid_str.startswith("1.3.6.1.2.1.31."):
        return oid_str, "IF-MIB", False
    if oid_str.startswith("1.3.6.1.4.1."):
        return oid_str, "ENTERPRISE-MIB", False
    return oid_str, "IMPORTED-MIB", False


def _unquote(raw: str) -> str:
    text = raw.strip()
    if len(text) >= 2 and text[0] == '"' and text[-1] == '"':
        inner = text[1:-1]
        return inner.replace('\\"', '"').replace("\\\\", "\\")
    return text


def _parse_int(raw: str) -> Optional[int]:
    s = raw.strip()
    m = _INT_PLAIN_RE.match(s)
    if m:
        return int(m.group(0))
    m_enum = _INT_ENUM_RE.search(s)
    if m_enum:
        return int(m_enum.group(1))
    return None


def _is_valid_ipv4(raw: str) -> bool:
    try:
        ipaddress.IPv4Address(raw.strip())
        return True
    except ValueError:
        return False


def _parse_walk_value(rhs: str) -> Optional[tuple[SnmpValueType, Any]]:
    stripped = rhs.strip()
    if not stripped:
        return "OctetString", ""
    low = stripped.lower()
    if any(low.startswith(prefix) for prefix in _SENTINEL_PREFIXES):
        return None
    if stripped == '""':
        return "OctetString", ""
    if stripped.startswith('"') and stripped.endswith('"'):
        return "OctetString", _unquote(stripped)

    m = _TYPED_VAL_RE.match(stripped)
    if not m:
        # Unrecognized untyped value -> treat as OctetString
        return "OctetString", stripped

    type_label = m.group(1).strip().lower()
    val_raw = m.group(2).strip()

    if type_label in ("string", "octets", "octetstring"):
        return "OctetString", _unquote(val_raw)
    if type_label == "hex-string":
        cleaned = " ".join(val_raw.split())
        return "OctetString", cleaned
    if type_label in ("integer", "integer32"):
        parsed = _parse_int(val_raw)
        if parsed is None:
            return None
        return "Integer32", parsed
    if type_label in ("gauge", "gauge32", "unsigned32"):
        parsed = _parse_int(val_raw)
        if parsed is None or parsed < 0:
            return None
        return "Gauge32", min(parsed, 2**32 - 1)
    if type_label in ("counter", "counter32"):
        parsed = _parse_int(val_raw)
        if parsed is None or parsed < 0:
            return None
        return "Counter32", parsed % (2**32)
    if type_label == "counter64":
        parsed = _parse_int(val_raw)
        if parsed is None or parsed < 0:
            return None
        return "Counter64", parsed % (2**64)
    if type_label == "timeticks":
        tm = _TIMETICKS_RE.match(val_raw)
        ticks = int(tm.group(1)) if tm else _parse_int(val_raw)
        if ticks is None or ticks < 0:
            return None
        return "TimeTicks", ticks % (2**32)
    if type_label == "ipaddress":
        candidate = val_raw.strip()
        if not _is_valid_ipv4(candidate):
            return None
        return "IpAddress", candidate
    if type_label == "oid":
        candidate = val_raw.strip().lstrip(".")
        if candidate.lower().startswith("iso."):
            candidate = "1." + candidate[4:]
        try:
            return "ObjectIdentifier", format_oid(parse_oid(candidate))
        except Exception:
            return None
    if type_label == "opaque":
        return "OctetString", val_raw
    if type_label == "null":
        return None
    return "OctetString", _unquote(val_raw)


def _decode_hex_octets(hex_str: str) -> str:
    raw_hex = "".join(hex_str.strip().split())
    try:
        raw_bytes = bytes.fromhex(raw_hex)
        decoded = raw_bytes.decode("utf-8")
        if all(c.isprintable() or c in "\r\n\t" for c in decoded):
            return decoded
    except Exception:
        pass
    return hex_str.strip()


def _parse_snmprec_value(tag: str, val_raw: str) -> Optional[tuple[SnmpValueType, Any]]:
    t = tag.strip().lower()
    if t == "2":
        parsed = _parse_int(val_raw)
        return ("Integer32", parsed) if parsed is not None else None
    if t == "4":
        return "OctetString", val_raw
    if t == "4x":
        return "OctetString", _decode_hex_octets(val_raw)
    if t == "5":
        return None
    if t == "6":
        candidate = val_raw.strip().lstrip(".")
        try:
            return "ObjectIdentifier", format_oid(parse_oid(candidate))
        except Exception:
            return None
    if t == "64":
        return ("IpAddress", val_raw.strip()) if _is_valid_ipv4(val_raw) else None
    if t == "65":
        parsed = _parse_int(val_raw)
        return ("Counter32", parsed % (2**32)) if parsed is not None and parsed >= 0 else None
    if t == "66":
        parsed = _parse_int(val_raw)
        return ("Gauge32", min(parsed, 2**32 - 1)) if parsed is not None and parsed >= 0 else None
    if t == "67":
        parsed = _parse_int(val_raw)
        return ("TimeTicks", parsed % (2**32)) if parsed is not None and parsed >= 0 else None
    if t == "70":
        parsed = _parse_int(val_raw)
        return ("Counter64", parsed % (2**64)) if parsed is not None and parsed >= 0 else None
    if t == "68x":
        return "OctetString", val_raw.strip()
    return None


def _detect_format(content: str, requested: ImportFormat) -> Literal["snmpwalk", "snmprec"]:
    if requested == "snmpwalk":
        return "snmpwalk"
    if requested == "snmprec":
        return "snmprec"
    sample = [ln for ln in content.splitlines()[:50] if ln.strip() and not ln.lstrip().startswith("#")]
    snmprec_hits = sum(1 for ln in sample if _SNMPREC_LINE_RE.match(ln))
    walk_hits = sum(1 for ln in sample if _WALK_LINE_RE.match(ln))
    return "snmprec" if snmprec_hits > walk_hits else "snmpwalk"


def convert_walk_to_profile(
    profile_id: str,
    content: str,
    fmt: ImportFormat = "auto",
    vendor: Optional[str] = None,
    device_type: Optional[str] = None,
    platform: Optional[str] = None,
    default_port: int = 161,
) -> WalkImportResult:
    """Parse snmpwalk/snmprec text and generate a validated MV SNMP Simulator YAML profile."""
    safe_id = sanitize_profile_id(profile_id)
    if not content or not content.strip():
        raise ValueError("Import content is empty")
    if len(content.encode("utf-8")) > MAX_IMPORT_BYTES:
        raise ValueError(f"Import file exceeds {MAX_IMPORT_BYTES // (1024 * 1024)} MB limit")

    detected_format = _detect_format(content, fmt)
    lines = content.splitlines()
    entries_by_oid: dict[str, dict[str, Any]] = {}
    warnings: list[str] = []
    skipped = 0
    truncated = False
    duplicate_count = 0

    last_string_oid: Optional[str] = None
    in_multiline_quote = False

    for raw_line in lines:
        if detected_format == "snmpwalk" and in_multiline_quote and last_string_oid:
            entry = entries_by_oid[last_string_oid]
            cont = raw_line.rstrip()
            if cont.endswith('"'):
                entry["value"] = f"{entry['value']}\n{cont[:-1]}"
                in_multiline_quote = False
            else:
                entry["value"] = f"{entry['value']}\n{cont}"
            continue

        stripped = raw_line.strip()
        if not stripped or stripped.startswith("#"):
            continue

        if detected_format == "snmprec":
            m = _SNMPREC_LINE_RE.match(raw_line)
            if not m:
                skipped += 1
                continue
            oid_raw, tag, val_raw = m.group(1), m.group(2), m.group(3)
            parsed = _parse_snmprec_value(tag, val_raw)
        else:
            m = _WALK_LINE_RE.match(raw_line)
            if not m:
                skipped += 1
                continue
            oid_raw, rhs = m.group(1), m.group(2)
            parsed = _parse_walk_value(rhs)
            # Detect start of multiline quoted STRING:
            if parsed and parsed[0] == "OctetString":
                rhs_trim = rhs.strip()
                if ': "' in rhs_trim and not rhs_trim.endswith('"'):
                    in_multiline_quote = True
                    # Strip leading quote from value
                    after_colon = rhs_trim.split(': "', 1)[1]
                    parsed = ("OctetString", after_colon)
                elif rhs_trim.startswith('"') and not rhs_trim.endswith('"'):
                    in_multiline_quote = True
                    parsed = ("OctetString", rhs_trim[1:])

        if parsed is None:
            skipped += 1
            continue

        try:
            oid_str = format_oid(parse_oid(oid_raw))
        except Exception:
            skipped += 1
            continue

        if oid_str in entries_by_oid:
            duplicate_count += 1
            continue

        if len(entries_by_oid) >= MAX_IMPORT_OIDS:
            truncated = True
            break

        val_type, val = parsed
        name, mib, writable = _infer_symbol(oid_str)
        oid_entry: dict[str, Any] = {
            "oid": oid_str,
            "name": name,
            "mib": mib,
            "type": val_type,
            "value": val,
        }
        if writable:
            oid_entry["writable"] = True
        if oid_str == "1.3.6.1.2.1.1.3.0" and val_type == "TimeTicks":
            oid_entry["generator"] = {"kind": "uptime"}

        entries_by_oid[oid_str] = oid_entry
        if detected_format == "snmpwalk" and val_type == "OctetString":
            last_string_oid = oid_str

    if not entries_by_oid:
        raise ValueError(
            "No valid SNMP OID entries found. Provide `snmpwalk -On` output "
            "or pipe-delimited `.snmprec` lines."
        )

    if duplicate_count:
        warnings.append(f"Skipped {duplicate_count} duplicate OID line(s).")
    if truncated:
        warnings.append(f"Truncated import at {MAX_IMPORT_OIDS} OIDs.")

    # Ensure sysUpTime.0 / sysObjectID.0 / sysDescr.0 metadata is clean
    sys_object_id = str(
        entries_by_oid.get("1.3.6.1.2.1.1.2.0", {}).get("value") or "1.3.6.1.4.1.99999.1.1"
    ).lstrip(".")
    sys_descr = str(entries_by_oid.get("1.3.6.1.2.1.1.1.0", {}).get("value") or "")
    resolved_vendor = (vendor or "").strip() or _detect_vendor(sys_object_id, sys_descr)
    resolved_type = (device_type or "").strip() or "Imported Device"
    resolved_platform = (platform or "").strip() or (
        sys_descr.splitlines()[0][:80].strip() if sys_descr else safe_id
    )

    # Sort OIDs numerically so profile YAML is easy to read
    ordered_oids = [entries_by_oid[k] for k in sorted(entries_by_oid.keys(), key=parse_oid)]

    # Build lightweight headline metrics when standard OIDs exist
    headline_metrics: list[dict[str, Any]] = []
    if any(k.startswith("1.3.6.1.2.1.2.2.1.8.") for k in entries_by_oid):
        headline_metrics.append(
            {
                "key": "if_health",
                "label": "Interfaces",
                "oid": "1.3.6.1.2.1.2.2.1.8",
                "aggregate": "count_match",
                "match_value": "1",
                "unit": "UP",
            }
        )
    if "1.3.6.1.2.1.2.1.0" in entries_by_oid:
        headline_metrics.append(
            {"key": "if_count", "label": "ifNumber", "oid": "1.3.6.1.2.1.2.1.0"}
        )
    if "1.3.6.1.2.1.1.5.0" in entries_by_oid:
        headline_metrics.append(
            {"key": "sys_name", "label": "sysName", "oid": "1.3.6.1.2.1.1.5.0"}
        )

    doc: dict[str, Any] = {
        "metadata": {
            "profile": safe_id,
            "vendor": resolved_vendor,
            "device_type": resolved_type,
            "platform": resolved_platform,
            "default_port": int(default_port),
            "sys_object_id": sys_object_id,
            "description": f"Imported from {detected_format} capture ({len(ordered_oids)} OIDs).",
        },
    }
    if headline_metrics:
        doc["headline_metrics"] = headline_metrics
    doc["oids"] = ordered_oids

    yaml_text = yaml.safe_dump(doc, sort_keys=False, allow_unicode=True)
    loaded = parse_profile_yaml(yaml_text, default_profile_id=safe_id)

    return WalkImportResult(
        profile=loaded,
        yaml_content=yaml_text,
        detected_format=detected_format,
        oid_count=len(ordered_oids),
        skipped_lines=skipped,
        warnings=warnings,
    )
