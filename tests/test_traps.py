"""Integration tests: real UDP SNMPv2c & SNMPv3 traps sent to the built-in Trap Receiver."""

import asyncio
import socket
import pytest

from backend.models.device import CreateDeviceRequest
from backend.models.trap import CustomTrapRequest, TrapDestination, TrapSendRequest, TrapVarBind
from backend.simulation.manager import SimulatorManager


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
        assert all(l.status == "sent" for l in out_logs)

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
    finally:
        await mgr.shutdown()
