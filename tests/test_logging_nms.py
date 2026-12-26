"""Integration tests for NMS troubleshooting logging: auth/USM/VACM failures, enriched polls/traps, and rotating log files."""

import asyncio
import socket

import pytest
from fastapi.testclient import TestClient
from pysnmp.hlapi.v3arch.asyncio import (
    CommunityData,
    ContextData,
    NotificationType,
    ObjectIdentity,
    ObjectType,
    OctetString,
    SnmpEngine,
    UdpTransportTarget,
    UsmUserData,
    bulk_cmd,
    get_cmd,
    send_notification,
    set_cmd,
    usmAesCfb128Protocol,
    usmHMACSHAAuthProtocol,
)

from backend.logging_config import setup_logging
from backend.main import create_app
from backend.models.device import CreateDeviceRequest, SnmpV2Config, SnmpV3User
from backend.models.trap import TrapDestination, TrapSendRequest
from backend.simulation.manager import SimulatorManager


def _free_udp_port() -> int:
    with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


@pytest.mark.asyncio
async def test_nms_poll_metadata_auth_failures_and_traffic_log(tmp_path):
    setup_logging(log_dir=tmp_path, level="INFO", log_to_file=True, force=True)

    mgr = SimulatorManager(enable_trap_receiver=False)
    mgr.profiles = __import__(
        "backend.simulation.profile_loader", fromlist=["load_all_profiles"]
    ).load_all_profiles(mgr.profiles_dir)
    port = _free_udp_port()

    try:
        await mgr.create_device(
            CreateDeviceRequest(
                id="log-test-rtr",
                name="Log Test Router",
                profile="cisco_router",
                port=port,
                bind_ip="127.0.0.1",
                auto_start=True,
                snmp_v2=SnmpV2Config(enabled=True, read_community="public", write_community="private"),
                snmp_v3_users=[SnmpV3User()],
            ),
            persist=False,
        )

        # 1. Valid SNMPv2c GET -> records source IP:port, version, community
        eng = SnmpEngine()
        try:
            target = await UdpTransportTarget.create(("127.0.0.1", port), timeout=1.0, retries=0)
            err_ind, err_stat, _, _ = await get_cmd(
                eng,
                CommunityData("public", mpModel=1),
                target,
                ContextData(),
                ObjectType(ObjectIdentity("1.3.6.1.2.1.1.1.0")),
            )
            assert not err_ind and not err_stat

            # 2. Valid SNMPv2c GETBULK -> recorded as operation="GETBULK"
            err_ind, err_stat, _, _ = await bulk_cmd(
                eng,
                CommunityData("public", mpModel=1),
                target,
                ContextData(),
                0,
                3,
                ObjectType(ObjectIdentity("1.3.6.1.2.1.1")),
            )
            assert not err_ind and not err_stat

            # 3. Wrong v2c community -> silent drop becomes AUTH_FAIL event + traffic log
            await get_cmd(
                eng,
                CommunityData("wrong-community", mpModel=1),
                target,
                ContextData(),
                ObjectType(ObjectIdentity("1.3.6.1.2.1.1.1.0")),
            )

            # 4. Valid v2c SET with read-only community 'public' -> VACM ACCESS_DENIED
            await set_cmd(
                eng,
                CommunityData("public", mpModel=1),
                target,
                ContextData(),
                ObjectType(ObjectIdentity("1.3.6.1.2.1.1.6.0"), OctetString("SHOULD-FAIL")),
            )

            # 5. Valid v2c SET with 'private' on a read-only OID (sysDescr) -> logged SET error (notWritable)
            await set_cmd(
                eng,
                CommunityData("private", mpModel=1),
                target,
                ContextData(),
                ObjectType(ObjectIdentity("1.3.6.1.2.1.1.1.0"), OctetString("READ-ONLY")),
            )
        finally:
            eng.close_dispatcher()

        # 6. Valid SNMPv3 GET -> should succeed with NO spurious AUTH_FAIL from discovery
        eng_v3_ok = SnmpEngine()
        try:
            target = await UdpTransportTarget.create(("127.0.0.1", port), timeout=1.5, retries=0)
            err_ind, err_stat, _, _ = await get_cmd(
                eng_v3_ok,
                UsmUserData(
                    "snmpadmin",
                    "AuthPass123!",
                    "PrivPass123!",
                    authProtocol=usmHMACSHAAuthProtocol,
                    privProtocol=usmAesCfb128Protocol,
                ),
                target,
                ContextData(),
                ObjectType(ObjectIdentity("1.3.6.1.2.1.1.1.0")),
            )
            assert not err_ind and not err_stat
        finally:
            eng_v3_ok.close_dispatcher()

        # 7. SNMPv3 wrong username -> AUTH_FAIL event
        eng_v3_bad_user = SnmpEngine()
        try:
            target = await UdpTransportTarget.create(("127.0.0.1", port), timeout=1.0, retries=0)
            await get_cmd(
                eng_v3_bad_user,
                UsmUserData(
                    "ghostuser",
                    "AuthPass123!",
                    "PrivPass123!",
                    authProtocol=usmHMACSHAAuthProtocol,
                    privProtocol=usmAesCfb128Protocol,
                ),
                target,
                ContextData(),
                ObjectType(ObjectIdentity("1.3.6.1.2.1.1.1.0")),
            )
        finally:
            eng_v3_bad_user.close_dispatcher()

        # 8. SNMPv3 wrong auth key -> AUTH_FAIL (wrongDigest)
        eng_v3_bad_key = SnmpEngine()
        try:
            target = await UdpTransportTarget.create(("127.0.0.1", port), timeout=1.0, retries=0)
            await get_cmd(
                eng_v3_bad_key,
                UsmUserData(
                    "snmpadmin",
                    "WrongAuthPassword!",
                    "PrivPass123!",
                    authProtocol=usmHMACSHAAuthProtocol,
                    privProtocol=usmAesCfb128Protocol,
                ),
                target,
                ContextData(),
                ObjectType(ObjectIdentity("1.3.6.1.2.1.1.1.0")),
            )
        finally:
            eng_v3_bad_key.close_dispatcher()

        events = list(mgr.poll_logs)

        # Verify enriched GET event records real measured latency (>= 0.0 ms, no fabricated RTT)
        v2_gets = [e for e in events if e.operation == "GET" and e.version == "v2c" and e.status == "ok"]
        assert v2_gets
        assert v2_gets[0].source.startswith("127.0.0.1:")
        assert v2_gets[0].security_name == "public"
        assert v2_gets[0].latency_ms >= 0.0

        # Verify GETBULK is distinguished from GETNEXT
        assert any(e.operation == "GETBULK" and e.version == "v2c" for e in events)

        # Verify valid v3 GET has user & authPriv, and discovery didn't emit an error for snmpadmin ok call
        v3_gets = [e for e in events if e.operation == "GET" and e.version == "v3" and e.status == "ok"]
        assert v3_gets
        assert v3_gets[0].security_name == "snmpadmin"
        assert v3_gets[0].security_level == "authPriv"

        # Verify wrong v2c community captured
        bad_comm = [
            e for e in events if e.operation == "AUTH_FAIL" and e.security_name == "wrong-community"
        ]
        assert bad_comm and bad_comm[0].status == "error" and bad_comm[0].source.startswith("127.0.0.1:")

        # Verify VACM read-only SET captured as ACCESS_DENIED
        access_denied = [e for e in events if e.operation == "ACCESS_DENIED"]
        assert access_denied and access_denied[0].security_name == "public"

        # Verify failed SET on read-only OID captured as SET error
        set_errors = [e for e in events if e.operation == "SET" and e.status == "error"]
        assert set_errors and "notWritable" in (set_errors[0].error or "")

        # Verify v3 wrong username & wrong auth digest captured
        assert any(
            e.operation == "AUTH_FAIL" and e.version == "v3" and e.security_name == "ghostuser"
            for e in events
        )
        assert any(
            e.operation == "AUTH_FAIL"
            and e.version == "v3"
            and e.security_name == "snmpadmin"
            and "auth" in (e.error or "").lower()
            for e in events
        )

        # Verify rotating log files were written with expected tags
        traffic_file = tmp_path / "snmp_traffic.log"
        sim_file = tmp_path / "simulator.log"
        assert traffic_file.exists()
        assert sim_file.exists()
        traffic_text = traffic_file.read_text(encoding="utf-8")
        assert "[POLL]" in traffic_text
        assert "[AUTH_FAIL]" in traffic_text
        assert "[ACCESS_DENIED]" in traffic_text
        assert "[POLL_ERR]" in traffic_text
    finally:
        await mgr.shutdown()


