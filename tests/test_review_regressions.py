"""Regression tests covering security, correctness, and protocol fixes from engineering review."""

from __future__ import annotations

import shutil
import socket
from pathlib import Path

import pytest
from fastapi.testclient import TestClient
from pysnmp.hlapi.v3arch.asyncio import (
    CommunityData,
    ContextData,
    ObjectIdentity,
    ObjectType,
    OctetString,
    SnmpEngine,
    UdpTransportTarget,
    set_cmd,
)

from backend import config as app_cfg
from backend.main import create_app
from backend.models.device import CreateDeviceRequest, SnmpV3User
from backend.models.trap import CustomTrapRequest, TrapDestination, TrapSendRequest
from backend.snmp.oid_store import OidStore
from backend.snmp.types import to_pysnmp_value


def _free_udp_port() -> int:
    with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


def _seed_app_dirs(tmp_path: Path, dev_port: int) -> tuple[Path, Path, Path]:
    cfg_dir = tmp_path / "config"
    cfg_dir.mkdir(parents=True, exist_ok=True)
    prof_dir = tmp_path / "profiles"
    shutil.copytree(Path(__file__).resolve().parent.parent / "profiles", prof_dir)
    dist_dir = tmp_path / "dist"
    dist_dir.mkdir(parents=True, exist_ok=True)
    (dist_dir / "index.html").write_text("<html><body>SPA</body></html>", encoding="utf-8")

    (cfg_dir / "devices.yaml").write_text(
        f"""
devices:
  - id: sec-rtr
    name: Security Test Router
    profile: cisco_router
    bind_ip: "127.0.0.1"
    display_ip: "127.0.0.1"
    port: {dev_port}
    auto_start: true
    snmp_v2:
      enabled: true
      read_community: public
      write_community: private
    snmp_v3_users:
      - username: snmpadmin
        auth_protocol: SHA
        auth_key: "AuthPass123!"
        priv_protocol: AES128
        priv_key: "PrivPass123!"
        writable: true
""",
        encoding="utf-8",
    )
    (cfg_dir / "trap_destinations.yaml").write_text("destinations: []\n", encoding="utf-8")
    return cfg_dir, prof_dir, dist_dir


def test_spa_path_traversal_blocked(tmp_path, monkeypatch):
    dev_port = _free_udp_port()
    cfg_dir, prof_dir, dist_dir = _seed_app_dirs(tmp_path, dev_port)
    monkeypatch.setattr(app_cfg, "FRONTEND_DIST_DIR", dist_dir)

    app = create_app(
        profiles_dir=prof_dir,
        config_dir=cfg_dir,
        enable_trap_receiver=False,
        admin_token="secret-token",
    )
    with TestClient(app) as client:
        # Normal SPA root works
        ok = client.get("/")
        assert ok.status_code == 200
        assert "SPA" in ok.text

        # Traversal attempts must never leak config/devices.yaml or files outside dist_dir
        for bad_path in (
            "/..%2Fconfig/devices.yaml",
            "/..%2F..%2Fetc/passwd",
            "/..\\config\\devices.yaml",
            "/%2e%2e/config/devices.yaml",
        ):
            resp = client.get(bad_path)
            assert resp.status_code == 404, f"Expected 404 for {bad_path}, got {resp.status_code}"
            assert "AuthPass123!" not in resp.text


def test_counter64_precision_and_oid_coercion_validation():
    # Counter64 above 2^53 must preserve exact low bits (no int(float(...)) rounding)
    exact = 2**60 + 12345
    assert int(to_pysnmp_value("Counter64", exact)) == exact
    assert int(to_pysnmp_value("Counter64", str(exact))) == exact

    # Invalid integer strings & booleans must raise ValueError
    with pytest.raises(ValueError):
        to_pysnmp_value("Integer32", "not-an-int")
    with pytest.raises(ValueError):
        to_pysnmp_value("Integer32", True)
    with pytest.raises(ValueError):
        to_pysnmp_value("Integer32", 2**32)

    store = OidStore()
    store.upsert("1.3.6.1.2.1.1.1.0", "ok", value_type="OctetString")
    with pytest.raises(ValueError):
        store.upsert("1.3.6.1.2.1.1.99.0", "not-an-int", value_type="Integer32")
    assert store.get_entry("1.3.6.1.2.1.1.99.0") is None


def test_short_v3_key_rejected_and_agent_stays_alive(tmp_path):
    dev_port = _free_udp_port()
    cfg_dir, prof_dir, _ = _seed_app_dirs(tmp_path, dev_port)
    app = create_app(profiles_dir=prof_dir, config_dir=cfg_dir, enable_trap_receiver=False)

    with TestClient(app) as client:
        resp = client.put(
            "/api/devices/sec-rtr/credentials",
            json={
                "snmp_v3_users": [
                    {
                        "username": "snmpadmin",
                        "auth_protocol": "SHA",
                        "auth_key": "short",
                        "priv_protocol": "AES128",
                        "priv_key": "PrivPass123!",
                        "writable": True,
                    }
                ]
            },
        )
        assert resp.status_code == 422

        # Agent must still be running and answering SNMPv3 polls
        poll = client.post(
            "/api/devices/sec-rtr/poll",
            json={"operation": "GET", "oid": "1.3.6.1.2.1.1.5.0", "version": "v3"},
        )
        assert poll.status_code == 200
        assert poll.json()["ok"] is True


