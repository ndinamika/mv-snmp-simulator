"""Cross-process locked YAML persistence for devices, trap destinations, and device state."""

from __future__ import annotations

import datetime
import logging
from pathlib import Path
from typing import Any, Callable

import yaml

from backend.models.device import is_masked_secret
from backend.models.trap import TrapDestination
from backend.simulation.device_model import SimulatedDevice
from backend.simulation.profile_loader import atomic_write_text, file_lock

logger = logging.getLogger(__name__)


class ConfigPersistence:
    """Encapsulates locked, atomic YAML reads and writes under ``config_dir``.

    Tracked seed defaults live in ``devices.yaml`` and ``trap_destinations.yaml``.
    Runtime mutations are written to gitignored ``*.local.yaml`` overrides so
    using the UI or API never dirties tracked repository files.
    """

    DEVICES_DEFAULT_FILE = "devices.yaml"
    DEVICES_LOCAL_FILE = "devices.local.yaml"
    TRAPS_DEFAULT_FILE = "trap_destinations.yaml"
    TRAPS_LOCAL_FILE = "trap_destinations.local.yaml"
    DEVICE_STATE_FILE = "device_state.yaml"
    SETTINGS_LOCAL_FILE = "settings.local.yaml"

    def __init__(self, config_dir: Path, sim_mode: str = "standalone") -> None:
        self.config_dir = config_dir
        self.sim_mode = sim_mode

    def _active_traps_file(self) -> Path:
        local_file = self.config_dir / self.TRAPS_LOCAL_FILE
        if local_file.exists():
            return local_file
        return self.config_dir / self.TRAPS_DEFAULT_FILE

    def _active_devices_file(self) -> Path:
        local_file = self.config_dir / self.DEVICES_LOCAL_FILE
        if local_file.exists():
            return local_file
        return self.config_dir / self.DEVICES_DEFAULT_FILE

    # ------------------------------------------------------------------
    # Trap destinations
    # ------------------------------------------------------------------
    def read_trap_destinations_unlocked(self) -> dict[str, TrapDestination]:
        cfg_file = self._active_traps_file()
        if not cfg_file.exists():
            return {}
        data = yaml.safe_load(cfg_file.read_text(encoding="utf-8")) or {}
        loaded: dict[str, TrapDestination] = {}
        for item in data.get("destinations", []):
            dest = TrapDestination(**item)
            loaded[dest.id] = dest
        return loaded

    def load_trap_destinations(self) -> dict[str, TrapDestination]:
        with file_lock(self.config_dir / ".trap_destinations.yaml.lock"):
            return self.read_trap_destinations_unlocked()

    def save_trap_destinations(self, destinations: dict[str, TrapDestination]) -> None:
        out_file = self.config_dir / self.TRAPS_LOCAL_FILE
        with file_lock(self.config_dir / ".trap_destinations.yaml.lock"):
            payload = {"destinations": [d.model_dump() for d in destinations.values()]}
            atomic_write_text(out_file, yaml.safe_dump(payload, sort_keys=False))

    def upsert_trap_destination(
        self, dest: TrapDestination, fallback: dict[str, TrapDestination]
    ) -> tuple[TrapDestination, dict[str, TrapDestination]]:
        out_file = self.config_dir / self.TRAPS_LOCAL_FILE
        with file_lock(self.config_dir / ".trap_destinations.yaml.lock"):
            src_file = self._active_traps_file()
            current = (
                self.read_trap_destinations_unlocked() if src_file.exists() else dict(fallback)
            )
            existing = current.get(dest.id)
            auth_key = dest.v3_auth_key
            priv_key = dest.v3_priv_key
            if is_masked_secret(auth_key):
                if existing is not None:
                    auth_key = existing.v3_auth_key
                elif dest.version == "v3" and dest.v3_auth_protocol != "NONE":
                    raise ValueError("New SNMPv3 trap destination requires a valid v3_auth_key")
            if is_masked_secret(priv_key):
                if existing is not None:
                    priv_key = existing.v3_priv_key
                elif dest.version == "v3" and dest.v3_priv_protocol != "NONE":
                    raise ValueError("New SNMPv3 trap destination requires a valid v3_priv_key")

            stored = dest.model_copy(update={"v3_auth_key": auth_key, "v3_priv_key": priv_key})
            current[stored.id] = stored
            payload = {"destinations": [d.model_dump() for d in current.values()]}
            atomic_write_text(out_file, yaml.safe_dump(payload, sort_keys=False))
            return stored, current

    def delete_trap_destination(
        self, dest_id: str, fallback: dict[str, TrapDestination]
    ) -> tuple[bool, dict[str, TrapDestination]]:
        out_file = self.config_dir / self.TRAPS_LOCAL_FILE
        with file_lock(self.config_dir / ".trap_destinations.yaml.lock"):
            src_file = self._active_traps_file()
            current = (
                self.read_trap_destinations_unlocked() if src_file.exists() else dict(fallback)
            )
            if dest_id not in current:
                return False, current
            del current[dest_id]
            payload = {"destinations": [d.model_dump() for d in current.values()]}
            atomic_write_text(out_file, yaml.safe_dump(payload, sort_keys=False))
            return True, current

    # ------------------------------------------------------------------
    # Per-device hybrid state (custom OIDs & threshold overrides)
    # ------------------------------------------------------------------
    def _read_device_state_unlocked(self) -> dict[str, dict[str, Any]]:
        cfg_file = self.config_dir / "device_state.yaml"
        if not cfg_file.exists():
            return {}
        data = yaml.safe_load(cfg_file.read_text(encoding="utf-8")) or {}
        raw_devices = data.get("devices")
        if not isinstance(raw_devices, dict):
            return {}
        return {str(k): dict(v) for k, v in raw_devices.items() if isinstance(v, dict)}

    def get_device_state(self, device_id: str) -> dict[str, Any]:
        with file_lock(self.config_dir / ".device_state.yaml.lock"):
            return dict(self._read_device_state_unlocked().get(device_id, {}))

    def mutate_device_state(
        self, device_id: str, mutator: Callable[[dict[str, Any]], None]
    ) -> None:
        if self.sim_mode == "hub":
            return
        cfg_file = self.config_dir / "device_state.yaml"
        with file_lock(self.config_dir / ".device_state.yaml.lock"):
            state = self._read_device_state_unlocked()
            entry = dict(state.get(device_id, {}))
            mutator(entry)
            has_content = any(
                bool(entry.get(k)) for k in ("custom_oids", "thresholds", "deleted_threshold_ids")
            )
            if has_content:
                state[device_id] = entry
            else:
                state.pop(device_id, None)
            if state:
                atomic_write_text(cfg_file, yaml.safe_dump({"devices": state}, sort_keys=False))
            elif cfg_file.exists():
                cfg_file.unlink()

    def delete_device_state(self, device_id: str) -> None:
        if self.sim_mode == "hub":
            return
        cfg_file = self.config_dir / "device_state.yaml"
        if not cfg_file.exists():
            return
        with file_lock(self.config_dir / ".device_state.yaml.lock"):
            state = self._read_device_state_unlocked()
            if device_id not in state:
                return
            state.pop(device_id, None)
            if state:
                atomic_write_text(cfg_file, yaml.safe_dump({"devices": state}, sort_keys=False))
            else:
                cfg_file.unlink()

    # ------------------------------------------------------------------
    # Device inventory config (devices.yaml default + devices.local.yaml runtime)
    # ------------------------------------------------------------------
    def load_devices_yaml(self) -> list[dict[str, Any]]:
        with file_lock(self.config_dir / ".devices.yaml.lock"):
            cfg_file = self._active_devices_file()
            if not cfg_file.exists():
                return []
            data = yaml.safe_load(cfg_file.read_text(encoding="utf-8")) or {}
        return list(data.get("devices", []))

    @staticmethod
    def serialize_local_device(dev: SimulatedDevice) -> dict[str, Any]:
        return {
            "id": dev.id,
            "name": dev.name,
            "profile": dev.profile_id,
            "bind_ip": dev.bind_ip,
            "display_ip": dev.display_ip,
            "port": dev.port,
            "auto_start": dev.auto_start,
            "engine_id": dev.agent.engine_id,
            "snmp_v2": dev.agent.snmp_v2.model_dump(),
            "snmp_v3_users": [u.model_dump() for u in dev.agent.snmp_v3_users],
        }

    def save_devices_config(self, local_devices: dict[str, SimulatedDevice]) -> None:
        if self.sim_mode == "hub":
            return
        out_file = self.config_dir / self.DEVICES_LOCAL_FILE
        with file_lock(self.config_dir / ".devices.yaml.lock"):
            if self.sim_mode == "agent":
                # Serialize read-modify-write across sibling Docker agent containers
                src_file = self._active_devices_file()
                existing: list[dict[str, Any]] = []
                if src_file.exists():
                    raw = yaml.safe_load(src_file.read_text(encoding="utf-8")) or {}
                    existing = list(raw.get("devices", []))
                by_id = {
                    item["id"]: dict(item)
                    for item in existing
                    if isinstance(item, dict) and "id" in item
                }
                for dev in local_devices.values():
                    prev = by_id.get(dev.id, {})
                    updated = self.serialize_local_device(dev)
                    # Container endpoints are fixed by docker-compose.yml; preserve existing YAML fields
                    if "bind_ip" in prev:
                        updated["bind_ip"] = prev["bind_ip"]
                    if "port" in prev:
                        updated["port"] = prev["port"]
                    if "docker_port" in prev:
                        updated["docker_port"] = prev["docker_port"]
                    by_id[dev.id] = updated
                atomic_write_text(
                    out_file,
                    yaml.safe_dump({"devices": list(by_id.values())}, sort_keys=False),
                )
                return

            items = [self.serialize_local_device(dev) for dev in local_devices.values()]
            atomic_write_text(out_file, yaml.safe_dump({"devices": items}, sort_keys=False))

    # ------------------------------------------------------------------
    # Runtime settings (settings.local.yaml) & lab state management
    # ------------------------------------------------------------------
    def load_settings(self) -> dict[str, Any]:
        cfg_file = self.config_dir / self.SETTINGS_LOCAL_FILE
        with file_lock(self.config_dir / ".settings.yaml.lock"):
            if not cfg_file.exists():
                return {}
            data = yaml.safe_load(cfg_file.read_text(encoding="utf-8")) or {}
        return dict(data) if isinstance(data, dict) else {}

    def save_settings(self, settings_data: dict[str, Any]) -> None:
        out_file = self.config_dir / self.SETTINGS_LOCAL_FILE
        with file_lock(self.config_dir / ".settings.yaml.lock"):
            existing: dict[str, Any] = {}
            if out_file.exists():
                raw = yaml.safe_load(out_file.read_text(encoding="utf-8")) or {}
                if isinstance(raw, dict):
                    existing = dict(raw)
            existing.update(settings_data)
            atomic_write_text(out_file, yaml.safe_dump(existing, sort_keys=False))

    def load_all_device_state(self) -> dict[str, dict[str, Any]]:
        with file_lock(self.config_dir / ".device_state.yaml.lock"):
            return self._read_device_state_unlocked()

    def replace_all_device_state(self, state: dict[str, dict[str, Any]]) -> None:
        if self.sim_mode == "hub":
            return
        cfg_file = self.config_dir / self.DEVICE_STATE_FILE
        with file_lock(self.config_dir / ".device_state.yaml.lock"):
            if state:
                atomic_write_text(cfg_file, yaml.safe_dump({"devices": state}, sort_keys=False))
            elif cfg_file.exists():
                cfg_file.unlink()

    def reset_overrides(self, scope: str) -> list[str]:
        """Remove selected gitignored local override files so seed defaults take effect."""
        removed: list[str] = []
        if scope in ("devices", "all") and self.sim_mode != "hub":
            with file_lock(self.config_dir / ".devices.yaml.lock"):
                f = self.config_dir / self.DEVICES_LOCAL_FILE
                if f.exists():
                    f.unlink()
                    removed.append(self.DEVICES_LOCAL_FILE)
        if scope in ("traps", "all"):
            with file_lock(self.config_dir / ".trap_destinations.yaml.lock"):
                f = self.config_dir / self.TRAPS_LOCAL_FILE
                if f.exists():
                    f.unlink()
                    removed.append(self.TRAPS_LOCAL_FILE)
        if scope in ("device_state", "all") and self.sim_mode != "hub":
            with file_lock(self.config_dir / ".device_state.yaml.lock"):
                f = self.config_dir / self.DEVICE_STATE_FILE
                if f.exists():
                    f.unlink()
                    removed.append(self.DEVICE_STATE_FILE)
        if scope in ("settings", "all"):
            with file_lock(self.config_dir / ".settings.yaml.lock"):
                f = self.config_dir / self.SETTINGS_LOCAL_FILE
                if f.exists():
                    f.unlink()
                    removed.append(self.SETTINGS_LOCAL_FILE)
        return removed

    def get_persistence_status(self, profiles_dir: Path) -> dict[str, Any]:
        """Inspect tracked seed files and active gitignored local override files."""
        specs = [
            (self.DEVICES_LOCAL_FILE, "Devices Local Override", True),
            (self.TRAPS_LOCAL_FILE, "Trap Destinations Override", True),
            (self.DEVICE_STATE_FILE, "Custom OIDs & Threshold State", True),
            (self.SETTINGS_LOCAL_FILE, "Runtime & Logging Settings", True),
            (self.DEVICES_DEFAULT_FILE, "Seed Devices Config (tracked)", False),
            (self.TRAPS_DEFAULT_FILE, "Seed Trap Targets (tracked)", False),
        ]
        files: list[dict[str, Any]] = []
        for filename, label, is_override in specs:
            p = self.config_dir / filename
            exists = p.is_file()
            size_bytes = 0
            modified_at: str | None = None
            if exists:
                try:
                    st = p.stat()
                    size_bytes = st.st_size
                    modified_at = datetime.datetime.fromtimestamp(
                        st.st_mtime, tz=datetime.timezone.utc
                    ).isoformat()
                except OSError:
                    pass
            files.append(
                {
                    "name": filename,
                    "label": label,
                    "exists": exists,
                    "is_override": is_override,
                    "size_bytes": size_bytes,
                    "modified_at": modified_at,
                }
            )
        return {
            "config_dir": str(self.config_dir),
            "profiles_dir": str(profiles_dir),
            "has_local_devices": (self.config_dir / self.DEVICES_LOCAL_FILE).is_file(),
            "has_local_traps": (self.config_dir / self.TRAPS_LOCAL_FILE).is_file(),
            "has_device_state": (self.config_dir / self.DEVICE_STATE_FILE).is_file(),
            "has_local_settings": (self.config_dir / self.SETTINGS_LOCAL_FILE).is_file(),
            "files": files,
        }
