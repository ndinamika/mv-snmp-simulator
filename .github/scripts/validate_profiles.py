#!/usr/bin/env python3
"""Validate SNMP simulator YAML profiles and config files."""

from __future__ import annotations

import ipaddress
import re
import sys
from pathlib import Path
from typing import Any

import yaml

OID_RE = re.compile(r"^\d+(?:\.\d+)+$")
SUPPORTED_TYPES = {
    "OctetString",
    "Integer32",
    "Gauge32",
    "Counter32",
    "Counter64",
    "TimeTicks",
    "IpAddress",
    "ObjectIdentifier",
}
INT_TYPES = {"Integer32", "Gauge32", "Counter32", "Counter64", "TimeTicks"}
UNSIGNED_TYPES = {"Gauge32", "Counter32", "Counter64", "TimeTicks"}


def _is_valid_oid(value: Any) -> bool:
    return isinstance(value, str) and bool(OID_RE.match(value.strip().lstrip(".")))


def _norm_oid(value: str) -> str:
    return value.strip().lstrip(".")


def _check_value(label: str, value_type: Any, value: Any, errors: list[str]) -> None:
    if value_type not in SUPPORTED_TYPES:
        errors.append(f"{label}: unsupported SNMP type {value_type!r}")
        return
    if value is None:
        errors.append(f"{label}: value cannot be null for type {value_type}")
        return
    if value_type in INT_TYPES:
        if isinstance(value, bool) or not isinstance(value, int):
            errors.append(f"{label}: expected integer value for {value_type}, got {value!r}")
        elif value_type in UNSIGNED_TYPES and value < 0:
            errors.append(f"{label}: {value_type} must be non-negative, got {value!r}")
    elif value_type == "IpAddress":
        try:
            ipaddress.IPv4Address(str(value).strip())
        except ValueError:
            errors.append(f"{label}: invalid IPv4 address {value!r} for IpAddress")
    elif value_type == "ObjectIdentifier":
        if not _is_valid_oid(str(value)):
            errors.append(f"{label}: invalid OID value {value!r} for ObjectIdentifier")


def _load_yaml(path: Path, errors: list[str]) -> dict[str, Any] | None:
    try:
        data = yaml.safe_load(path.read_text(encoding="utf-8"))
    except yaml.YAMLError as exc:
        errors.append(f"{path.name}: invalid YAML ({exc})")
        return None
    if not isinstance(data, dict):
        errors.append(f"{path.name}: top-level YAML document must be a mapping")
        return None
    return data


def validate_profile_file(path: Path) -> tuple[str | None, list[str]]:
    errors: list[str] = []
    data = _load_yaml(path, errors)
    if data is None:
        return None, errors

    meta = data.get("metadata")
    if not isinstance(meta, dict) or not meta.get("profile"):
        errors.append(f"{path.name}: metadata.profile is required")
        profile_name = None
    else:
        profile_name = str(meta["profile"]).strip()

    oids = data.get("oids")
    seen_oids: set[str] = set()
    if not isinstance(oids, list) or not oids:
        errors.append(f"{path.name}: 'oids' must be a non-empty list")
    else:
        for idx, entry in enumerate(oids):
            ctx = f"{path.name} oids[{idx}]"
            if not isinstance(entry, dict):
                errors.append(f"{ctx}: must be a mapping")
                continue
            raw_oid = entry.get("oid")
            if not _is_valid_oid(raw_oid):
                errors.append(f"{ctx}: invalid dotted OID {raw_oid!r}")
                continue
            oid = _norm_oid(raw_oid)
            if oid in seen_oids:
                errors.append(f"{ctx}: duplicate OID {oid}")
            seen_oids.add(oid)
            _check_value(f"{ctx} ({oid})", entry.get("type"), entry.get("value"), errors)

    for idx, metric in enumerate(data.get("headline_metrics") or []):
        ctx = f"{path.name} headline_metrics[{idx}]"
        if not isinstance(metric, dict) or not _is_valid_oid(metric.get("oid")):
            errors.append(f"{ctx}: missing or invalid 'oid'")
            continue
        oid = _norm_oid(metric["oid"])
        if metric.get("aggregate"):
            prefix = f"{oid}."
            if not any(existing.startswith(prefix) for existing in seen_oids):
                errors.append(
                    f"{ctx}: aggregate OID prefix {oid} matches no OIDs in profile 'oids'"
                )
        elif oid not in seen_oids:
            errors.append(f"{ctx}: referenced OID {oid} not found in profile 'oids'")

    trap_ids: set[str] = set()
    for idx, trap in enumerate(data.get("traps") or []):
        ctx = f"{path.name} traps[{idx}]"
        if not isinstance(trap, dict):
            errors.append(f"{ctx}: must be a mapping")
            continue
        tid = trap.get("id")
        if not tid:
            errors.append(f"{ctx}: missing 'id'")
        elif tid in trap_ids:
            errors.append(f"{ctx}: duplicate trap id {tid!r}")
        else:
            trap_ids.add(str(tid))
        if not _is_valid_oid(trap.get("trap_oid")):
            errors.append(f"{ctx}: invalid trap_oid {trap.get('trap_oid')!r}")
        for vidx, vb in enumerate(trap.get("varbinds") or []):
            vctx = f"{ctx}.varbinds[{vidx}]"
            if not isinstance(vb, dict) or not _is_valid_oid(vb.get("oid")):
                errors.append(f"{vctx}: missing or invalid 'oid'")
                continue
            _check_value(vctx, vb.get("type"), vb.get("value"), errors)

    for idx, scenario in enumerate(data.get("scenarios") or []):
        ctx = f"{path.name} scenarios[{idx}]"
        if not isinstance(scenario, dict):
            errors.append(f"{ctx}: must be a mapping")
            continue
        for aidx, action in enumerate(scenario.get("actions") or []):
            actx = f"{ctx}.actions[{aidx}]"
            if not isinstance(action, dict) or not _is_valid_oid(action.get("oid")):
                errors.append(f"{actx}: missing or invalid 'oid'")
                continue
            oid = _norm_oid(action["oid"])
            if oid not in seen_oids:
                errors.append(f"{actx}: referenced OID {oid} not found in profile 'oids'")
        for key in ("trap_template_id", "recovery_trap_template_id"):
            ref = scenario.get(key)
            if ref and str(ref) not in trap_ids:
                errors.append(f"{ctx}: {key} {ref!r} not found in profile 'traps'")

    for idx, th in enumerate(data.get("thresholds") or []):
        ctx = f"{path.name} thresholds[{idx}]"
        if not isinstance(th, dict):
            errors.append(f"{ctx}: must be a mapping")
            continue
        if not _is_valid_oid(th.get("oid")):
            errors.append(f"{ctx}: missing or invalid 'oid'")
        elif _norm_oid(th["oid"]) not in seen_oids:
            errors.append(f"{ctx}: referenced OID {_norm_oid(th['oid'])} not found in profile 'oids'")
        tref = th.get("trap_template_id")
        if tref and str(tref) not in trap_ids:
            errors.append(f"{ctx}: trap_template_id {tref!r} not found in profile 'traps'")

    return profile_name, errors


