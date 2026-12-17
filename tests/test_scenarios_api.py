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
