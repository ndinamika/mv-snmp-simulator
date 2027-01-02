"""Tests for /api/settings (runtime, live logging, export/import, reset) and log download."""

from __future__ import annotations

import shutil
import socket
from pathlib import Path

import httpx
import yaml
from fastapi.testclient import TestClient

from backend.logging_config import setup_logging
from backend.main import create_app
from backend.models.device import PollEvent


def _free_udp_port() -> int:
    with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as s:
        s.bind(("127.0.0.1", 0))
        return int(s.getsockname()[1])


def _seed_workspace(tmp_path: Path) -> tuple[Path, Path]:
    profiles_dir = tmp_path / "profiles"
    config_dir = tmp_path / "config"
    profiles_dir.mkdir()
    config_dir.mkdir()
    shutil.copy(Path("profiles/cisco_router.yaml"), profiles_dir / "cisco_router.yaml")
    seed_devices = {
        "devices": [
            {
                "id": "seed-rtr-01",
                "name": "Seed Router 01",
                "profile": "cisco_router",
                "bind_ip": "127.0.0.1",
                "display_ip": "127.0.0.1",
                "port": _free_udp_port(),
                "auto_start": False,
            }
        ]
    }
    (config_dir / "devices.yaml").write_text(yaml.safe_dump(seed_devices), encoding="utf-8")
    seed_traps = {
        "destinations": [
            {
                "id": "seed-nms",
                "name": "Seed NMS",
                "host": "127.0.0.1",
                "port": 1160,
                "enabled": True,
                "version": "v2c",
                "pdu_type": "trap",
                "community": "public",
            }
        ]
    }
    (config_dir / "trap_destinations.yaml").write_text(
        yaml.safe_dump(seed_traps), encoding="utf-8"
    )
    return profiles_dir, config_dir


def test_settings_snapshot_and_auth_protection(tmp_path: Path):
    profiles_dir, config_dir = _seed_workspace(tmp_path)
    app = create_app(
        profiles_dir=profiles_dir,
        config_dir=config_dir,
        enable_trap_receiver=False,
        admin_token="secret-lab-token",
        cors_origins=["http://localhost:8080"],
    )
    with TestClient(app) as client:
        # Unauthenticated blocked
        assert client.get("/api/settings").status_code == 401

        resp = client.get("/api/settings", headers={"X-API-Key": "secret-lab-token"})
        assert resp.status_code == 200
        data = resp.json()
        assert data["runtime"]["mode"] == "standalone"
        assert data["runtime"]["device_count"] == 1
        assert data["security"]["auth_enabled"] is True
        assert data["security"]["exposed_without_auth"] is False
        assert data["security"]["cors_origins"] == ["http://localhost:8080"]
        assert "secmod" in data["logging"]["available_pysnmp_flags"]
        assert data["persistence"]["has_local_settings"] is False


def test_runtime_settings_live_update_buffer_trim_and_persistence(tmp_path: Path):
    profiles_dir, config_dir = _seed_workspace(tmp_path)
    trap_port = _free_udp_port()

    app1 = create_app(
        profiles_dir=profiles_dir,
        config_dir=config_dir,
        enable_trap_receiver=False,
    )
    with TestClient(app1) as client:
        mgr = app1.state.manager
        # Insert 80 synthetic poll logs (newest first via appendleft)
        for idx in range(80):
            mgr.poll_logs.appendleft(
                PollEvent(
                    timestamp=f"2027-01-02T00:00:{idx:02d}Z",
                    device_id="seed-rtr-01",
                    device_name="Seed Router 01",
                    operation="GET",
                    requested_oids=[f"1.3.6.1.2.1.1.{idx}.0"],
                    results=[],
                    latency_ms=1.0,
                )
            )

        res = client.put(
            "/api/settings/runtime",
            json={
                "telemetry_interval_sec": 2.5,
                "max_poll_log_size": 50,
                "max_trap_log_size": 120,
                "trap_receiver_enabled": True,
                "trap_receiver_port": trap_port,
            },
        )
        assert res.status_code == 200
        body = res.json()
        rt = body["settings"]["runtime"]
        assert rt["telemetry_interval_sec"] == 2.5
        assert rt["max_poll_log_size"] == 50
        assert rt["max_trap_log_size"] == 120
        assert rt["trap_receiver_enabled"] is True
        assert rt["trap_receiver_running"] is True
        assert rt["trap_receiver_port"] == trap_port
        assert body["settings"]["persistence"]["has_local_settings"] is True

        # Verify newest 50 poll logs were preserved (index 79 down to 30)
        assert len(mgr.poll_logs) == 50
        assert mgr.poll_logs[0].requested_oids == ["1.3.6.1.2.1.1.79.0"]
        assert mgr.poll_logs[-1].requested_oids == ["1.3.6.1.2.1.1.30.0"]

        # Disable trap receiver live
        disable_res = client.put(
            "/api/settings/runtime",
            json={"trap_receiver_enabled": False},
        )
        assert disable_res.status_code == 200
        assert disable_res.json()["settings"]["runtime"]["trap_receiver_running"] is False

    # Restart app without explicit overrides -> loads persisted settings.local.yaml
    app2 = create_app(profiles_dir=profiles_dir, config_dir=config_dir)
    with TestClient(app2) as client:
        rt2 = client.get("/api/settings").json()["runtime"]
        assert rt2["telemetry_interval_sec"] == 2.5
        assert rt2["max_poll_log_size"] == 50
        assert rt2["max_trap_log_size"] == 120
        assert rt2["trap_receiver_enabled"] is False
        assert rt2["trap_receiver_port"] == trap_port


