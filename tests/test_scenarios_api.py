"""FastAPI REST API & fault scenario integration tests."""

import socket

import pytest
from httpx import ASGITransport, AsyncClient

from backend.main import create_app


def _free_udp_port() -> int:
    with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


@pytest.mark.asyncio
async def test_api_devices_scenarios_controls_and_recovery(tmp_path):
    # Write a minimal isolated config dir with dynamic free ports so tests never conflict
    cfg_dir = tmp_path / "config"
    cfg_dir.mkdir()
    p_cp = _free_udp_port()
    p_f5 = _free_udp_port()
    rx_port = _free_udp_port()

    (cfg_dir / "devices.yaml").write_text(
        f"""
devices:
  - id: cp-fw-01
    name: Check Point FW 01
    profile: checkpoint_firewall
    bind_ip: "127.0.0.1"
    display_ip: "127.0.0.1"
    port: {p_cp}
    auto_start: true
  - id: f5-lb-01
    name: F5 BIG-IP 01
    profile: f5_bigip
    bind_ip: "127.0.0.1"
    display_ip: "127.0.0.1"
    port: {p_f5}
    auto_start: true
""",
        encoding="utf-8",
    )
    (cfg_dir / "trap_destinations.yaml").write_text(
        f"""
destinations:
  - id: local-rx
    name: Local Test RX
    host: "127.0.0.1"
    port: {rx_port}
    enabled: true
    version: v2c
    community: public
""",
        encoding="utf-8",
    )

    app = create_app(
        config_dir=cfg_dir,
        enable_trap_receiver=True,
        trap_receiver_port=rx_port,
    )

    async with app.router.lifespan_context(app):
        async with AsyncClient(
            transport=ASGITransport(app=app), base_url="http://testserver"
        ) as client:
            # Health check
            h = await client.get("/api/health")
            assert h.status_code == 200
            assert h.json()["device_count"] == 2

            # List devices
            devs = (await client.get("/api/devices")).json()
            assert {d["id"] for d in devs} == {"cp-fw-01", "f5-lb-01"}

            # Verify scenarios include target OID metadata and trap OIDs
            scens = (await client.get("/api/devices/cp-fw-01/scenarios")).json()
            failover = next(s for s in scens if s["id"] == "clusterxl_failover")
            assert failover["trap_oid"] == "1.3.6.1.4.1.2620.1.2000.6.6"
            assert failover["recovery_trap_oid"] == "1.3.6.1.4.1.2620.1.2000.6.1"
            assert len(failover["actions"]) == 3
            assert failover["actions"][0]["oid"] == "1.3.6.1.4.1.2620.1.5.6.0"
            assert failover["actions"][0]["name"] == "haState.0"
            assert failover["actions"][0]["mib"] == "CHECKPOINT-MIB"
            assert failover["actions"][0]["value"] == "standby"

            # Trigger Check Point ClusterXL Failover scenario
            trig = await client.post(
                "/api/devices/cp-fw-01/scenarios/clusterxl_failover/trigger",
                json={"emit_trap": True},
            )
            assert trig.status_code == 200
            body = trig.json()
            assert body["active"] is True
            assert len(body["traps_sent"]) == 1
            assert body["traps_sent"][0]["trap_oid"] == "1.3.6.1.4.1.2620.1.2000.6.6"

            # Verify live SNMP GET over UDP reflects 'standby'
            poll = await client.post(
                "/api/devices/cp-fw-01/poll",
                json={
                    "operation": "GET",
                    "oid": "1.3.6.1.4.1.2620.1.5.6.0",
                    "version": "v2c",
                },
            )
            assert poll.status_code == 200
            assert poll.json()["ok"] is True
            assert poll.json()["results"][0]["value"] == "standby"

            # Recover scenario and verify haState returns to 'active'
            rec = await client.post(
                "/api/devices/cp-fw-01/scenarios/clusterxl_failover/recover",
                json={"emit_trap": True},
            )
            assert rec.status_code == 200
            assert rec.json()["active"] is False

            poll2 = await client.post(
                "/api/devices/cp-fw-01/poll",
                json={
                    "operation": "GET",
                    "oid": "1.3.6.1.4.1.2620.1.5.6.0",
                    "version": "v2c",
                },
            )
            assert poll2.json()["results"][0]["value"] == "active"

            # Manipulate F5 control slider & upsert custom OID
            ctrl = await client.post(
                "/api/devices/f5-lb-01/controls/f5_cpu",
                json={"value": 84, "pin": True},
            )
            assert ctrl.status_code == 200
            assert ctrl.json()["control_values"]["f5_cpu"] == 84

            upsert = await client.put(
                "/api/devices/f5-lb-01/oids",
                json={
                    "oid": "1.3.6.1.4.1.3375.2.99.1.0",
                    "name": "customBanner.0",
                    "type": "OctetString",
                    "value": "Hello-F5-Sim",
                },
            )
            assert upsert.status_code == 200
            poll_custom = await client.post(
                "/api/devices/f5-lb-01/poll",
                json={
                    "operation": "GET",
                    "oid": "1.3.6.1.4.1.3375.2.99.1.0",
                    "version": "v3",
                },
            )
            assert poll_custom.json()["ok"] is True
            assert poll_custom.json()["results"][0]["value"] == "Hello-F5-Sim"


