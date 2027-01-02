"""Integration tests: real UDP SNMPv2c & SNMPv3 traps sent to the built-in Trap Receiver."""

import asyncio
import socket

import pytest

from backend.models.device import CreateDeviceRequest
from backend.models.trap import CustomTrapRequest, TrapDestination, TrapSendRequest, TrapVarBind
from backend.simulation.manager import SimulatorManager
from backend.snmp.types import from_pysnmp_value, to_pysnmp_value


def _free_udp_port() -> int:
    with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


@pytest.mark.asyncio
async def test_v2c_and_v3_traps_end_to_end():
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
                id="trap-f5",
                name="Trap Test F5",
                profile="f5_bigip",
                port=dev_port,
                bind_ip="127.0.0.1",
                auto_start=True,
            ),
            persist=False,
        )

        # Register both a v2c and v3 destination pointing to the local test receiver
        mgr.trap_destinations = {
            "rx-v2c": TrapDestination(
                id="rx-v2c",
                name="Test RX v2c",
                host="127.0.0.1",
                port=rx_port,
                enabled=True,
                version="v2c",
                community="public",
            ),
            "rx-v3": TrapDestination(
                id="rx-v3",
                name="Test RX v3",
                host="127.0.0.1",
                port=rx_port,
                enabled=True,
                version="v3",
                v3_username="snmpadmin",
                v3_auth_protocol="SHA",
                v3_auth_key="AuthPass123!",
                v3_priv_protocol="AES128",
                v3_priv_key="PrivPass123!",
            ),
        }

        # 1. Send vendor preset trap (F5 bigipServiceDown) to both v2c and v3
        out_logs = await mgr.send_template_trap(
            TrapSendRequest(device_id="trap-f5", template_id="service_down")
        )
        assert len(out_logs) == 2
        assert all(entry.status == "sent" for entry in out_logs)

        # 2. Send custom trap with custom varbinds
        custom_logs = await mgr.send_custom_trap(
            CustomTrapRequest(
                device_id="trap-f5",
                trap_oid="1.3.6.1.4.1.99999.0.1",
                destination_ids=["rx-v2c"],
                varbinds=[
                    TrapVarBind(
                        oid="1.3.6.1.4.1.99999.1.1",
                        name="customMsg",
                        type="OctetString",
                        value="Simulated custom alert",
                    )
                ],
            )
        )
        assert len(custom_logs) == 1
        assert custom_logs[0].status == "sent"

        # Allow asyncio UDP delivery to complete
        await asyncio.sleep(0.35)

        inbound = [t for t in mgr.trap_logs if t.direction == "inbound"]
        assert len(inbound) >= 3, f"Expected >=3 inbound traps, got {len(inbound)}"
        inbound_oids = {t.trap_oid for t in inbound}
        assert "1.3.6.1.4.1.3375.2.4.0.10" in inbound_oids
        assert "1.3.6.1.4.1.99999.0.1" in inbound_oids
        inbound_versions = {t.version for t in inbound}
        assert "v2c" in inbound_versions
        assert "v3" in inbound_versions
        assert all(entry.delivery_note == "udp trap" for entry in out_logs)

        # Verify device trap_count matches outbound trap log entries
        summaries = {d.id: d for d in await mgr.list_devices()}
        outbound = [t for t in mgr.trap_logs if t.direction == "outbound"]
        assert summaries["trap-f5"].trap_count == len(outbound) == 3
    finally:
        await mgr.shutdown()


