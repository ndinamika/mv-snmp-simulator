"""Integration tests for Network Chaos, Timed/Flapping Scenarios, and Threshold Traps."""

import asyncio
import socket

import pytest
from httpx import ASGITransport, AsyncClient

from backend.main import create_app


def _free_udp_port() -> int:
    with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


def _make_isolated_app(tmp_path):
    cfg_dir = tmp_path / "config"
    cfg_dir.mkdir()
    p_cp = _free_udp_port()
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
    return create_app(
        config_dir=cfg_dir,
        enable_trap_receiver=True,
        trap_receiver_port=rx_port,
    )


@pytest.mark.asyncio
async def test_network_chaos_latency_and_blackhole(tmp_path):
    app = _make_isolated_app(tmp_path)

    async with app.router.lifespan_context(app):
        async with AsyncClient(
            transport=ASGITransport(app=app), base_url="http://testserver"
        ) as client:
            # 1. Inject 250ms artificial latency
            upd = await client.put(
                "/api/devices/cp-fw-01/chaos",
                json={"latency_ms": 250, "jitter_ms": 0, "packet_loss_pct": 0.0, "blackhole": False},
            )
            assert upd.status_code == 200
            assert upd.json()["chaos"]["latency_ms"] == 250

            poll_delayed = await client.post(
                "/api/devices/cp-fw-01/poll",
                json={"operation": "GET", "oid": "1.3.6.1.2.1.1.5.0", "version": "v2c"},
            )
            assert poll_delayed.status_code == 200
            body = poll_delayed.json()
            assert body["ok"] is True
            assert body["duration_ms"] >= 200

            det = (await client.get("/api/devices/cp-fw-01")).json()
            assert det["chaos"]["delayed_packets"] >= 1

            # 2. Enable blackhole mode -> poll must time out and log CHAOS_DROP
            bh = await client.put(
                "/api/devices/cp-fw-01/chaos",
                json={"blackhole": True, "latency_ms": 0},
            )
            assert bh.status_code == 200
            assert bh.json()["chaos"]["blackhole"] is True

            poll_bh = await client.post(
                "/api/devices/cp-fw-01/poll",
                json={"operation": "GET", "oid": "1.3.6.1.2.1.1.5.0", "version": "v2c"},
            )
            assert poll_bh.status_code == 200
            assert poll_bh.json()["ok"] is False

            det2 = (await client.get("/api/devices/cp-fw-01")).json()
            assert det2["chaos"]["dropped_packets"] >= 1

            logs = (await client.get("/api/devices/logs/polls?device_id=cp-fw-01")).json()
            assert any(e["operation"] == "CHAOS_DROP" for e in logs)

            # 3. Disable blackhole -> polling immediately recovers
            clr = await client.put(
                "/api/devices/cp-fw-01/chaos",
                json={"blackhole": False, "latency_ms": 0, "packet_loss_pct": 0.0, "reset_counters": True},
            )
            assert clr.status_code == 200
            assert clr.json()["chaos"]["dropped_packets"] == 0

            poll_ok = await client.post(
                "/api/devices/cp-fw-01/poll",
                json={"operation": "GET", "oid": "1.3.6.1.2.1.1.5.0", "version": "v2c"},
            )
            assert poll_ok.json()["ok"] is True


@pytest.mark.asyncio
async def test_timed_auto_recovery_and_flapping_scenarios(tmp_path):
    app = _make_isolated_app(tmp_path)

    async with app.router.lifespan_context(app):
        async with AsyncClient(
            transport=ASGITransport(app=app), base_url="http://testserver"
        ) as client:
            # 1. Timed auto-recovery after 1 second
            trig = await client.post(
                "/api/devices/cp-fw-01/scenarios/clusterxl_failover/trigger",
                json={"emit_trap": True, "duration_sec": 1},
            )
            assert trig.status_code == 200
            assert trig.json()["active"] is True
            assert trig.json()["auto_recover_at"] is not None

            scens = (await client.get("/api/devices/cp-fw-01/scenarios")).json()
            failover = next(s for s in scens if s["id"] == "clusterxl_failover")
            assert failover["active"] is True
            assert failover["auto_recover_at"] is not None

            await asyncio.sleep(1.35)

            scens_after = (await client.get("/api/devices/cp-fw-01/scenarios")).json()
            failover_after = next(s for s in scens_after if s["id"] == "clusterxl_failover")
            assert failover_after["active"] is False
            assert failover_after["auto_recover_at"] is None

            poll = await client.post(
                "/api/devices/cp-fw-01/poll",
                json={"operation": "GET", "oid": "1.3.6.1.4.1.2620.1.5.6.0", "version": "v2c"},
            )
            assert poll.json()["results"][0]["value"] == "active"

            # 2. Flapping mode every 2 seconds
            flap = await client.post(
                "/api/devices/cp-fw-01/scenarios/clusterxl_failover/trigger",
                json={"emit_trap": True, "flap_interval_sec": 2},
            )
            assert flap.status_code == 200
            assert flap.json()["flapping"] is True

            await asyncio.sleep(2.35)

            scens_flap = (await client.get("/api/devices/cp-fw-01/scenarios")).json()
            f_state = next(s for s in scens_flap if s["id"] == "clusterxl_failover")
            assert f_state["flapping"] is True
            assert f_state["flap_count"] >= 1

            # Manual recover stops flapping cleanly
            stop = await client.post(
                "/api/devices/cp-fw-01/scenarios/clusterxl_failover/recover",
                json={"emit_trap": False},
            )
            assert stop.status_code == 200
            scens_stopped = (await client.get("/api/devices/cp-fw-01/scenarios")).json()
            f_stopped = next(s for s in scens_stopped if s["id"] == "clusterxl_failover")
            assert f_stopped["flapping"] is False
            assert f_stopped["active"] is False