def test_logging_settings_live_update_validation_and_hub_fanout(tmp_path: Path):
    profiles_dir, config_dir = _seed_workspace(tmp_path)
    app = create_app(
        profiles_dir=profiles_dir,
        config_dir=config_dir,
        enable_trap_receiver=False,
    )
    try:
        with TestClient(app) as client:
            # Invalid PySNMP debug flag rejected with 400
            bad = client.put(
                "/api/settings/logging",
                json={"level": "DEBUG", "pysnmp_debug": "secmod,not_a_real_flag"},
            )
            assert bad.status_code == 400

            ok = client.put(
                "/api/settings/logging",
                json={"level": "DEBUG", "pysnmp_debug": "secmod, msgproc"},
            )
            assert ok.status_code == 200
            log_state = ok.json()["settings"]["logging"]
            assert log_state["level"] == "DEBUG"
            assert log_state["pysnmp_debug"] == "secmod,msgproc"

            # Clear PySNMP debug flags and verify SnmpEngine still initializes cleanly
            cleared = client.put(
                "/api/settings/logging",
                json={"level": "INFO", "pysnmp_debug": ""},
            )
            assert cleared.status_code == 200
            assert cleared.json()["settings"]["logging"]["level"] == "INFO"
            assert cleared.json()["settings"]["logging"]["pysnmp_debug"] == ""
            start_res = client.post("/api/devices/seed-rtr-01/start")
            assert start_res.status_code == 200
            assert start_res.json()["running"] is True
            assert client.post("/api/devices/seed-rtr-01/stop").status_code == 200

        # Verify hub mode fan-out pushes logging updates to remote agents
        seen_agent_calls: list[dict] = []

        def mock_handler(request: httpx.Request) -> httpx.Response:
            if request.url.path == "/api/devices":
                return httpx.Response(200, json=[])
            if request.url.path == "/api/settings/logging" and request.method == "PUT":
                seen_agent_calls.append(request.read().decode("utf-8"))
                return httpx.Response(200, json={"updated": {"level": "WARNING"}})
            return httpx.Response(404, json={"detail": "Not found"})

        hub_app = create_app(
            profiles_dir=profiles_dir,
            config_dir=config_dir,
            sim_mode="hub",
            enable_trap_receiver=False,
            hub_agents=["http://agent-1:9000"],
            hub_transport=httpx.MockTransport(mock_handler),
        )
        with TestClient(hub_app) as client:
            res = client.put(
                "/api/settings/logging",
                json={"level": "WARNING", "pysnmp_debug": "", "apply_to_agents": True},
            )
            assert res.status_code == 200
            agent_results = res.json()["updated"]["agent_results"]
            assert len(agent_results) == 1
            assert agent_results[0]["ok"] is True
            assert len(seen_agent_calls) == 1
    finally:
        setup_logging(level="INFO", pysnmp_debug_flags="", force=True)