@pytest.mark.asyncio
async def test_shared_port_auto_switch_and_port_mode(tmp_path):
    cfg_dir = tmp_path / "config"
    cfg_dir.mkdir()
    shared_port = _free_udp_port()
    base_multi_port = _free_udp_port()
    while base_multi_port > 60000:
        base_multi_port = _free_udp_port()

    # Both devices configured on the same bind_ip + port with auto_start: true
    (cfg_dir / "devices.yaml").write_text(
        f"""
devices:
  - id: rtr-01
    name: Router 01
    profile: cisco_router
    bind_ip: "127.0.0.1"
    display_ip: "127.0.0.1"
    port: {shared_port}
    auto_start: true
  - id: lb-01
    name: Load Balancer 01
    profile: f5_bigip
    bind_ip: "127.0.0.1"
    display_ip: "127.0.0.1"
    port: {shared_port}
    auto_start: true
""",
        encoding="utf-8",
    )

    app = create_app(config_dir=cfg_dir, enable_trap_receiver=False)

    async with app.router.lifespan_context(app):
        async with AsyncClient(
            transport=ASGITransport(app=app), base_url="http://testserver"
        ) as client:
            # First device starts, second loads cleanly in stopped state
            devs = {d["id"]: d for d in (await client.get("/api/devices")).json()}
            assert devs["rtr-01"]["running"] is True
            assert devs["lb-01"]["running"] is False

            # Poll confirms rtr-01 is answering on shared_port
            p1 = await client.post(
                "/api/devices/rtr-01/poll",
                json={"operation": "GET", "oid": "1.3.6.1.2.1.1.5.0", "version": "v2c"},
            )
            assert p1.status_code == 200
            assert p1.json()["results"][0]["value"] == "rtr-01.corp.local"

            # Starting lb-01 with auto_stop_conflicting=false returns 409 conflict
            conflict = await client.post(
                "/api/devices/lb-01/start?auto_stop_conflicting=false"
            )
            assert conflict.status_code == 409

            # Starting lb-01 (default auto_stop_conflicting=true) auto-stops rtr-01
            switched = await client.post("/api/devices/lb-01/start")
            assert switched.status_code == 200
            assert switched.json()["running"] is True

            devs2 = {d["id"]: d for d in (await client.get("/api/devices")).json()}
            assert devs2["rtr-01"]["running"] is False
            assert devs2["lb-01"]["running"] is True

            # Live SNMP GET on shared_port now returns lb-01 sysName
            p2 = await client.post(
                "/api/devices/lb-01/poll",
                json={"operation": "GET", "oid": "1.3.6.1.2.1.1.5.0", "version": "v2c"},
            )
            assert p2.status_code == 200
            assert p2.json()["results"][0]["value"] == "lb-01.corp.local"

            # Switch to multi_port mode: both devices get unique ports and start
            mp = await client.post(
                "/api/devices/port-mode",
                json={"mode": "multi_port", "base_port": base_multi_port},
            )
            assert mp.status_code == 200
            mp_devs = {d["id"]: d for d in mp.json()}
            assert mp_devs["rtr-01"]["running"] is True
            assert mp_devs["lb-01"]["running"] is True
            assert mp_devs["rtr-01"]["port"] != mp_devs["lb-01"]["port"]

            # Rollback test: occupy a UDP port and attempt single_161 switch onto it
            blocker = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
            try:
                blocker.bind(("127.0.0.1", 0))
                busy_port = blocker.getsockname()[1]
                fail_res = await client.post(
                    "/api/devices/port-mode",
                    json={
                        "mode": "single_161",
                        "active_device_id": "rtr-01",
                        "standard_port": busy_port,
                    },
                )
                assert fail_res.status_code == 409
            finally:
                blocker.close()

            # Both devices must still be running on their multi_port ports after rollback
            after_rb = {d["id"]: d for d in (await client.get("/api/devices")).json()}
            assert after_rb["rtr-01"]["running"] is True
            assert after_rb["lb-01"]["running"] is True
            assert after_rb["rtr-01"]["port"] == mp_devs["rtr-01"]["port"]
            assert after_rb["lb-01"]["port"] == mp_devs["lb-01"]["port"]

            # Switch cleanly back to single_161 on a free port with rtr-01 active
            sp_port = _free_udp_port()
            sp = await client.post(
                "/api/devices/port-mode",
                json={
                    "mode": "single_161",
                    "active_device_id": "rtr-01",
                    "standard_port": sp_port,
                },
            )
            assert sp.status_code == 200
            sp_devs = {d["id"]: d for d in sp.json()}
            assert sp_devs["rtr-01"]["port"] == sp_port
            assert sp_devs["lb-01"]["port"] == sp_port
            assert sp_devs["rtr-01"]["running"] is True
            assert sp_devs["lb-01"]["running"] is False