@pytest.mark.asyncio
async def test_threshold_triggered_traps_and_recovery(tmp_path):
    app = _make_isolated_app(tmp_path)

    async with app.router.lifespan_context(app):
        async with AsyncClient(
            transport=ASGITransport(app=app), base_url="http://testserver"
        ) as client:
            # Verify YAML default thresholds loaded
            rules = (await client.get("/api/devices/cp-fw-01/thresholds")).json()
            cpu_rule = next(r for r in rules if r["id"] == "cp_high_cpu")
            assert cpu_rule["breached"] is False
            assert cpu_rule["oid_name"] == "procUsage.0"
            assert cpu_rule["trap_oid"] == "1.3.6.1.4.1.2620.1.2000.3.1"

            # Push CPU Quick Control above 85 -> must breach and emit cpu_core_util_trap
            await client.post(
                "/api/devices/cp-fw-01/controls/cp_cpu",
                json={"value": 92, "pin": True},
            )
            rules2 = (await client.get("/api/devices/cp-fw-01/thresholds")).json()
            cpu_rule2 = next(r for r in rules2 if r["id"] == "cp_high_cpu")
            assert cpu_rule2["breached"] is True
            assert cpu_rule2["trigger_count"] == 1

            traps = (await client.get("/api/traps/logs")).json()
            assert any(
                t["direction"] == "outbound" and t["trap_oid"] == "1.3.6.1.4.1.2620.1.2000.3.1"
                for t in traps
            )

            # Drop CPU back below threshold -> breach clears
            await client.post(
                "/api/devices/cp-fw-01/controls/cp_cpu",
                json={"value": 35, "pin": True},
            )
            rules3 = (await client.get("/api/devices/cp-fw-01/thresholds")).json()
            cpu_rule3 = next(r for r in rules3 if r["id"] == "cp_high_cpu")
            assert cpu_rule3["breached"] is False

            # Create a custom threshold rule with recovery trap, trigger via OID edit, clear, delete
            created = await client.put(
                "/api/devices/cp-fw-01/thresholds",
                json={
                    "id": "custom_disk_rule",
                    "name": "Disk Usage >= 80%",
                    "oid": "1.3.6.1.4.1.2620.1.6.7.6.1.5.1",
                    "operator": "gte",
                    "threshold": 80,
                    "trap_template_id": "real_memory_trap",
                    "recovery_trap_template_id": "cluster_state_active",
                    "cooldown_sec": 0,
                    "enabled": True,
                },
            )
            assert created.status_code == 200
            assert created.json()["breached"] is False

            await client.put(
                "/api/devices/cp-fw-01/oids",
                json={
                    "oid": "1.3.6.1.4.1.2620.1.6.7.6.1.5.1",
                    "type": "Gauge32",
                    "value": 90,
                    "pinned": True,
                },
            )
            rules4 = (await client.get("/api/devices/cp-fw-01/thresholds")).json()
            disk_rule = next(r for r in rules4 if r["id"] == "custom_disk_rule")
            assert disk_rule["breached"] is True
            assert disk_rule["trigger_count"] == 1

            # Clear breach -> recovery trap fires
            await client.put(
                "/api/devices/cp-fw-01/oids",
                json={
                    "oid": "1.3.6.1.4.1.2620.1.6.7.6.1.5.1",
                    "type": "Gauge32",
                    "value": 45,
                    "pinned": True,
                },
            )
            traps_after = (await client.get("/api/traps/logs")).json()
            assert any(
                t["direction"] == "outbound" and t["trap_oid"] == "1.3.6.1.4.1.2620.1.2000.6.1"
                for t in traps_after
            )

            # Delete custom rule
            del_resp = await client.delete("/api/devices/cp-fw-01/thresholds/custom_disk_rule")
            assert del_resp.status_code == 200
            assert del_resp.json()["deleted"] is True


