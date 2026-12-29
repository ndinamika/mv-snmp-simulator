"""Integration tests for control-plane security, persistence/validation, hub parity, and trap key rotation."""

from __future__ import annotations

import asyncio
import shutil
import socket
from pathlib import Path

import httpx
import pytest
import yaml
from fastapi.testclient import TestClient
from httpx import ASGITransport, AsyncClient
from starlette.websockets import WebSocketDisconnect

from backend.logging_config import setup_logging
from backend.main import create_app
from backend.models.device import SECRET_MASK


def _free_udp_port() -> int:
    with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


def _seed_isolated_dirs(tmp_path: Path, device_port: int, rx_port: int) -> tuple[Path, Path]:
    cfg_dir = tmp_path / "config"
    cfg_dir.mkdir(parents=True, exist_ok=True)
    prof_dir = tmp_path / "profiles"
    shutil.copytree(Path(__file__).resolve().parent.parent / "profiles", prof_dir)

    (cfg_dir / "devices.yaml").write_text(
        f"""
devices:
  - id: rtr-01
    name: Router 01
    profile: cisco_router
    bind_ip: "127.0.0.1"
    display_ip: "127.0.0.1"
    port: {device_port}
    auto_start: true
    snmp_v2:
      enabled: true
      read_community: public
      write_community: supersecret-rw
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
    (cfg_dir / "trap_destinations.yaml").write_text(
        f"""
destinations:
  - id: local-v3
    name: Local V3 RX
    host: "127.0.0.1"
    port: {rx_port}
    enabled: true
    version: v3
    pdu_type: trap
    v3_username: snmpadmin
    v3_auth_protocol: SHA
    v3_auth_key: "AuthPass123!"
    v3_priv_protocol: AES128
    v3_priv_key: "PrivPass123!"
""",
        encoding="utf-8",
    )
    return cfg_dir, prof_dir


def test_control_plane_auth_cors_and_ws_rejection(tmp_path):
    dev_port = _free_udp_port()
    rx_port = _free_udp_port()
    cfg_dir, prof_dir = _seed_isolated_dirs(tmp_path, dev_port, rx_port)

    app = create_app(
        profiles_dir=prof_dir,
        config_dir=cfg_dir,
        enable_trap_receiver=False,
        admin_token="top-secret-token",
        cors_origins=["http://localhost:8080"],
    )

    with TestClient(app) as client:
        # /api/health and /api/auth/status remain accessible without token
        h = client.get("/api/health")
        assert h.status_code == 200

        st_unauth = client.get("/api/auth/status")
        assert st_unauth.status_code == 200
        assert st_unauth.json() == {"auth_required": True, "authenticated": False}

        # Protected API fails with 401 when unauthenticated or wrong token
        assert client.get("/api/devices").status_code == 401
        assert client.get("/api/devices", headers={"X-API-Key": "wrong"}).status_code == 401

        # Valid X-API-Key and Bearer token succeed
        auth_headers = {"X-API-Key": "top-secret-token"}
        st_auth = client.get("/api/auth/status", headers=auth_headers)
        assert st_auth.json() == {"auth_required": True, "authenticated": True}

        devs_resp = client.get("/api/devices", headers={"Authorization": "Bearer top-secret-token"})
        assert devs_resp.status_code == 200
        devs = devs_resp.json()
        assert len(devs) == 1
        # Secrets must be redacted in API responses
        assert devs[0]["snmp_v2"]["write_community"] == SECRET_MASK
        assert devs[0]["snmp_v3_users"][0]["auth_key"] == SECRET_MASK
        assert devs[0]["snmp_v3_users"][0]["priv_key"] == SECRET_MASK

        # Trap destinations also redact v3 secrets
        dests = client.get("/api/traps/destinations", headers=auth_headers).json()
        assert dests[0]["v3_auth_key"] == SECRET_MASK
        assert dests[0]["v3_priv_key"] == SECRET_MASK

        # CORS allows configured origin and omits untrusted origins
        ok_cors = client.options(
            "/api/devices",
            headers={
                "Origin": "http://localhost:8080",
                "Access-Control-Request-Method": "GET",
            },
        )
        assert ok_cors.headers.get("access-control-allow-origin") == "http://localhost:8080"

        bad_cors = client.options(
            "/api/devices",
            headers={
                "Origin": "https://evil.example.com",
                "Access-Control-Request-Method": "GET",
            },
        )
        assert "access-control-allow-origin" not in bad_cors.headers

        # WebSocket rejects missing/bad token with 4401 and accepts valid ?token=
        with pytest.raises(WebSocketDisconnect) as exc_info:
            with client.websocket_connect("/ws"):
                pass
        assert exc_info.value.code == 4401

        with client.websocket_connect("/ws?token=top-secret-token") as ws:
            msg = ws.receive_json()
            assert msg["type"] == "telemetry"
            assert msg["data"][0]["snmp_v3_users"][0]["auth_key"] == SECRET_MASK


@pytest.mark.asyncio
async def test_persistence_validation_device_update_and_profile_crud(tmp_path):
    dev_port = _free_udp_port()
    new_port = _free_udp_port()
    rx_port = _free_udp_port()
    cfg_dir, prof_dir = _seed_isolated_dirs(tmp_path, dev_port, rx_port)

    app = create_app(
        profiles_dir=prof_dir,
        config_dir=cfg_dir,
        enable_trap_receiver=False,
    )

    async with app.router.lifespan_context(app):
        async with AsyncClient(
            transport=ASGITransport(app=app), base_url="http://testserver"
        ) as client:
            # 1. Invalid hex EngineID is rejected AND leaves the running agent alive
            bad_eng = await client.put(
                "/api/devices/rtr-01/credentials",
                json={"engine_id": "not-valid-hex!"},
            )
            assert bad_eng.status_code == 422

            poll_still_ok = await client.post(
                "/api/devices/rtr-01/poll",
                json={"operation": "GET", "oid": "1.3.6.1.2.1.1.5.0", "version": "v3"},
            )
            assert poll_still_ok.json()["ok"] is True

            # 2. Updating EngineID with masked keys preserves existing SNMPv3 keys & persists EngineID
            custom_eid = "80001f8804deadbeef01"
            ok_cred = await client.put(
                "/api/devices/rtr-01/credentials",
                json={
                    "engine_id": custom_eid,
                    "snmp_v2": {
                        "enabled": True,
                        "read_community": "public",
                        "write_community": SECRET_MASK,
                    },
                    "snmp_v3_users": [
                        {
                            "username": "snmpadmin",
                            "auth_protocol": "SHA",
                            "auth_key": SECRET_MASK,
                            "priv_protocol": "AES128",
                            "priv_key": SECRET_MASK,
                            "writable": True,
                        }
                    ],
                },
            )
            assert ok_cred.status_code == 200
            assert ok_cred.json()["engine_id"] == custom_eid

            saved_yaml = yaml.safe_load((cfg_dir / "devices.local.yaml").read_text(encoding="utf-8"))
            saved_dev = saved_yaml["devices"][0]
            assert saved_dev["engine_id"] == custom_eid
            assert saved_dev["snmp_v2"]["write_community"] == "supersecret-rw"
            assert saved_dev["snmp_v3_users"][0]["auth_key"] == "AuthPass123!"
            # Tracked default devices.yaml must not be overwritten by runtime edits
            default_yaml = yaml.safe_load((cfg_dir / "devices.yaml").read_text(encoding="utf-8"))
            assert default_yaml["devices"][0].get("engine_id") != custom_eid

            # Live v3 poll still works with preserved credentials
            poll_v3 = await client.post(
                "/api/devices/rtr-01/poll",
                json={"operation": "GET", "oid": "1.3.6.1.2.1.1.5.0", "version": "v3"},
            )
            assert poll_v3.json()["ok"] is True

            # 3. Duplicate UDP port on create fails with 409 and leaves NO zombie device
            dup_resp = await client.post(
                "/api/devices",
                json={
                    "id": "zombie-rtr",
                    "name": "Zombie",
                    "profile": "cisco_router",
                    "bind_ip": "127.0.0.1",
                    "port": dev_port,
                    "auto_start": True,
                },
            )
            assert dup_resp.status_code == 409
            all_ids = {d["id"] for d in (await client.get("/api/devices")).json()}
            assert "zombie-rtr" not in all_ids

            # 4. In-place device edit (name + UDP port) rebinds cleanly
            patch_resp = await client.patch(
                "/api/devices/rtr-01",
                json={"name": "Router 01 Renamed", "port": new_port, "auto_start": True},
            )
            assert patch_resp.status_code == 200
            assert patch_resp.json()["name"] == "Router 01 Renamed"
            assert patch_resp.json()["port"] == new_port
            poll_new_port = await client.post(
                "/api/devices/rtr-01/poll",
                json={"operation": "GET", "oid": "1.3.6.1.2.1.1.5.0", "version": "v2c"},
            )
            assert poll_new_port.json()["ok"] is True
            assert poll_new_port.json()["target"] == f"127.0.0.1:{new_port}"

            # 5. Invalid profile YAML is rejected BEFORE touching disk
            orig_router_yaml = (prof_dir / "cisco_router.yaml").read_text(encoding="utf-8")
            bad_prof = await client.put(
                "/api/profiles/cisco_router",
                json={
                    "yaml_content": "metadata:\n  profile: cisco_router\noids:\n  - oid: 'not.a.valid.oid'\n    value: 'x'\n"
                },
            )
            assert bad_prof.status_code == 400
            assert (prof_dir / "cisco_router.yaml").read_text(encoding="utf-8") == orig_router_yaml

            # 6. Create custom profile, hot-reload, refuse delete while in use, delete when unused
            custom_yaml = """metadata:
  profile: lab_custom
  vendor: LabVendor
  device_type: Appliance
  platform: Lab Appliance 1000
  default_port: 1199
  sys_object_id: "1.3.6.1.4.1.99999.1"
oids:
  - oid: "1.3.6.1.2.1.1.1.0"
    name: sysDescr.0
    type: OctetString
    value: "Lab Appliance v1"
  - oid: "1.3.6.1.2.1.1.5.0"
    name: sysName.0
    type: OctetString
    value: "lab-01"
"""
            create_prof = await client.put(
                "/api/profiles/lab_custom",
                json={"yaml_content": custom_yaml, "reload_devices": False},
            )
            assert create_prof.status_code == 200
            assert (prof_dir / "lab_custom.yaml").exists()

            # Deleting an in-use profile is refused
            in_use_del = await client.delete("/api/profiles/cisco_router")
            assert in_use_del.status_code == 400

            # Deleting unused custom profile succeeds
            unused_del = await client.delete("/api/profiles/lab_custom")
            assert unused_del.status_code == 200
            assert not (prof_dir / "lab_custom.yaml").exists()

    # 7. Restarting app from the persisted config restores custom EngineID & renamed device/port
    app2 = create_app(
        profiles_dir=prof_dir,
        config_dir=cfg_dir,
        enable_trap_receiver=False,
    )
    async with app2.router.lifespan_context(app2):
        async with AsyncClient(
            transport=ASGITransport(app=app2), base_url="http://testserver"
        ) as client2:
            det = (await client2.get("/api/devices/rtr-01")).json()
            assert det["engine_id"] == "80001f8804deadbeef01"
            assert det["name"] == "Router 01 Renamed"
            assert det["port"] == new_port


@pytest.mark.asyncio
async def test_trap_receiver_live_v3_key_rotation(tmp_path):
    dev_port = _free_udp_port()
    rx_port = _free_udp_port()
    cfg_dir, prof_dir = _seed_isolated_dirs(tmp_path, dev_port, rx_port)

    app = create_app(
        profiles_dir=prof_dir,
        config_dir=cfg_dir,
        enable_trap_receiver=True,
        trap_receiver_port=rx_port,
    )

    async with app.router.lifespan_context(app):
        async with AsyncClient(
            transport=ASGITransport(app=app), base_url="http://testserver"
        ) as client:
            # Rotate SNMPv3 keys on both device and trap destination to brand-new passphrases
            cred_resp = await client.put(
                "/api/devices/rtr-01/credentials",
                json={
                    "snmp_v3_users": [
                        {
                            "username": "snmpadmin",
                            "auth_protocol": "SHA256",
                            "auth_key": "RotatedAuthKey99!",
                            "priv_protocol": "AES128",
                            "priv_key": "RotatedPrivKey99!",
                            "writable": True,
                        }
                    ]
                },
            )
            assert cred_resp.status_code == 200

            dest_resp = await client.put(
                "/api/traps/destinations",
                json={
                    "id": "local-v3",
                    "name": "Local V3 RX",
                    "host": "127.0.0.1",
                    "port": rx_port,
                    "enabled": True,
                    "version": "v3",
                    "pdu_type": "trap",
                    "v3_username": "snmpadmin",
                    "v3_auth_protocol": "SHA256",
                    "v3_auth_key": "RotatedAuthKey99!",
                    "v3_priv_protocol": "AES128",
                    "v3_priv_key": "RotatedPrivKey99!",
                },
            )
            assert dest_resp.status_code == 200

            # Send a real SNMPv3 trap using the rotated keys -> built-in receiver MUST decode it
            send_resp = await client.post(
                "/api/traps/send/custom",
                json={
                    "device_id": "rtr-01",
                    "trap_oid": "1.3.6.1.4.1.99999.0.77",
                    "varbinds": [
                        {
                            "oid": "1.3.6.1.4.1.99999.1.1",
                            "name": "msg",
                            "type": "OctetString",
                            "value": "Post-rotation v3 trap",
                        }
                    ],
                },
            )
            assert send_resp.status_code == 200
            assert send_resp.json()[0]["status"] == "sent"

            await asyncio.sleep(0.35)
            logs = (await client.get("/api/traps/logs?direction=inbound")).json()
            assert any(
                t["trap_oid"] == "1.3.6.1.4.1.99999.0.77" and t["status"] == "received"
                for t in logs
            ), f"Expected rotated v3 trap to be received cleanly, got: {logs}"


class _MultiHostAsgiTransport(httpx.AsyncBaseTransport):
    """Routes http://<host>:<port> requests to distinct in-memory ASGI apps or simulates connection errors."""

    def __init__(self, host_apps: dict[str, ASGITransport]) -> None:
        self._host_apps = host_apps

    async def handle_async_request(self, request: httpx.Request) -> httpx.Response:
        origin = f"{request.url.scheme}://{request.url.host}:{request.url.port}"
        transport = self._host_apps.get(origin)
        if transport is None:
            raise httpx.ConnectError(f"Simulated unreachable agent at {origin}")
        return await transport.handle_async_request(request)


@pytest.mark.asyncio
async def test_docker_hub_and_agent_mode_parity(tmp_path):
    setup_logging(log_dir=tmp_path / "logs", level="INFO", log_to_file=True, force=True)
    dev_port = _free_udp_port()
    rx_port = _free_udp_port()
    cfg_dir, prof_dir = _seed_isolated_dirs(tmp_path, dev_port, rx_port)

    # Add a second sibling device to devices.yaml so we verify agent mode preserves siblings on save
    existing_cfg = yaml.safe_load((cfg_dir / "devices.yaml").read_text(encoding="utf-8"))
    existing_cfg["devices"][0]["docker_port"] = dev_port
    existing_cfg["devices"].append(
        {
            "id": "sibling-fw",
            "name": "Sibling Firewall",
            "profile": "cisco_firewall",
            "bind_ip": "127.0.0.1",
            "display_ip": "127.0.0.1",
            "port": _free_udp_port(),
            "auto_start": True,
        }
    )
    (cfg_dir / "devices.yaml").write_text(
        yaml.safe_dump(existing_cfg, sort_keys=False), encoding="utf-8"
    )

    agent_app = create_app(
        profiles_dir=prof_dir,
        config_dir=cfg_dir,
        sim_mode="agent",
        enable_trap_receiver=False,
        agent_token="shared-internal-secret",
        agent_device_id="rtr-01",
    )

    hub_transport = _MultiHostAsgiTransport(
        {"http://agent-rtr:9000": ASGITransport(app=agent_app)}
    )
    hub_app = create_app(
        profiles_dir=prof_dir,
        config_dir=cfg_dir,
        sim_mode="hub",
        enable_trap_receiver=True,
        trap_receiver_port=rx_port,
        admin_token="hub-admin-secret",
        agent_token="shared-internal-secret",
        hub_agents=["http://agent-rtr:9000", "http://agent-down:9000"],
        hub_transport=hub_transport,
    )

    hub_headers = {"X-API-Key": "hub-admin-secret"}
    async with agent_app.router.lifespan_context(agent_app):
        async with hub_app.router.lifespan_context(hub_app):
            async with AsyncClient(
                transport=ASGITransport(app=hub_app), base_url="http://hubserver"
            ) as hub_client:
                # 1. Health reports degraded with per-agent status
                health = (await hub_client.get("/api/health")).json()
                assert health["mode"] == "hub"
                assert health["status"] == "degraded"
                assert len(health["agents"]) == 2
                assert any(a["reachable"] is True for a in health["agents"])
                assert any(a["reachable"] is False for a in health["agents"])

                # 2. list_devices surfaces both reachable agent and unreachable placeholder
                devs = (await hub_client.get("/api/devices", headers=hub_headers)).json()
                by_id = {d["id"]: d for d in devs}
                assert "rtr-01" in by_id and by_id["rtr-01"]["reachable"] is True
                assert any(d["reachable"] is False for d in devs)

                # 3. Sending a custom trap via hub proxies to agent and arrives at hub's trap receiver
                send = await hub_client.post(
                    "/api/traps/send/custom",
                    headers=hub_headers,
                    json={
                        "device_id": "rtr-01",
                        "trap_oid": "1.3.6.1.4.1.99999.0.88",
                        "varbinds": [],
                    },
                )
                assert send.status_code == 200
                assert send.json()[0]["status"] == "sent"
                await asyncio.sleep(0.3)
                inbound = (
                    await hub_client.get("/api/traps/logs?direction=inbound", headers=hub_headers)
                ).json()
                assert any(t["trap_oid"] == "1.3.6.1.4.1.99999.0.88" for t in inbound)

                # 4. Self-poll via hub records poll event on agent AND hub aggregates it via /api/devices/logs/polls
                poll = await hub_client.post(
                    "/api/devices/rtr-01/poll",
                    headers=hub_headers,
                    json={"operation": "GET", "oid": "1.3.6.1.2.1.1.5.0", "version": "v2c"},
                )
                assert poll.status_code == 200
                assert poll.json()["ok"] is True

                polls = (
                    await hub_client.get("/api/devices/logs/polls", headers=hub_headers)
                ).json()
                assert any(p["device_id"] == "rtr-01" for p in polls)

                # 5. Remote agent log tail via hub
                log_tail = await hub_client.get(
                    "/api/logs/tail?file=simulator&lines=20&agent=rtr-01",
                    headers=hub_headers,
                )
                assert log_tail.status_code == 200
                assert isinstance(log_tail.json()["lines"], list)

                # 6. Credential update via hub persists to devices.local.yaml without clobbering sibling-fw
                upd_cred = await hub_client.put(
                    "/api/devices/rtr-01/credentials",
                    headers=hub_headers,
                    json={"engine_id": "80001f8804cafe0001"},
                )
                assert upd_cred.status_code == 200
                persisted = yaml.safe_load((cfg_dir / "devices.local.yaml").read_text(encoding="utf-8"))
                persisted_by_id = {d["id"]: d for d in persisted["devices"]}
                assert persisted_by_id["rtr-01"]["engine_id"] == "80001f8804cafe0001"
                assert "sibling-fw" in persisted_by_id

                # 7. Endpoint (bind_ip/port) PATCH is rejected in Docker agent mode, while metadata PATCH persists
                bad_port_patch = await hub_client.patch(
                    "/api/devices/rtr-01",
                    headers=hub_headers,
                    json={"port": dev_port + 5},
                )
                assert bad_port_patch.status_code == 400
                assert "docker-compose" in bad_port_patch.json()["detail"].lower()

                bad_bind_patch = await hub_client.patch(
                    "/api/devices/rtr-01",
                    headers=hub_headers,
                    json={"bind_ip": "127.0.0.1"},
                )
                assert bad_bind_patch.status_code == 400

                ok_meta_patch = await hub_client.patch(
                    "/api/devices/rtr-01",
                    headers=hub_headers,
                    json={"name": "Router 01 Docker", "display_ip": "172.28.0.11"},
                )
                assert ok_meta_patch.status_code == 200
                assert ok_meta_patch.json()["name"] == "Router 01 Docker"
                persisted_meta = yaml.safe_load((cfg_dir / "devices.local.yaml").read_text(encoding="utf-8"))
                rtr_saved = next(d for d in persisted_meta["devices"] if d["id"] == "rtr-01")
                assert rtr_saved["name"] == "Router 01 Docker"
                assert rtr_saved["display_ip"] == "172.28.0.11"
                assert rtr_saved["docker_port"] == dev_port

                # 8. Dynamic create/delete in hub mode returns clear 400
                bad_create = await hub_client.post(
                    "/api/devices",
                    headers=hub_headers,
                    json={"id": "new-one", "name": "New", "profile": "cisco_router", "port": 1199},
                )
                assert bad_create.status_code == 400
                assert "docker-compose" in bad_create.json()["detail"].lower()


def _concurrent_agent_save_worker(
    cfg_dir_str: str,
    prof_dir_str: str,
    device_id: str,
    iterations: int,
    final_engine_id: str,
) -> None:
    """Child process simulating a separate Docker agent container writing to shared devices.yaml."""
    from pathlib import Path as _Path

    from backend.simulation.manager import SimulatorManager
    from backend.simulation.profile_loader import load_all_profiles

    cfg_dir = _Path(cfg_dir_str)
    prof_dir = _Path(prof_dir_str)
    mgr = SimulatorManager(
        profiles_dir=prof_dir,
        config_dir=cfg_dir,
        sim_mode="agent",
        enable_trap_receiver=False,
        agent_device_id=device_id,
    )
    mgr.profiles = load_all_profiles(prof_dir)
    asyncio.run(mgr._load_configured_devices())
    dev = mgr.local_devices[device_id]
    try:
        for i in range(iterations):
            dev.name = f"{device_id}-iter-{i}"
            dev.agent.engine_id = final_engine_id if i == iterations - 1 else f"80001f88040000{i:04x}"
            mgr._save_devices_config()
    finally:
        asyncio.run(mgr.shutdown())


def test_concurrent_agent_processes_preserve_sibling_updates(tmp_path):
    """Two separate agent processes concurrently updating shared devices.yaml must never lose sibling writes."""
    import multiprocessing

    p1 = _free_udp_port()
    p2 = _free_udp_port()
    rx_port = _free_udp_port()
    cfg_dir, prof_dir = _seed_isolated_dirs(tmp_path, p1, rx_port)

    existing_cfg = yaml.safe_load((cfg_dir / "devices.yaml").read_text(encoding="utf-8"))
    existing_cfg["devices"][0]["docker_port"] = p1
    existing_cfg["devices"][0]["auto_start"] = False
    existing_cfg["devices"].append(
        {
            "id": "sibling-fw",
            "name": "Sibling Firewall",
            "profile": "cisco_firewall",
            "bind_ip": "127.0.0.1",
            "display_ip": "127.0.0.1",
            "port": p2,
            "docker_port": p2,
            "auto_start": False,
        }
    )
    (cfg_dir / "devices.yaml").write_text(
        yaml.safe_dump(existing_cfg, sort_keys=False), encoding="utf-8"
    )

    ctx = multiprocessing.get_context("spawn")
    proc1 = ctx.Process(
        target=_concurrent_agent_save_worker,
        args=(str(cfg_dir), str(prof_dir), "rtr-01", 12, "80001f8804aaaa0001"),
    )
    proc2 = ctx.Process(
        target=_concurrent_agent_save_worker,
        args=(str(cfg_dir), str(prof_dir), "sibling-fw", 12, "80001f8804bbbb0002"),
    )
    proc1.start()
    proc2.start()
    proc1.join(timeout=30)
    proc2.join(timeout=30)

    assert proc1.exitcode == 0, f"Worker 1 failed with exitcode {proc1.exitcode}"
    assert proc2.exitcode == 0, f"Worker 2 failed with exitcode {proc2.exitcode}"

    final_cfg = yaml.safe_load((cfg_dir / "devices.local.yaml").read_text(encoding="utf-8"))
    by_id = {d["id"]: d for d in final_cfg["devices"]}
    assert set(by_id.keys()) == {"rtr-01", "sibling-fw"}
    assert by_id["rtr-01"]["name"] == "rtr-01-iter-11"
    assert by_id["rtr-01"]["engine_id"] == "80001f8804aaaa0001"
    assert by_id["sibling-fw"]["name"] == "sibling-fw-iter-11"
    assert by_id["sibling-fw"]["engine_id"] == "80001f8804bbbb0002"


def _concurrent_trap_dest_worker(
    cfg_dir_str: str,
    prof_dir_str: str,
    dest_id: str,
    iterations: int,
) -> None:
    """Child process concurrently upserting its own trap destination in shared trap_destinations.yaml."""
    from pathlib import Path as _Path

    from backend.models.trap import TrapDestination
    from backend.simulation.manager import SimulatorManager

    mgr = SimulatorManager(
        profiles_dir=_Path(prof_dir_str),
        config_dir=_Path(cfg_dir_str),
        sim_mode="agent",
        enable_trap_receiver=False,
    )
    mgr._load_trap_destinations()
    for i in range(iterations):
        mgr.upsert_destination(
            TrapDestination(
                id=dest_id,
                name=f"{dest_id}-iter-{i}",
                host="127.0.0.1",
                port=1160 + i,
                enabled=True,
                version="v2c",
                pdu_type="trap",
                community="public",
            )
        )


def test_concurrent_processes_preserve_sibling_trap_destinations(tmp_path):
    """Two processes starting from the same trap_destinations.yaml must not lose each other's writes."""
    import multiprocessing

    dev_port = _free_udp_port()
    rx_port = _free_udp_port()
    cfg_dir, prof_dir = _seed_isolated_dirs(tmp_path, dev_port, rx_port)

    ctx = multiprocessing.get_context("spawn")
    proc1 = ctx.Process(
        target=_concurrent_trap_dest_worker,
        args=(str(cfg_dir), str(prof_dir), "nms-alpha", 12),
    )
    proc2 = ctx.Process(
        target=_concurrent_trap_dest_worker,
        args=(str(cfg_dir), str(prof_dir), "nms-beta", 12),
    )
    proc1.start()
    proc2.start()
    proc1.join(timeout=30)
    proc2.join(timeout=30)

    assert proc1.exitcode == 0, f"Trap worker 1 failed with exitcode {proc1.exitcode}"
    assert proc2.exitcode == 0, f"Trap worker 2 failed with exitcode {proc2.exitcode}"

    final_cfg = yaml.safe_load((cfg_dir / "trap_destinations.local.yaml").read_text(encoding="utf-8"))
    by_id = {d["id"]: d for d in final_cfg["destinations"]}
    assert {"local-v3", "nms-alpha", "nms-beta"}.issubset(by_id.keys())
    assert by_id["nms-alpha"]["name"] == "nms-alpha-iter-11"
    assert by_id["nms-alpha"]["port"] == 1171
    assert by_id["nms-beta"]["name"] == "nms-beta-iter-11"
    assert by_id["nms-beta"]["port"] == 1171