def test_export_import_and_factory_reset(tmp_path: Path):
    profiles_dir, config_dir = _seed_workspace(tmp_path)
    app = create_app(
        profiles_dir=profiles_dir,
        config_dir=config_dir,
        enable_trap_receiver=False,
    )
    with TestClient(app) as client:
        # Mutate devices, custom OIDs, traps, and settings
        created = client.post(
            "/api/devices",
            json={
                "id": "extra-rtr-02",
                "name": "Extra Router 02",
                "profile": "cisco_router",
                "port": _free_udp_port(),
                "auto_start": False,
            },
        )
        assert created.status_code == 200

        add_oid = client.put(
            "/api/devices/extra-rtr-02/oids",
            json={
                "oid": "1.3.6.1.4.1.99999.77.0",
                "name": "labTag.0",
                "mib": "CUSTOM-MIB",
                "type": "OctetString",
                "value": "snapshot-marker",
                "writable": True,
                "pinned": True,
            },
        )
        assert add_oid.status_code == 200

        add_trap = client.put(
            "/api/traps/destinations",
            json={
                "id": "custom-nms",
                "name": "Custom NMS",
                "host": "10.0.0.99",
                "port": 162,
                "enabled": True,
                "version": "v2c",
                "pdu_type": "trap",
                "community": "labcomm",
            },
        )
        assert add_trap.status_code == 200

        # Export full lab snapshot
        exported = client.get("/api/settings/export")
        assert exported.status_code == 200
        bundle = exported.json()
        assert bundle["format"] == "mv-snmp-simulator-lab-config"
        assert {d["id"] for d in bundle["devices"]} == {"seed-rtr-01", "extra-rtr-02"}
        assert "custom-nms" in {t["id"] for t in bundle["trap_destinations"]}
        assert "extra-rtr-02" in bundle["device_state"]

        # Reject invalid import referencing an unknown profile
        bad_import = client.post(
            "/api/settings/import",
            json={
                "devices": [
                    {
                        "id": "broken-01",
                        "name": "Broken",
                        "profile": "nonexistent_profile",
                        "port": _free_udp_port(),
                        "auto_start": False,
                    }
                ]
            },
        )
        assert bad_import.status_code == 400

        # Factory reset all local overrides back to seed files
        reset_res = client.post("/api/settings/reset", json={"scope": "all"})
        assert reset_res.status_code == 200
        removed = set(reset_res.json()["result"]["removed_files"])
        assert "devices.local.yaml" in removed
        assert "trap_destinations.local.yaml" in removed
        assert "device_state.yaml" in removed

        # Confirm seed state restored
        devices_after_reset = client.get("/api/devices").json()
        assert [d["id"] for d in devices_after_reset] == ["seed-rtr-01"]
        traps_after_reset = client.get("/api/traps/destinations").json()
        assert [t["id"] for t in traps_after_reset] == ["seed-nms"]

        # Re-import previously exported snapshot
        imp_res = client.post(
            "/api/settings/import",
            json={
                "devices": bundle["devices"],
                "trap_destinations": bundle["trap_destinations"],
                "device_state": bundle["device_state"],
                "settings": bundle["settings"],
                "replace_existing": True,
            },
        )
        assert imp_res.status_code == 200
        assert imp_res.json()["summary"]["imported_devices"] == 2
        assert imp_res.json()["summary"]["imported_traps"] == 2

        restored_oids = {
            o["oid"]: o for o in client.get("/api/devices/extra-rtr-02/oids").json()
        }
        assert restored_oids["1.3.6.1.4.1.99999.77.0"]["value"] == "snapshot-marker"


def test_log_file_download_endpoint(tmp_path: Path):
    profiles_dir, config_dir = _seed_workspace(tmp_path)
    log_dir = tmp_path / "logs"
    setup_logging(log_dir=log_dir, level="INFO", log_to_file=True, force=True)
    app = create_app(
        profiles_dir=profiles_dir,
        config_dir=config_dir,
        enable_trap_receiver=False,
    )
    try:
        with TestClient(app) as client:
            resp = client.get("/api/logs/download?file=simulator&max_lines=50")
            assert resp.status_code == 200
            assert "attachment" in resp.headers.get("content-disposition", "")
            assert "simulator.log" in resp.headers.get("content-disposition", "")
    finally:
        setup_logging(level="INFO", pysnmp_debug_flags="", force=True)