def validate_devices_config(path: Path, known_profiles: set[str]) -> list[str]:
    errors: list[str] = []
    data = _load_yaml(path, errors)
    if data is None:
        return errors

    devices = data.get("devices")
    if not isinstance(devices, list):
        errors.append(f"{path.name}: 'devices' must be a list")
        return errors

    seen_ids: set[str] = set()
    auto_binds: dict[tuple[str, int], str] = {}
    for idx, dev in enumerate(devices):
        ctx = f"{path.name} devices[{idx}]"
        if not isinstance(dev, dict):
            errors.append(f"{ctx}: must be a mapping")
            continue
        dev_id = dev.get("id")
        if not dev_id:
            errors.append(f"{ctx}: missing 'id'")
        elif dev_id in seen_ids:
            errors.append(f"{ctx}: duplicate device id {dev_id!r}")
        else:
            seen_ids.add(str(dev_id))

        prof = dev.get("profile")
        if not prof or str(prof) not in known_profiles:
            errors.append(f"{ctx}: profile {prof!r} does not match any file in profiles/")

        port = dev.get("port")
        if isinstance(port, bool) or not isinstance(port, int) or not (1 <= port <= 65535):
            errors.append(f"{ctx}: invalid port {port!r}")
            continue

        if dev.get("auto_start", False):
            bind_ip = str(dev.get("bind_ip", "0.0.0.0")).strip()
            key = (bind_ip, port)
            if key in auto_binds:
                errors.append(
                    f"{ctx}: UDP port conflict on {bind_ip}:{port} with {auto_binds[key]}"
                )
            else:
                auto_binds[key] = str(dev_id)

    return errors


def validate_trap_destinations_config(path: Path) -> list[str]:
    errors: list[str] = []
    data = _load_yaml(path, errors)
    if data is None:
        return errors

    dests = data.get("destinations")
    if not isinstance(dests, list):
        errors.append(f"{path.name}: 'destinations' must be a list")
        return errors

    seen_ids: set[str] = set()
    for idx, dest in enumerate(dests):
        ctx = f"{path.name} destinations[{idx}]"
        if not isinstance(dest, dict):
            errors.append(f"{ctx}: must be a mapping")
            continue
        dest_id = dest.get("id")
        if not dest_id:
            errors.append(f"{ctx}: missing 'id'")
        elif dest_id in seen_ids:
            errors.append(f"{ctx}: duplicate destination id {dest_id!r}")
        else:
            seen_ids.add(str(dest_id))

        if not str(dest.get("host") or "").strip():
            errors.append(f"{ctx}: missing 'host'")
        port = dest.get("port")
        if isinstance(port, bool) or not isinstance(port, int) or not (1 <= port <= 65535):
            errors.append(f"{ctx}: invalid port {port!r}")
        if dest.get("version") not in {"v2c", "v3"}:
            errors.append(f"{ctx}: invalid SNMP version {dest.get('version')!r}")

    return errors


def validate_repo(root: Path) -> list[str]:
    errors: list[str] = []
    profiles_dir = root / "profiles"
    config_dir = root / "config"

    known_profiles: set[str] = set()
    profile_files = sorted(profiles_dir.glob("*.yaml")) + sorted(profiles_dir.glob("*.yml"))
    if not profile_files:
        errors.append("profiles/: no YAML profile files found")
    for pfile in profile_files:
        pname, perrs = validate_profile_file(pfile)
        if pname:
            if pname in known_profiles:
                errors.append(f"{pfile.name}: duplicate metadata.profile {pname!r}")
            known_profiles.add(pname)
        errors.extend(perrs)

    devices_file = config_dir / "devices.yaml"
    if devices_file.exists():
        errors.extend(validate_devices_config(devices_file, known_profiles))
    else:
        errors.append("config/devices.yaml: file not found")

    traps_file = config_dir / "trap_destinations.yaml"
    if traps_file.exists():
        errors.extend(validate_trap_destinations_config(traps_file))

    return errors


def main() -> int:
    root = Path(sys.argv[1]) if len(sys.argv) > 1 else Path(__file__).resolve().parents[2]
    errors = validate_repo(root)
    if errors:
        print(f"Validation failed with {len(errors)} error(s):")
        for err in errors:
            print(f"  - {err}")
        return 1
    print("All YAML profiles and config files are valid.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