@pytest.mark.asyncio
async def test_cisco_wlc_aggregate_ap_health_metric(tmp_path):
    cfg_dir = tmp_path / "config"
    cfg_dir.mkdir()
    p_wlc = _free_udp_port()

    (cfg_dir / "devices.yaml").write_text(
        f"""
devices:
  - id: wlc-01
    name: Cisco WLC 01
    profile: cisco_wlc
    bind_ip: "127.0.0.1"
    display_ip: "127.0.0.1"
    port: {p_wlc}
    auto_start: true
""",
        encoding="utf-8",
    )
    (cfg_dir / "trap_destinations.yaml").write_text("destinations: []\n", encoding="utf-8")

    app = create_app(config_dir=cfg_dir, enable_trap_receiver=False)
    async with app.router.lifespan_context(app):
        async with AsyncClient(
            transport=ASGITransport(app=app), base_url="http://testserver"
        ) as client:
            detail = (await client.get("/api/devices/wlc-01")).json()
            metrics = detail["metrics"]
            assert "ap1_status" not in metrics
            assert metrics["ap_health"] == {
                "label": "AP Health",
                "raw": "5/5",
                "display": "5/5 Online",
            }

            # Triggering ap_disconnect sets AP-FL1-LOBBY status to 2 (disassociated)
            trig = await client.post(
                "/api/devices/wlc-01/scenarios/ap_disconnect/trigger",
                json={"emit_trap": False},
            )
            assert trig.status_code == 200

            after = (await client.get("/api/devices/wlc-01")).json()
            assert after["metrics"]["ap_health"]["display"] == "4/5 Online"

            # Recovering restores all 5 APs online
            rec = await client.post(
                "/api/devices/wlc-01/scenarios/ap_disconnect/recover",
                json={"emit_trap": False},
            )
            assert rec.status_code == 200

            restored = (await client.get("/api/devices/wlc-01")).json()
            assert restored["metrics"]["ap_health"]["display"] == "5/5 Online"
