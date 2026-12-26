"""Integration tests: real UDP SNMPv2c & SNMPv3 polling against all 6 vendor profiles."""

import socket

import pytest
from pysnmp.hlapi.v3arch.asyncio import (
    CommunityData,
    ContextData,
    ObjectIdentity,
    ObjectType,
    OctetString,
    SnmpEngine,
    UdpTransportTarget,
    UsmUserData,
    set_cmd,
    usmAesCfb128Protocol,
    usmHMACSHAAuthProtocol,
)

from backend.models.device import CreateDeviceRequest, SelfPollRequest, SnmpV2Config, SnmpV3User
from backend.simulation.manager import SimulatorManager


def _free_udp_port() -> int:
    with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


@pytest.mark.asyncio
async def test_all_six_vendor_profiles_v2c_and_v3_polling():
    mgr = SimulatorManager(enable_trap_receiver=False)
    mgr.profiles = __import__(
        "backend.simulation.profile_loader", fromlist=["load_all_profiles"]
    ).load_all_profiles(mgr.profiles_dir)

    test_cases = [
        ("cisco_router", "1.3.6.1.4.1.9.9.109.1.1.1.1.8.1"),       # Cisco Router CPU
        ("cisco_switch", "1.3.6.1.4.1.9.9.500.1.1.3.0"),           # Cisco Switch StackWise
        ("cisco_wlc", "1.3.6.1.4.1.14179.1.1.4.1.0"),              # Cisco WLC Clients
        ("cisco_firewall", "1.3.6.1.4.1.9.9.491.1.1.1.1.6.1"),     # Cisco ASA/FTD Active Conns
        ("f5_bigip", "1.3.6.1.4.1.3375.2.1.14.3.2.0"),             # F5 BIG-IP HA Status
        ("checkpoint_firewall", "1.3.6.1.4.1.2620.1.1.25.3.0"),    # Check Point fwNumConn
    ]

    try:
        for profile_id, vendor_oid in test_cases:
            port = _free_udp_port()
            dev_id = f"test-{profile_id}"
            await mgr.create_device(
                CreateDeviceRequest(
                    id=dev_id,
                    name=f"Test {profile_id}",
                    profile=profile_id,
                    port=port,
                    bind_ip="127.0.0.1",
                    display_ip="127.0.0.1",
                    auto_start=True,
                    snmp_v2=SnmpV2Config(enabled=True, read_community="public", write_community="private"),
                    snmp_v3_users=[SnmpV3User()],
                ),
                persist=False,
            )

            # 1. SNMPv2c GET on vendor-specific OID
            res_v2 = await mgr.self_poll_device(
                dev_id, SelfPollRequest(operation="GET", oid=vendor_oid, version="v2c")
            )
            assert res_v2.ok, f"v2c GET failed for {profile_id}: {res_v2.error}"
            assert len(res_v2.results) == 1
            assert res_v2.results[0]["oid"] == vendor_oid

            # 2. SNMPv3 authPriv (SHA/AES128) WALK on SNMPv2-MIB system subtree
            res_v3 = await mgr.self_poll_device(
                dev_id, SelfPollRequest(operation="WALK", oid="1.3.6.1.2.1.1", version="v3")
            )
            assert res_v3.ok, f"v3 WALK failed for {profile_id}: {res_v3.error}"
            assert len(res_v3.results) >= 6
            returned_oids = {r["oid"] for r in res_v3.results}
            assert "1.3.6.1.2.1.1.1.0" in returned_oids
            assert "1.3.6.1.2.1.1.2.0" in returned_oids
    finally:
        await mgr.shutdown()


@pytest.mark.asyncio
async def test_snmp_set_writable_syslocation_v2c_and_v3():
    mgr = SimulatorManager(enable_trap_receiver=False)
    mgr.profiles = __import__(
        "backend.simulation.profile_loader", fromlist=["load_all_profiles"]
    ).load_all_profiles(mgr.profiles_dir)
    port = _free_udp_port()

    try:
        await mgr.create_device(
            CreateDeviceRequest(
                id="set-test-rtr",
                name="SET Test Router",
                profile="cisco_router",
                port=port,
                bind_ip="127.0.0.1",
                auto_start=True,
            ),
            persist=False,
        )

        snmp_engine = SnmpEngine()
        try:
            target = await UdpTransportTarget.create(("127.0.0.1", port), timeout=2.0, retries=1)
            # SET via SNMPv2c private community
            err_ind, err_stat, _, _ = await set_cmd(
                snmp_engine,
                CommunityData("private", mpModel=1),
                target,
                ContextData(),
                ObjectType(ObjectIdentity("1.3.6.1.2.1.1.6.0"), OctetString("LAB-RACK-99")),
            )
            assert not err_ind and not err_stat
            assert mgr.local_devices["set-test-rtr"].store.get_entry("1.3.6.1.2.1.1.6.0").value == "LAB-RACK-99"

            # SET via SNMPv3 authPriv
            err_ind, err_stat, _, _ = await set_cmd(
                snmp_engine,
                UsmUserData(
                    "snmpadmin",
                    "AuthPass123!",
                    "PrivPass123!",
                    authProtocol=usmHMACSHAAuthProtocol,
                    privProtocol=usmAesCfb128Protocol,
                ),
                target,
                ContextData(),
                ObjectType(ObjectIdentity("1.3.6.1.2.1.1.4.0"), OctetString("noc-v3@corp.local")),
            )
            assert not err_ind and not err_stat
            assert mgr.local_devices["set-test-rtr"].store.get_entry("1.3.6.1.2.1.1.4.0").value == "noc-v3@corp.local"
        finally:
            snmp_engine.close_dispatcher()
    finally:
        await mgr.shutdown()