@pytest.mark.asyncio
async def test_udp_trap_and_inform_delivery_notes():
    from pathlib import Path

    import yaml

    cfg = yaml.safe_load(
        (Path(__file__).resolve().parent.parent / "config" / "trap_destinations.yaml").read_text(
            encoding="utf-8"
        )
    )
    by_id = {d["id"]: d for d in cfg["destinations"]}
    assert by_id["builtin-v2c"]["enabled"] is True
    assert by_id["builtin-v2c"]["name"] != by_id["builtin-v3"]["name"]
    assert "v2c" in by_id["builtin-v2c"]["name"].lower()
    assert "v3" in by_id["builtin-v3"]["name"].lower()
    assert by_id["external-nms-example"]["name"] == "External NMS Trap Receiver (:162)"
    assert by_id["external-nms-example"]["enabled"] is False

    rx_port = _free_udp_port()
    unheard_port = _free_udp_port()
    dev_port = _free_udp_port()

    mgr = SimulatorManager(enable_trap_receiver=True, trap_receiver_port=rx_port)
    mgr.profiles = __import__(
        "backend.simulation.profile_loader", fromlist=["load_all_profiles"]
    ).load_all_profiles(mgr.profiles_dir)

    try:
        await mgr._start_trap_receiver()
        await mgr.create_device(
            CreateDeviceRequest(
                id="trap-note-f5",
                name="Trap Note F5",
                profile="f5_bigip",
                port=dev_port,
                bind_ip="127.0.0.1",
                auto_start=True,
            ),
            persist=False,
        )
        mgr.trap_destinations = {
            "builtin": TrapDestination(
                id="builtin",
                name="Built-in RX",
                host="127.0.0.1",
                port=rx_port,
                enabled=True,
                version="v2c",
                pdu_type="trap",
                community="public",
            ),
            "ext": TrapDestination(
                id="ext",
                name="External NMS Trap Receiver (:162)",
                host="127.0.0.1",
                port=unheard_port,
                enabled=True,
                version="v2c",
                pdu_type="trap",
                community="public",
            ),
            "inform-ok": TrapDestination(
                id="inform-ok",
                name="Built-in Inform ACK",
                host="127.0.0.1",
                port=rx_port,
                enabled=False,
                version="v2c",
                pdu_type="inform",
                community="public",
            ),
            "inform-fail": TrapDestination(
                id="inform-fail",
                name="Unreachable Inform",
                host="127.0.0.1",
                port=unheard_port,
                enabled=False,
                version="v2c",
                pdu_type="inform",
                community="public",
            ),
        }

        # Fire-and-forget UDP traps are labeled neutrally regardless of local vs external port
        out_logs = await mgr.send_template_trap(
            TrapSendRequest(device_id="trap-note-f5", template_id="service_down")
        )
        assert len(out_logs) == 2
        for entry in out_logs:
            assert entry.status == "sent"
            assert entry.delivery_note == "udp trap"

        # Acknowledged INFORM gets "inform ack"
        inform_ok_logs = await mgr.send_template_trap(
            TrapSendRequest(
                device_id="trap-note-f5",
                template_id="service_down",
                destination_ids=["inform-ok"],
            )
        )
        assert len(inform_ok_logs) == 1
        assert inform_ok_logs[0].status == "sent"
        assert inform_ok_logs[0].delivery_note == "inform ack"

        # Unacknowledged INFORM fails with "no ack"
        inform_fail_logs = await mgr.send_template_trap(
            TrapSendRequest(
                device_id="trap-note-f5",
                template_id="service_down",
                destination_ids=["inform-fail"],
            )
        )
        assert len(inform_fail_logs) == 1
        assert inform_fail_logs[0].status == "error"
        assert inform_fail_logs[0].delivery_note == "no ack"
    finally:
        await mgr.shutdown()


