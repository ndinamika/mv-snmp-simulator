"""Tests for hybrid state persistence (custom OIDs & thresholds persist; chaos/overrides stay ephemeral)."""

from __future__ import annotations

import shutil
from pathlib import Path

from fastapi.testclient import TestClient

from backend.main import create_app


def _seed_workspace(tmp_path: Path) -> tuple[Path, Path]:
    profiles_dir = tmp_path / "profiles"
    config_dir = tmp_path / "config"
    profiles_dir.mkdir()
    config_dir.mkdir()
    shutil.copy(Path("profiles/cisco_router.yaml"), profiles_dir / "cisco_router.yaml")
    return profiles_dir, config_dir


def test_hybrid_state_persistence_across_restart_and_reload(tmp_path: Path):
    profiles_dir, config_dir = _seed_workspace(tmp_path)

    app1 = create_app(
        profiles_dir=profiles_dir,
        config_dir=config_dir,
        enable_trap_receiver=False,
    )
    with TestClient(app1) as client:
        created = client.post(
            "/api/devices",
            json={
                "id": "rtr-persist-01",
                "name": "Router Persist 01",
                "profile": "cisco_router",
                "port": 1191,
                "auto_start": False,
            },
        )
        assert created.status_code == 200

        # 1. Custom OID (persisted)
        add_oid = client.put(
            "/api/devices/rtr-persist-01/oids",
            json={
                "oid": "1.3.6.1.4.1.99999.42.0",
                "name": "customFlag.0",
                "mib": "CUSTOM-MIB",
                "type": "OctetString",
                "value": "persisted-value",
                "writable": True,
                "pinned": True,
            },
        )
        assert add_oid.status_code == 200

        # 2. Inline override on a built-in profile OID (ephemeral)
        override = client.put(
            "/api/devices/rtr-persist-01/oids",
            json={
                "oid": "1.3.6.1.2.1.1.6.0",
                "name": "sysLocation.0",
                "mib": "SNMPv2-MIB",
                "type": "OctetString",
                "value": "TEMP-LAB-OVERRIDE",
                "writable": True,
                "pinned": True,
            },
        )
        assert override.status_code == 200

        # 3. Custom threshold rule (persisted)
        add_thr = client.put(
            "/api/devices/rtr-persist-01/thresholds",
            json={
                "id": "custom_temp_warn",
                "name": "Custom Temp Alert",
                "oid": "1.3.6.1.4.1.9.9.13.1.3.1.3.1",
                "operator": "gte",
                "threshold": 55,
                "trap_template_id": "temp_critical_trap",
                "recovery_trap_template_id": "temp_normal_clear",
                "cooldown_sec": 15,
                "enabled": True,
            },
        )
        assert add_thr.status_code == 200

        # 4. Delete a built-in threshold rule (deletion persisted)
        del_base_thr = client.delete("/api/devices/rtr-persist-01/thresholds/rtr_high_cpu")
        assert del_base_thr.status_code == 200

        # 5. Chaos impairment (ephemeral)
        chaos = client.put(
            "/api/devices/rtr-persist-01/chaos",
            json={"latency_ms": 250, "packet_loss_pct": 25.0, "blackhole": True},
        )
        assert chaos.status_code == 200
        assert chaos.json()["chaos"]["blackhole"] is True

        # Hot-reload profile keeps custom OID & custom threshold
        reload_resp = client.post("/api/profiles/cisco_router/reload")
        assert reload_resp.status_code == 200
        oids_after_reload = {o["oid"]: o for o in client.get("/api/devices/rtr-persist-01/oids").json()}
        assert oids_after_reload["1.3.6.1.4.1.99999.42.0"]["value"] == "persisted-value"
        thr_ids_reload = {r["id"] for r in client.get("/api/devices/rtr-persist-01/thresholds").json()}
        assert "custom_temp_warn" in thr_ids_reload
        assert "rtr_high_cpu" not in thr_ids_reload

    # Simulate full app restart with same config_dir/profiles_dir
    app2 = create_app(
        profiles_dir=profiles_dir,
        config_dir=config_dir,
        enable_trap_receiver=False,
    )
    with TestClient(app2) as client:
        det = client.get("/api/devices/rtr-persist-01").json()
        # Chaos is ephemeral
        assert det["chaos"]["blackhole"] is False
        assert det["chaos"]["latency_ms"] == 0
        assert det["chaos"]["packet_loss_pct"] == 0.0

        oids = {o["oid"]: o for o in client.get("/api/devices/rtr-persist-01/oids").json()}
        # Custom OID persisted
        assert oids["1.3.6.1.4.1.99999.42.0"]["value"] == "persisted-value"
        # Built-in OID override stayed ephemeral
        assert oids["1.3.6.1.2.1.1.6.0"]["value"] == "DC1-Rack-A04"

        thr_ids = {r["id"] for r in client.get("/api/devices/rtr-persist-01/thresholds").json()}
        assert "custom_temp_warn" in thr_ids
        assert "rtr_high_cpu" not in thr_ids

        # Deleting the device cleans up device_state.yaml
        assert client.delete("/api/devices/rtr-persist-01").status_code == 200
        assert not (config_dir / "device_state.yaml").exists()


