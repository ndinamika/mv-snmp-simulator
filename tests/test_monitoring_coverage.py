"""Regression tests verifying comprehensive monitoring parameter coverage across vendor profiles."""

from __future__ import annotations

from pathlib import Path

import pytest

from backend.simulation.profile_loader import load_all_profiles

PROFILES_DIR = Path(__file__).resolve().parents[1] / "profiles"


def test_all_profile_controls_and_references_are_valid():
    """Every control, linked_oid, rate_oid, and trap reference must exist in its profile."""
    profiles = load_all_profiles(PROFILES_DIR)
    assert {
        "checkpoint_firewall",
        "cisco_router",
        "cisco_switch",
        "cisco_wlc",
        "cisco_firewall",
        "f5_bigip",
    }.issubset(profiles.keys())

    for pid, prof in profiles.items():
        store = prof.build_oid_store()
        trap_ids = {t.id for t in prof.traps}
        for ctrl in prof.controls:
            assert store.get_entry(ctrl.oid) is not None, f"{pid}: control {ctrl.id} missing oid {ctrl.oid}"
            for loid in ctrl.linked_oids:
                assert store.get_entry(loid) is not None, f"{pid}: control {ctrl.id} missing linked_oid {loid}"
            for roid in ctrl.rate_oids:
                assert store.get_entry(roid) is not None, f"{pid}: control {ctrl.id} missing rate_oid {roid}"
            if ctrl.on_trap_id:
                assert ctrl.on_trap_id in trap_ids, f"{pid}: control {ctrl.id} missing on_trap_id {ctrl.on_trap_id}"
            if ctrl.off_trap_id:
                assert ctrl.off_trap_id in trap_ids, f"{pid}: control {ctrl.id} missing off_trap_id {ctrl.off_trap_id}"