@pytest.mark.asyncio
async def test_scenario_recovery_fires_threshold_recovery_trap(tmp_path):
    """Regression: recovering a scenario that breached a threshold must emit the threshold's recovery trap."""
    app = _make_isolated_app(tmp_path)

    async with app.router.lifespan_context(app):
        async with AsyncClient(
            transport=ASGITransport(app=app), base_url="http://testserver"
        ) as client:
            # Attach a recovery trap to cp_high_cpu (drop_attack_surge has no scenario recovery trap)
            upd = await client.put(
                "/api/devices/cp-fw-01/thresholds",
                json={
                    "id": "cp_high_cpu",
                    "name": "High Overall CPU (>= 85%)",
                    "oid": "1.3.6.1.4.1.2620.1.6.7.2.4.0",
                    "operator": "gte",
                    "threshold": 85,
                    "trap_template_id": "cpu_core_util_trap",
                    "recovery_trap_template_id": "cluster_state_active",
                    "cooldown_sec": 0,
                    "enabled": True,
                },
            )
            assert upd.status_code == 200
            assert upd.json()["breached"] is False

            await client.delete("/api/traps/logs")

            # Trigger drop_attack_surge (pushes procUsage.0 to 94 >= 85)
            trig = await client.post(
                "/api/devices/cp-fw-01/scenarios/drop_attack_surge/trigger",
                json={"emit_trap": True},
            )
            assert trig.status_code == 200

            rules_breached = (await client.get("/api/devices/cp-fw-01/thresholds")).json()
            cpu_rule = next(r for r in rules_breached if r["id"] == "cp_high_cpu")
            assert cpu_rule["breached"] is True

            # Recover scenario -> evaluate_thresholds must clear breach and fire cluster_state_active
            rec = await client.post(
                "/api/devices/cp-fw-01/scenarios/drop_attack_surge/recover",
                json={"emit_trap": True},
            )
            assert rec.status_code == 200
            assert any(
                t["trap_oid"] == "1.3.6.1.4.1.2620.1.2000.6.1"
                for t in rec.json()["traps_sent"]
            )

            rules_cleared = (await client.get("/api/devices/cp-fw-01/thresholds")).json()
            cpu_rule_after = next(r for r in rules_cleared if r["id"] == "cp_high_cpu")
            assert cpu_rule_after["breached"] is False

            traps = (await client.get("/api/traps/logs")).json()
            assert any(
                t["direction"] == "outbound" and t["trap_oid"] == "1.3.6.1.4.1.2620.1.2000.6.1"
                for t in traps
            )


@pytest.mark.asyncio
async def test_wlc_ap_disconnect_no_duplicate_recovery_trap_and_unpin_sync(tmp_path):
    """Regression: WLC ap_disconnect sends exactly 1 trap on inject & 1 on recovery; unpin emits device_updated."""
    cfg_dir = tmp_path / "config"
    cfg_dir.mkdir()
    p_wlc = _free_udp_port()
    rx_port = _free_udp_port()

    (cfg_dir / "devices.yaml").write_text(
        f"""
devices:
  - id: wlc-01
    name: Cisco 9800 WLC 01
    profile: cisco_wlc
    bind_ip: "127.0.0.1"
    display_ip: "127.0.0.1"
    port: {p_wlc}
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
            # 1. Trigger ap_disconnect -> exactly 1 ap_disassociated trap (threshold suppressed)
            trig = await client.post(
                "/api/devices/wlc-01/scenarios/ap_disconnect/trigger",
                json={"emit_trap": True},
            )
            assert trig.status_code == 200
            trig_traps = trig.json()["traps_sent"]
            assert len(trig_traps) == 1
            assert trig_traps[0]["trap_oid"] == "1.3.6.1.4.1.9.9.513.0.1"

            # 2. Recover ap_disconnect -> exactly 1 ap_associated trap (no duplicate from wlc_low_aps)
            rec = await client.post(
                "/api/devices/wlc-01/scenarios/ap_disconnect/recover",
                json={"emit_trap": True},
            )
            assert rec.status_code == 200
            rec_traps = rec.json()["traps_sent"]
            assert len(rec_traps) == 1
            assert rec_traps[0]["trap_oid"] == "1.3.6.1.4.1.9.9.513.0.2"

            # Threshold breach must still be cleared
            rules = (await client.get("/api/devices/wlc-01/thresholds")).json()
            wlc_rule = next(r for r in rules if r["id"] == "wlc_low_aps")
            assert wlc_rule["breached"] is False

            # 3. Override Joined APs (static OID) 5 -> 6, then unpin -> restores 5 and emits device_updated
            mgr = app.state.manager
            ws_q = mgr.subscribe_ws()
            try:
                upd = await client.post(
                    "/api/devices/wlc-01/controls/active_ap_count",
                    json={"value": 6, "pin": True},
                )
                assert upd.status_code == 200
                assert upd.json()["metrics"]["active_aps"]["display"] == "6"

                # Drain queued WS events before unpin
                while not ws_q.empty():
                    ws_q.get_nowait()

                unpin = await client.post(
                    "/api/devices/wlc-01/oids/1.3.6.1.4.1.14179.1.1.1.1.0/unpin"
                )
                assert unpin.status_code == 200
                assert unpin.json()["pinned"] is False
                assert unpin.json()["value"] == 5

                emitted = []
                while not ws_q.empty():
                    emitted.append(ws_q.get_nowait())
                dev_updates = [e for e in emitted if e["type"] == "device_updated"]
                assert len(dev_updates) >= 1
                assert dev_updates[-1]["data"]["metrics"]["active_aps"]["display"] == "5"
            finally:
                mgr.unsubscribe_ws(ws_q)
