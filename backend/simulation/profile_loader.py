"""YAML profile loader and serializer for vendor device definitions."""

from __future__ import annotations

from dataclasses import dataclass, field
from pathlib import Path
from typing import Any
import yaml

from backend.models.device import ControlDefinition, OidGeneratorConfig
from backend.models.scenario import ScenarioDefinition, ThresholdRule
from backend.models.trap import TrapTemplate
from backend.snmp.oid_store import OidStore


@dataclass
class HeadlineMetricSpec:
    key: str
    label: str
    oid: str
    unit: str = ""
    enum: dict[str, str] = field(default_factory=dict)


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


def load_profile_from_file(path: Path) -> LoadedProfile:
    raw_text = path.read_text(encoding="utf-8")
    data = yaml.safe_load(raw_text) or {}
    meta = data.get("metadata", {})
    profile_id = meta.get("profile") or path.stem

    headline_metrics = [
        HeadlineMetricSpec(
            key=m["key"],
            label=m.get("label", m["key"]),
            oid=m["oid"],
            unit=m.get("unit", ""),
            enum={str(k): str(v) for k, v in (m.get("enum") or {}).items()},
        )
        for m in data.get("headline_metrics", [])
    ]

    controls = [ControlDefinition(**c) for c in data.get("controls", [])]
    scenarios = [ScenarioDefinition(**s) for s in data.get("scenarios", [])]
    traps = [TrapTemplate(**t) for t in data.get("traps", [])]
    thresholds = [ThresholdRule(**r) for r in data.get("thresholds", [])]

    return LoadedProfile(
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
        raw_oids=list(data.get("oids", [])),
        raw_yaml=raw_text,
    )


def load_all_profiles(profiles_dir: Path) -> dict[str, LoadedProfile]:
    profiles: dict[str, LoadedProfile] = {}
    if not profiles_dir.exists():
        return profiles
    for yaml_file in sorted(profiles_dir.glob("*.yaml")):
        prof = load_profile_from_file(yaml_file)
        profiles[prof.profile_id] = prof
    return profiles


def save_profile_yaml(profiles_dir: Path, profile_id: str, yaml_text: str) -> LoadedProfile:
    # Validate YAML before saving
    parsed = yaml.safe_load(yaml_text)
    if not isinstance(parsed, dict) or "metadata" not in parsed or "oids" not in parsed:
        raise ValueError("Profile YAML must contain 'metadata' and 'oids' top-level sections")

    profiles_dir.mkdir(parents=True, exist_ok=True)
    safe_id = "".join(c for c in profile_id if c.isalnum() or c in ("_", "-"))
    if not safe_id:
        raise ValueError("Invalid profile ID")
    target = profiles_dir / f"{safe_id}.yaml"
    target.write_text(yaml_text, encoding="utf-8")
    return load_profile_from_file(target)
