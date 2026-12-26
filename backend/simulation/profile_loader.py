"""YAML profile loader and serializer for vendor device definitions."""

from __future__ import annotations

import contextlib
import os
import tempfile
import threading
import time
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Iterator

import yaml

from backend.models.device import ControlDefinition, OidGeneratorConfig
from backend.models.scenario import ScenarioDefinition, ThresholdRule
from backend.models.trap import TrapTemplate
from backend.snmp.oid_store import OidStore
from backend.snmp.types import parse_oid

fcntl: Any
try:
    import fcntl as _fcntl

    fcntl = _fcntl
except ImportError:  # Windows
    fcntl = None

msvcrt: Any
try:
    import msvcrt as _msvcrt

    msvcrt = _msvcrt
except ImportError:  # POSIX
    msvcrt = None

_LOCK_REGISTRY_GUARD = threading.Lock()
_PROCESS_LOCKS: dict[str, threading.RLock] = {}


@contextlib.contextmanager
def file_lock(lock_path: Path) -> Iterator[None]:
    """Acquire an intra-process and cross-process exclusive advisory file lock.

    Uses a persistent sidecar lock file so locks remain valid across atomic
    ``os.replace()`` swaps of the target YAML file and serialize concurrent
    Docker agent containers sharing a bind-mounted config volume.
    """
    lock_path.parent.mkdir(parents=True, exist_ok=True)
    key = str(lock_path.resolve())
    with _LOCK_REGISTRY_GUARD:
        tlock = _PROCESS_LOCKS.setdefault(key, threading.RLock())

    with tlock:
        fh = lock_path.open("a+b")
        locked = False
        try:
            if fcntl is not None:
                fcntl.flock(fh.fileno(), fcntl.LOCK_EX)
                locked = True
            elif msvcrt is not None:
                while True:
                    try:
                        fh.seek(0)
                        msvcrt.locking(fh.fileno(), msvcrt.LK_LOCK, 1)
                        locked = True
                        break
                    except OSError:
                        time.sleep(0.05)
            yield
        finally:
            try:
                if locked:
                    if fcntl is not None:
                        fcntl.flock(fh.fileno(), fcntl.LOCK_UN)
                    elif msvcrt is not None:
                        fh.seek(0)
                        msvcrt.locking(fh.fileno(), msvcrt.LK_UNLCK, 1)
            finally:
                fh.close()


def atomic_write_text(target: Path, content: str) -> None:
    """Atomically write UTF-8 text via a temporary file in the same directory."""
    target.parent.mkdir(parents=True, exist_ok=True)
    existing_mode: int | None = None
    if target.exists():
        try:
            existing_mode = target.stat().st_mode & 0o777
        except OSError:
            existing_mode = None
    fd, tmp_name = tempfile.mkstemp(prefix=f".{target.name}.", suffix=".tmp", dir=str(target.parent))
    tmp_path = Path(tmp_name)
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as fh:
            fh.write(content)
            fh.flush()
            os.fsync(fh.fileno())
        if existing_mode is not None:
            try:
                os.chmod(tmp_path, existing_mode)
            except OSError:
                pass
        else:
            try:
                os.chmod(tmp_path, 0o644)
            except OSError:
                pass
        os.replace(tmp_path, target)
        # Flush parent directory entry on POSIX so rename survives power loss
        if os.name == "posix":
            dir_fd = -1
            try:
                dir_fd = os.open(str(target.parent), os.O_RDONLY)
                os.fsync(dir_fd)
            except OSError:
                pass
            finally:
                if dir_fd >= 0:
                    os.close(dir_fd)
    except Exception:
        try:
            tmp_path.unlink(missing_ok=True)
        except Exception:
            pass
        raise


@dataclass
class HeadlineMetricSpec:
    key: str
    label: str
    oid: str
    unit: str = ""
    enum: dict[str, str] = field(default_factory=dict)
    aggregate: str = ""
    match_value: str = ""


@dataclass
class LoadedProfile:
    profile_id: str
    vendor: str
    device_type: str
    platform: str
    default_port: int
    sys_object_id: str
    description: str
    headline_metrics: list[HeadlineMetricSpec]
    controls: list[ControlDefinition]
    scenarios: list[ScenarioDefinition]
    traps: list[TrapTemplate]
    thresholds: list[ThresholdRule]
    raw_oids: list[dict[str, Any]]
    raw_yaml: str

    def build_oid_store(self) -> OidStore:
        store = OidStore()
        for item in self.raw_oids:
            gen_raw = item.get("generator")
            gen = OidGeneratorConfig(**gen_raw) if gen_raw else None
            store.upsert(
                oid=item["oid"],
                value=item.get("value", ""),
                value_type=item.get("type", "OctetString"),
                name=item.get("name", ""),
                mib=item.get("mib", ""),
                writable=bool(item.get("writable", False)),
                pinned=bool(item.get("pinned", False)),
                description=item.get("description", ""),
                generator=gen,
                is_baseline=True,
            )
        return store