def test_public_trap_models_strip_resolved_destinations():
    assert "resolved_destinations" not in TrapSendRequest.model_fields
    assert "resolved_destinations" not in CustomTrapRequest.model_fields

    # Internal trap forwarding route must reject calls in standalone mode
    app = create_app(enable_trap_receiver=False, sim_mode="standalone")
    with TestClient(app) as client:
        resp = client.post(
            "/api/traps/internal/send",
            json={
                "device_id": "any",
                "template_id": "any",
                "resolved_destinations": [
                    TrapDestination(id="ssrf", name="SSRF", host="127.0.0.1", port=9999).model_dump()
                ],
            },
        )
        assert resp.status_code == 403


def test_invalid_oid_upsert_returns_400_without_poisoning_store(tmp_path):
    dev_port = _free_udp_port()
    cfg_dir, prof_dir, _ = _seed_app_dirs(tmp_path, dev_port)
    app = create_app(profiles_dir=prof_dir, config_dir=cfg_dir, enable_trap_receiver=False)

    with TestClient(app) as client:
        bad = client.put(
            "/api/devices/sec-rtr/oids",
            json={
                "oid": "1.3.6.1.4.1.99999.9.1.0",
                "type": "Integer32",
                "value": "not-an-int",
            },
        )
        assert bad.status_code == 400

        # Ensure invalid OID was NOT persisted into the live store
        oids = client.get("/api/devices/sec-rtr/oids").json()
        assert not any(o["oid"] == "1.3.6.1.4.1.99999.9.1.0" for o in oids)


@pytest.mark.asyncio
async def test_multi_varbind_set_is_atomic(tmp_path):
    from backend.simulation.manager import SimulatorManager
    from backend.simulation.profile_loader import load_all_profiles

    port = _free_udp_port()
    mgr = SimulatorManager(enable_trap_receiver=False)
    mgr.profiles = load_all_profiles(mgr.profiles_dir)
    try:
        await mgr.create_device(
            CreateDeviceRequest(
                id="atomic-set-rtr",
                name="Atomic SET Router",
                profile="cisco_router",
                port=port,
                bind_ip="127.0.0.1",
                auto_start=True,
                snmp_v3_users=[SnmpV3User()],
            ),
            persist=False,
        )
        store = mgr.local_devices["atomic-set-rtr"].store
        original_location = store.get_entry("1.3.6.1.2.1.1.6.0").value

        eng = SnmpEngine()
        try:
            target = await UdpTransportTarget.create(("127.0.0.1", port), timeout=1.5, retries=0)
            # First varbind is writable (sysLocation), second is read-only (sysDescr)
            err_ind, err_stat, _, _ = await set_cmd(
                eng,
                CommunityData("private", mpModel=1),
                target,
                ContextData(),
                ObjectType(ObjectIdentity("1.3.6.1.2.1.1.6.0"), OctetString("SHOULD-ROLLBACK")),
                ObjectType(ObjectIdentity("1.3.6.1.2.1.1.1.0"), OctetString("READ-ONLY-FAIL")),
            )
            assert not err_ind
            assert err_stat
            # sysLocation MUST remain unchanged due to two-phase SET validation
            assert store.get_entry("1.3.6.1.2.1.1.6.0").value == original_location
        finally:
            eng.close_dispatcher()
    finally:
        await mgr.shutdown()


def test_cors_origin_validation():
    assert app_cfg.validate_cors_origins(["http://localhost:8080", "https://nms.example.com/"]) == [
        "http://localhost:8080",
        "https://nms.example.com",
    ]
    assert app_cfg.validate_cors_origins(["*"]) == ["*"]
    with pytest.raises(ValueError):
        app_cfg.validate_cors_origins(["ftp://evil.example.com"])
    with pytest.raises(ValueError):
        app_cfg.validate_cors_origins(["not-a-url"])


def test_ws_subprotocol_token_auth(tmp_path):
    dev_port = _free_udp_port()
    cfg_dir, prof_dir, _ = _seed_app_dirs(tmp_path, dev_port)
    app = create_app(
        profiles_dir=prof_dir,
        config_dir=cfg_dir,
        enable_trap_receiver=False,
        admin_token="subproto-secret",
    )
    with TestClient(app) as client:
        with client.websocket_connect(
            "/ws", subprotocols=["netsim-token.subproto-secret"]
        ) as ws:
            msg = ws.receive_json()
            assert msg["type"] == "telemetry"