@pytest.mark.asyncio
async def test_trap_logging_metadata_and_inbound_auth_failure(tmp_path):
    setup_logging(log_dir=tmp_path, level="INFO", log_to_file=True, force=True)

    rx_port = _free_udp_port()
    dev_port = _free_udp_port()
    mgr = SimulatorManager(enable_trap_receiver=True, trap_receiver_port=rx_port)
    mgr.profiles = __import__(
        "backend.simulation.profile_loader", fromlist=["load_all_profiles"]
    ).load_all_profiles(mgr.profiles_dir)

    try:
        await mgr._start_trap_receiver()
        await mgr.create_device(
            CreateDeviceRequest(
                id="trap-log-f5",
                name="Trap Log F5",
                profile="f5_bigip",
                port=dev_port,
                bind_ip="127.0.0.1",
                auto_start=True,
            ),
            persist=False,
        )
        mgr.trap_destinations = {
            "rx-v3": TrapDestination(
                id="rx-v3",
                name="Local RX v3",
                host="127.0.0.1",
                port=rx_port,
                enabled=True,
                version="v3",
                v3_username="snmpadmin",
                v3_auth_protocol="SHA",
                v3_auth_key="AuthPass123!",
                v3_priv_protocol="AES128",
                v3_priv_key="PrivPass123!",
            )
        }

        out_logs = await mgr.send_template_trap(
            TrapSendRequest(device_id="trap-log-f5", template_id="service_down")
        )
        assert len(out_logs) == 1
        assert out_logs[0].security_name == "snmpadmin"
        assert out_logs[0].security_level == "authPriv"
        assert out_logs[0].engine_id == mgr.local_devices["trap-log-f5"].agent.engine_id

        # Also send an inbound v2c trap with an unknown community directly to the built-in receiver
        eng = SnmpEngine()
        try:
            target = await UdpTransportTarget.create(("127.0.0.1", rx_port), timeout=1.0, retries=0)
            await send_notification(
                eng,
                CommunityData("bad-trap-community", mpModel=1),
                target,
                ContextData(),
                "trap",
                NotificationType(ObjectIdentity("1.3.6.1.4.1.99999.0.99")),
            )
        finally:
            eng.close_dispatcher()

        await asyncio.sleep(0.3)

        trap_errors = [
            t for t in mgr.trap_logs if t.direction == "inbound" and t.status == "error"
        ]
        assert trap_errors
        assert trap_errors[0].security_name == "bad-trap-community"

        traffic_text = (tmp_path / "snmp_traffic.log").read_text(encoding="utf-8")
        assert "[TRAP_OUT]" in traffic_text
        assert "[TRAP_IN]" in traffic_text
        assert "[TRAP_IN_AUTH_FAIL]" in traffic_text
    finally:
        await mgr.shutdown()


def test_logs_api_endpoints(tmp_path):
    setup_logging(log_dir=tmp_path, level="INFO", log_to_file=True, force=True)
    app = create_app(enable_trap_receiver=False)
    with TestClient(app) as client:
        status_resp = client.get("/api/logs/status")
        assert status_resp.status_code == 200
        data = status_resp.json()
        assert data["log_to_file"] is True
        assert data["snmp_traffic_log"].endswith("snmp_traffic.log")

        tail_resp = client.get("/api/logs/tail?file=simulator&lines=20")
        assert tail_resp.status_code == 200
        tail_data = tail_resp.json()
        assert tail_data["file"] == "simulator"
        assert isinstance(tail_data["lines"], list)