def parse_profile_yaml(raw_text: str, default_profile_id: str) -> LoadedProfile:
    """Parse and strictly validate a YAML profile in memory without touching disk."""
    data = yaml.safe_load(raw_text)
    if not isinstance(data, dict) or "metadata" not in data or "oids" not in data:
        raise ValueError("Profile YAML must contain 'metadata' and 'oids' top-level sections")

    meta = data.get("metadata")
    if not isinstance(meta, dict):
        raise ValueError("'metadata' section must be a mapping")

    raw_oids = data.get("oids")
    if not isinstance(raw_oids, list) or len(raw_oids) == 0:
        raise ValueError("'oids' section must be a non-empty list")

    seen_oids: set[str] = set()
    for idx, item in enumerate(raw_oids):
        if not isinstance(item, dict) or "oid" not in item:
            raise ValueError(f"OID entry at index {idx} must be a mapping with an 'oid' key")
        oid_str = str(item["oid"]).lstrip(".")
        try:
            parse_oid(oid_str)
        except Exception as exc:
            raise ValueError(f"Invalid OID '{item['oid']}' at index {idx}: {exc}") from exc
        if oid_str in seen_oids:
            raise ValueError(f"Duplicate OID '{oid_str}' found in profile")
        seen_oids.add(oid_str)

    profile_id = str(meta.get("profile") or default_profile_id).strip()
    if not profile_id:
        raise ValueError("Profile ID cannot be empty")

    headline_metrics = [
        HeadlineMetricSpec(
            key=m["key"],
            label=m.get("label", m["key"]),
            oid=str(m["oid"]).lstrip("."),
            unit=m.get("unit", ""),
            enum={str(k): str(v) for k, v in (m.get("enum") or {}).items()},
            aggregate=str(m.get("aggregate") or ""),
            match_value=str(m["match_value"]) if m.get("match_value") is not None else "",
        )
        for m in data.get("headline_metrics", [])
    ]

    controls = [ControlDefinition(**c) for c in data.get("controls", [])]
    scenarios = [ScenarioDefinition(**s) for s in data.get("scenarios", [])]
    traps = [TrapTemplate(**t) for t in data.get("traps", [])]
    thresholds = [ThresholdRule(**r) for r in data.get("thresholds", [])]

    profile = LoadedProfile(
        profile_id=profile_id,
        vendor=meta.get("vendor", "Generic"),
        device_type=meta.get("device_type", "Network"),
        platform=meta.get("platform", profile_id),
        default_port=int(meta.get("default_port", 1161)),
        sys_object_id=str(meta.get("sys_object_id", "1.3.6.1.4.1.9999")),
        description=meta.get("description", ""),
        headline_metrics=headline_metrics,
        controls=controls,
        scenarios=scenarios,
        traps=traps,
        thresholds=thresholds,
        raw_oids=list(raw_oids),
        raw_yaml=raw_text,
    )
    # Validate OID value types & generators can construct an OidStore cleanly
    profile.build_oid_store()
    return profile


def load_profile_from_file(path: Path) -> LoadedProfile:
    raw_text = path.read_text(encoding="utf-8")
    return parse_profile_yaml(raw_text, default_profile_id=path.stem)


def load_all_profiles(profiles_dir: Path) -> dict[str, LoadedProfile]:
    profiles: dict[str, LoadedProfile] = {}
    if not profiles_dir.exists():
        return profiles
    for yaml_file in sorted(profiles_dir.glob("*.yaml")):
        prof = load_profile_from_file(yaml_file)
        profiles[prof.profile_id] = prof
    return profiles


def sanitize_profile_id(profile_id: str) -> str:
    safe_id = "".join(c for c in profile_id.strip() if c.isalnum() or c in ("_", "-"))
    if not safe_id or safe_id != profile_id.strip():
        raise ValueError("Profile ID must contain only letters, digits, '_' or '-'")
    return safe_id


def save_profile_yaml(profiles_dir: Path, profile_id: str, yaml_text: str) -> LoadedProfile:
    safe_id = sanitize_profile_id(profile_id)
    # Validate YAML & Pydantic schemas completely in memory BEFORE touching disk
    loaded = parse_profile_yaml(yaml_text, default_profile_id=safe_id)
    if loaded.profile_id != safe_id:
        raise ValueError(
            f"metadata.profile ('{loaded.profile_id}') must match target profile ID ('{safe_id}')"
        )
    target = profiles_dir / f"{safe_id}.yaml"
    atomic_write_text(target, yaml_text)
    return loaded


def delete_profile_yaml(profiles_dir: Path, profile_id: str) -> bool:
    safe_id = sanitize_profile_id(profile_id)
    target = profiles_dir / f"{safe_id}.yaml"
    if not target.exists():
        return False
    target.unlink()
    return True