@pytest.mark.parametrize(
    ("profile_id", "required_oids", "required_scenarios", "required_thresholds"),
    [
        (
            "checkpoint_firewall",
            [
                # CoreXL / SecureXL per-core CPU
                "1.3.6.1.4.1.2620.1.6.7.5.1.5.0",
                "1.3.6.1.4.1.2620.1.6.7.5.1.5.3",
                "1.3.6.1.4.1.2620.1.36.1.1.0",
                # RAM, Swap & Kernel/User-space memory
                "1.3.6.1.4.1.2620.1.6.7.4.1.0",
                "1.3.6.1.4.1.2620.1.6.7.4.2.0",
                "1.3.6.1.4.1.2620.1.1.26.1.1.0",
                "1.3.6.1.4.1.2620.1.1.26.1.2.0",
                # Disk partitions (/, /var/log, /opt)
                "1.3.6.1.4.1.2620.1.6.7.6.1.2.1",
                "1.3.6.1.4.1.2620.1.6.7.6.1.2.2",
                "1.3.6.1.4.1.2620.1.6.7.6.1.2.3",
                "1.3.6.1.4.1.2620.1.6.7.6.1.5.2",
                # ClusterXL Pnotes & Sync/CCP
                "1.3.6.1.4.1.2620.1.5.13.1.2.1",
                "1.3.6.1.4.1.2620.1.5.13.1.3.4",
                "1.3.6.1.4.1.2620.1.5.12.1.0",
                "1.3.6.1.4.1.2620.1.5.12.4.0",
                # Connection rate, physical errors/discards & SecureXL
                "1.3.6.1.4.1.2620.1.1.25.11.0",
                "1.3.6.1.2.1.2.2.1.13.1",
                "1.3.6.1.2.1.2.2.1.14.1",
                "1.3.6.1.4.1.2620.1.36.2.1.0",
                "1.3.6.1.4.1.2620.1.36.2.4.0",
                # Policy, IPsec/RA VPN & Log Server
                "1.3.6.1.4.1.2620.1.1.3.1.0",
                "1.3.6.1.4.1.2620.500.9002.1.3.1",
                "1.3.6.1.4.1.2620.500.9003.1.0",
                "1.3.6.1.4.1.2620.500.9001.1.0",
                "1.3.6.1.4.1.2620.1.1.30.1.0",
                "1.3.6.1.4.1.2620.1.1.30.3.0",
            ],
            ["pnote_fwd_problem", "disk_varlog_full", "securexl_degraded", "vpn_tunnel_down", "log_server_disconnected"],
            ["cp_core0_snd_high_cpu", "cp_varlog_disk_high", "cp_sxl_ratio_low", "cp_log_queue_high"],
        ),
        (
            "cisco_router",
            [
                # 5s/1m/5m CPU + Processor & I/O memory
                "1.3.6.1.4.1.9.9.109.1.1.1.1.6.1",
                "1.3.6.1.4.1.9.9.109.1.1.1.1.7.1",
                "1.3.6.1.4.1.9.9.109.1.1.1.1.8.1",
                "1.3.6.1.4.1.9.9.48.1.1.1.5.2",
                # Interface errors, discards, CRC/runts/giants/queue drops, util %, SFP DOM
                "1.3.6.1.2.1.2.2.1.9.1",
                "1.3.6.1.2.1.2.2.1.13.1",
                "1.3.6.1.4.1.9.2.2.1.1.12.1",
                "1.3.6.1.4.1.9.2.2.1.1.27.1",
                "1.3.6.1.4.1.9.2.2.1.1.101.1",
                "1.3.6.1.4.1.9.9.91.1.1.1.1.4.1011",
                "1.3.6.1.4.1.9.9.91.1.1.1.1.4.1012",
                # BGP/OSPF flaps, EIGRP, HSRP/VRRP, RF/reload
                "1.3.6.1.2.1.15.3.1.15.198.51.100.1",
                "1.3.6.1.2.1.14.10.1.7.10.0.0.2.0",
                "1.3.6.1.4.1.9.9.449.1.2.1.1.2.0.100",
                "1.3.6.1.4.1.9.9.106.1.2.1.1.15.2.10",
                "1.3.6.1.2.1.68.1.3.1.3.2.20",
                "1.3.6.1.4.1.9.9.176.1.1.8.0",
            ],
            ["wan_bandwidth_saturation", "sfp_dom_degraded", "hsrp_failover"],
            ["rtr_wan_bw_high", "rtr_sfp_rx_low"],
        ),
        (
            "cisco_switch",
            [
                # 1m CPU, I/O memory, PSU & Temp
                "1.3.6.1.4.1.9.9.109.1.1.1.1.7.1",
                "1.3.6.1.4.1.9.9.48.1.1.1.5.2",
                "1.3.6.1.4.1.9.9.13.1.3.1.3.1",
                "1.3.6.1.4.1.9.9.13.1.5.1.3.1",
                # SVL/StackWise, STP, LACP, DOM SFP+, Util %, Discards/CRC
                "1.3.6.1.4.1.9.9.388.1.3.1.1.3.1",
                "1.3.6.1.2.1.17.2.4.0",
                "1.3.6.1.2.1.17.2.5.0",
                "1.2.840.10006.300.43.1.1.1.1.13.10",
                "1.3.6.1.4.1.9.9.91.1.1.1.1.4.1072",
                "1.3.6.1.4.1.9.2.2.1.1.101.7",
                "1.3.6.1.2.1.2.2.1.13.7",
                "1.3.6.1.4.1.9.2.2.1.1.12.7",
            ],
            ["sw_psu_failure", "stp_topology_change", "lacp_bundle_degraded", "uplink_sfp_dom_low"],
            ["sw_temp_high", "sw_uplink_bw_threshold", "sw_sfp_rx_low"],
        ),
        (
            "cisco_wlc",
            [
                # HA/RF, crashes, PSU/Fan/Temp, per-core & wncd CPU, datapath
                "1.3.6.1.4.1.9.9.176.1.1.2.0",
                "1.3.6.1.4.1.9.9.848.1.1.1.0",
                "1.3.6.1.4.1.9.9.13.1.5.1.3.1",
                "1.3.6.1.4.1.9.9.109.1.1.1.1.7.1",
                "1.3.6.1.4.1.9.9.109.1.2.3.1.3.1.101",
                "1.3.6.1.4.1.9.9.848.1.2.1.0",
                "1.3.6.1.4.1.9.9.848.1.2.2.0",
                "1.3.6.1.4.1.9.9.848.1.2.3.0",
                # AP uptime/CAPWAP, RF 2.4/5/6GHz, CCI, noise, DFS
                "1.3.6.1.4.1.9.9.513.1.1.1.1.6.1",
                "1.3.6.1.4.1.9.9.513.1.1.1.1.45.1",
                "1.3.6.1.4.1.14179.2.2.13.1.3.1.0",
                "1.3.6.1.4.1.14179.2.2.13.1.3.1.1",
                "1.3.6.1.4.1.14179.2.2.13.1.3.1.2",
                "1.3.6.1.4.1.14179.2.2.13.1.21.1.0",
                "1.3.6.1.4.1.9.9.526.1.1.1.1.5.1.1",
                # Client states, RADIUS AAA, Mobility, Catalyst Center / DNA Spaces
                "1.3.6.1.4.1.9.9.599.1.1.1.0",
                "1.3.6.1.4.1.9.9.599.1.1.6.0",
                "1.3.6.1.2.1.67.1.2.1.1.1.4.1",
                "1.3.6.1.2.1.67.1.2.1.1.1.8.1",
                "1.3.6.1.2.1.67.1.2.1.1.1.12.1",
                "1.3.6.1.4.1.9.9.576.1.1.1.1.4.1",
                "1.3.6.1.4.1.9.9.848.1.3.1.0",
                "1.3.6.1.4.1.9.9.848.1.3.2.0",
            ],
            ["wncd_cpu_saturation", "rf_interference_dfs", "radius_aaa_outage"],
            ["wlc_wncd_cpu_high", "wlc_rf_util_high", "wlc_radius_pending_high"],
        ),
        (
            "f5_bigip",
            [
                # TMM CPU, Fans, /var & /shared Disks, HA Heartbeat/Mirror
                "1.3.6.1.4.1.3375.2.1.8.2.3.1.37.0",
                "1.3.6.1.4.1.3375.2.1.8.2.3.1.39.0",
                "1.3.6.1.4.1.3375.2.1.3.2.1.2.1.2.1",
                "1.3.6.1.4.1.3375.2.1.7.3.2.1.9.1",
                "1.3.6.1.4.1.3375.2.1.7.3.2.1.9.2",
                "1.3.6.1.4.1.3375.2.1.14.3.10.0",
                "1.3.6.1.4.1.3375.2.1.14.3.11.0",
                # LTM Monitors, Min Active Members, CPS, SNAT, Persistence, GTM
                "1.3.6.1.4.1.3375.2.2.5.1.2.1.15.1",
                "1.3.6.1.4.1.3375.2.2.5.6.2.1.6.1",
                "1.3.6.1.4.1.3375.2.2.5.6.2.1.11.1",
                "1.3.6.1.4.1.3375.2.1.1.2.1.80.0",
                "1.3.6.1.4.1.3375.2.2.9.6.2.3.1.20.1",
                "1.3.6.1.4.1.3375.2.2.10.2.3.1.99.0",
                "1.3.6.1.4.1.3375.2.3.12.2.2.1.2.1",
                # SSL Cert Expiry & SSL TPS
                "1.3.6.1.4.1.3375.2.1.15.1.1.1.2",
                "1.3.6.1.4.1.3375.2.1.1.2.9.6.0",
                "1.3.6.1.4.1.3375.2.1.1.2.9.100.0",
                # IPsec S2S & F5 APM Remote Access VPN
                "1.3.6.1.4.1.3375.2.1.16.1.1.1.2",
                "1.3.6.1.4.1.3375.2.1.16.1.1.1.3",
                "1.3.6.1.4.1.3375.2.1.16.2.1.0",
                "1.3.6.1.4.1.3375.2.1.16.2.4.0",
                "1.3.6.1.4.1.3375.2.1.16.2.5.0",
                "1.3.6.1.4.1.3375.2.1.16.2.6.0",
                "1.3.6.1.4.1.3375.2.6.1.4.3.0",
                "1.3.6.1.4.1.3375.2.6.1.4.10.0",
                "1.3.6.1.4.1.3375.2.6.1.5.1.3.1",
                "1.3.6.1.4.1.3375.2.6.1.6.1.4.1",
            ],
            [
                "disk_var_full",
                "monitor_flap_storm",
                "ssl_cert_expiring",
                "ipsec_s2s_tunnel_down",
                "vpn_lease_pool_exhaustion",
                "vpn_aaa_idp_failure",
            ],
            [
                "f5_high_tmm_cpu",
                "f5_var_disk_high",
                "f5_pool_min_members",
                "f5_ssl_cert_60d",
                "f5_ssl_cert_30d",
                "f5_ssl_cert_14d",
                "f5_ssl_tps_high",
                "f5_vpn_ccu_high",
                "f5_vpn_lease_pool_high",
                "f5_ike_auth_spike",
            ],
        ),
    ],
)
def test_vendor_profile_monitoring_parameters(
    profile_id: str,
    required_oids: list[str],
    required_scenarios: list[str],
    required_thresholds: list[str],
):
    profiles = load_all_profiles(PROFILES_DIR)
    prof = profiles[profile_id]
    store = prof.build_oid_store()

    for oid in required_oids:
        assert store.get_entry(oid) is not None, f"{profile_id}: missing required OID {oid}"

    scenario_ids = {s.id for s in prof.scenarios}
    for sc_id in required_scenarios:
        assert sc_id in scenario_ids, f"{profile_id}: missing required scenario {sc_id}"

    threshold_ids = {t.id for t in prof.thresholds}
    for th_id in required_thresholds:
        assert th_id in threshold_ids, f"{profile_id}: missing required threshold {th_id}"