def test_runtime_config_writes_use_local_overrides_without_dirtying_defaults(tmp_path: Path):
    profiles_dir, config_dir = _seed_workspace(tmp_path)
    default_devices_text = (
        "# Tracked default comment\n"
        "devices:\n"
        "  - id: rtr-seed-01\n"
        "    name: Seed Router 01\n"
        "    profile: cisco_router\n"
        "    bind_ip: \"127.0.0.1\"\n"
        "    display_ip: \"127.0.0.1\"\n"
        "    port: 1192\n"
        "    auto_start: false\n"
    )
    default_traps_text = (
        "# Tracked trap defaults\n"
        "destinations:\n"
        "  - id: builtin-v2c\n"
        "    name: SNMPv2c Local Receiver\n"
        "    host: \"127.0.0.1\"\n"
        "    port: 1160\n"
        "    enabled: true\n"
        "    version: v2c\n"
        "    pdu_type: trap\n"
        "    community: public\n"
    )
    (config_dir / "devices.yaml").write_text(default_devices_text, encoding="utf-8")
    (config_dir / "trap_destinations.yaml").write_text(default_traps_text, encoding="utf-8")

    app1 = create_app(
        profiles_dir=profiles_dir,
        config_dir=config_dir,
        enable_trap_receiver=False,
    )
    with TestClient(app1) as client:
        # Mutate device metadata and trap destination at runtime
        resp = client.patch("/api/devices/rtr-seed-01", json={"name": "Renamed Runtime Router"})
        assert resp.status_code == 200

        dest_resp = client.put(
            "/api/traps/destinations",
            json={
                "id": "custom-nms",
                "name": "Lab Zabbix",
                "host": "127.0.0.1",
                "port": 162,
                "enabled": True,
                "version": "v2c",
                "pdu_type": "trap",
                "community": "public",
            },
        )
        assert dest_resp.status_code == 200

    # Tracked defaults remain byte-for-byte untouched
    assert (config_dir / "devices.yaml").read_text(encoding="utf-8") == default_devices_text
    assert (config_dir / "trap_destinations.yaml").read_text(encoding="utf-8") == default_traps_text
    assert (config_dir / "devices.local.yaml").exists()
    assert (config_dir / "trap_destinations.local.yaml").exists()

    # Restart reloads runtime overrides from *.local.yaml
    app2 = create_app(
        profiles_dir=profiles_dir,
        config_dir=config_dir,
        enable_trap_receiver=False,
    )
    with TestClient(app2) as client:
        det = client.get("/api/devices/rtr-seed-01").json()
        assert det["name"] == "Renamed Runtime Router"
        dest_ids = {d["id"] for d in client.get("/api/traps/destinations").json()}
        assert {"builtin-v2c", "custom-nms"}.issubset(dest_ids)