@pytest.mark.asyncio
async def test_per_send_destination_ids_targets_disabled_destination():
    rx_port = _free_udp_port()
    unheard_port = _free_udp_port()
    dev_port = _free_udp_port()

    mgr = SimulatorManager(enable_trap_receiver=True, trap_receiver_port=rx_port)
    mgr.profiles = __import__(
        "backend.simulation.profile_loader", fromlist=["load_all_profiles"]
    ).load_all_profiles(mgr.profiles_dir)

    try:
        await mgr._start_trap_receiver()
        await mgr.create_device(
            CreateDeviceRequest(
                id="trap-sel-rtr",
                name="Trap Selector Router",
                profile="cisco_router",
                port=dev_port,
                bind_ip="127.0.0.1",
                auto_start=True,
            ),
            persist=False,
        )
        mgr.trap_destinations = {
            "builtin": TrapDestination(
                id="builtin",
                name="Built-in RX",
                host="127.0.0.1",
                port=rx_port,
                enabled=True,
                version="v2c",
                pdu_type="trap",
                community="public",
            ),
            "zabbix-off": TrapDestination(
                id="zabbix-off",
                name="Zabbix NMS",
                host="127.0.0.1",
                port=unheard_port,
                enabled=False,
                version="v2c",
                pdu_type="trap",
                community="public",
            ),
        }

        # Explicitly targeting a globally disabled destination sends only to that target
        targeted = await mgr.send_template_trap(
            TrapSendRequest(
                device_id="trap-sel-rtr",
                template_id="link_down_wan",
                destination_ids=["zabbix-off"],
            )
        )
        assert len(targeted) == 1
        assert "Zabbix NMS" in targeted[0].destination
        assert targeted[0].status == "sent"
        assert targeted[0].delivery_note == "udp trap"

        # Same for custom traps
        custom_targeted = await mgr.send_custom_trap(
            CustomTrapRequest(
                device_id="trap-sel-rtr",
                trap_oid="1.3.6.1.4.1.99999.0.1",
                destination_ids=["zabbix-off"],
            )
        )
        assert len(custom_targeted) == 1
        assert "Zabbix NMS" in custom_targeted[0].destination

        # Explicit empty destination_ids sends nothing (does not fall back to global broadcast)
        none_sent = await mgr.send_template_trap(
            TrapSendRequest(
                device_id="trap-sel-rtr",
                template_id="link_down_wan",
                destination_ids=[],
            )
        )
        assert none_sent == []
    finally:
        await mgr.shutdown()


@pytest.mark.asyncio
async def test_hex_octet_string_and_bgp_peer_last_error_wire_encoding():
    # Compact and spaced 0x hex notation encode to raw binary OCTET STRING bytes
    compact_val = to_pysnmp_value("OctetString", "0x0400")
    assert compact_val.asOctets() == b"\x04\x00"
    assert from_pysnmp_value(compact_val) == ("OctetString", "0x0400")

    spaced_val = to_pysnmp_value("OctetString", "0x04 0x00")
    assert spaced_val.asOctets() == b"\x04\x00"

    # Plain ASCII strings stay unchanged
    plain_val = to_pysnmp_value("OctetString", "0400")
    assert plain_val.asOctets() == b"0400"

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
                id="bgp-rtr",
                name="BGP Router",
                profile="cisco_router",
                port=dev_port,
                bind_ip="127.0.0.1",
                auto_start=True,
            ),
            persist=False,
        )
        mgr.trap_destinations = {
            "rx": TrapDestination(
                id="rx",
                name="Built-in RX",
                host="127.0.0.1",
                port=rx_port,
                enabled=True,
                version="v2c",
                pdu_type="trap",
                community="public",
            )
        }

        await mgr.send_template_trap(
            TrapSendRequest(device_id="bgp-rtr", template_id="bgp_backward_transition")
        )
        await mgr.send_template_trap(
            TrapSendRequest(device_id="bgp-rtr", template_id="bgp_established")
        )
        await asyncio.sleep(0.35)

        inbound = [t for t in mgr.trap_logs if t.direction == "inbound"]
        by_oid = {t.trap_oid: t for t in inbound}
        assert "1.3.6.1.2.1.15.7.2" in by_oid
        assert "1.3.6.1.2.1.15.7.1" in by_oid

        down_err_vb = next(
            vb
            for vb in by_oid["1.3.6.1.2.1.15.7.2"].varbinds
            if vb["oid"] == "1.3.6.1.2.1.15.3.1.14.198.51.100.1"
        )
        up_err_vb = next(
            vb
            for vb in by_oid["1.3.6.1.2.1.15.7.1"].varbinds
            if vb["oid"] == "1.3.6.1.2.1.15.3.1.14.198.51.100.1"
        )
        assert down_err_vb["value"] == "0x0400"
        assert up_err_vb["value"] == "0x0000"
    finally:
        await mgr.shutdown()
