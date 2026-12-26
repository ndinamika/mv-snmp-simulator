"""Tests for snmpwalk -On / .snmprec profile importer and REST import endpoint."""

from __future__ import annotations

from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from backend.main import create_app
from backend.simulation.profile_loader import load_all_profiles
from backend.simulation.walk_importer import convert_walk_to_profile

SAMPLE_SNMPWALK = """
# Captured from lab firewall
.1.3.6.1.2.1.1.1.0 = STRING: "Palo Alto Networks PA-440 firewall
PAN-OS 11.1.2"
.1.3.6.1.2.1.1.2.0 = OID: .1.3.6.1.4.1.25461.2.3.52
.1.3.6.1.2.1.1.3.0 = Timeticks: (987654) 2:44:36.54
.1.3.6.1.2.1.1.4.0 = ""
.1.3.6.1.2.1.1.5.0 = STRING: "pa-lab-01.corp.local"
.1.3.6.1.2.1.1.7.0 = INTEGER: 78
.1.3.6.1.2.1.2.1.0 = INTEGER: 2
.1.3.6.1.2.1.2.2.1.2.1 = STRING: "ethernet1/1"
.1.3.6.1.2.1.2.2.1.5.1 = Gauge32: 1000000000
.1.3.6.1.2.1.2.2.1.8.1 = INTEGER: up(1)
.1.3.6.1.2.1.2.2.1.8.2 = INTEGER: down(2)
.1.3.6.1.2.1.2.2.1.10.1 = Counter32: 123456
.1.3.6.1.2.1.31.1.1.1.6.1 = Counter64: 987654321012
.1.3.6.1.2.1.15.3.1.7.198.51.100.1 = IpAddress: 198.51.100.1
.1.3.6.1.2.1.2.2.1.6.1 = Hex-STRING: 00 1B 17 01 02 03
.1.3.6.1.2.1.1.5.0 = STRING: "duplicate-ignored"
.1.3.6.1.4.1.25461.99.1 = No Such Object available on this agent at this OID
End of MIB
"""

SAMPLE_SNMPREC = """
1.3.6.1.2.1.1.1.0|4|Linux router 6.6.0 x86_64
1.3.6.1.2.1.1.2.0|6|1.3.6.1.4.1.8072.3.2.10
1.3.6.1.2.1.1.3.0|67|42000
1.3.6.1.2.1.1.5.0|4x|6c696e75782d3031
1.3.6.1.2.1.1.7.0|2|72
1.3.6.1.2.1.2.2.1.5.1|66|1000000000
1.3.6.1.2.1.2.2.1.10.1|65|55500
1.3.6.1.2.1.31.1.1.1.6.1|70|99999999999
1.3.6.1.2.1.15.3.1.7.10.0.0.2|64|10.0.0.2
"""


def test_convert_snmpwalk_parses_types_multiline_and_vendor():
    res = convert_walk_to_profile(profile_id="pa_440_test", content=SAMPLE_SNMPWALK)
    assert res.detected_format == "snmpwalk"
    assert res.profile.vendor == "Palo Alto"
    assert res.profile.sys_object_id == "1.3.6.1.4.1.25461.2.3.52"
    assert res.oid_count == 15
    assert res.skipped_lines >= 2  # No Such Object + End of MIB
    assert any("duplicate" in w.lower() for w in res.warnings)

    store = res.profile.build_oid_store()
    descr = store.get_entry("1.3.6.1.2.1.1.1.0")
    assert descr is not None and "PAN-OS 11.1.2" in descr.value and "\n" in descr.value

    uptime = store.get_entry("1.3.6.1.2.1.1.3.0")
    assert uptime is not None and uptime.generator is not None and uptime.generator.kind == "uptime"

    if_status = store.get_entry("1.3.6.1.2.1.2.2.1.8.1")
    assert if_status is not None and if_status.value == 1

    sys_name = store.get_entry("1.3.6.1.2.1.1.5.0")
    assert sys_name is not None and sys_name.value == "pa-lab-01.corp.local" and sys_name.writable

    assert any(m.key == "if_health" for m in res.profile.headline_metrics)


def test_convert_snmprec_parses_ber_tags_and_hex_string():
    res = convert_walk_to_profile(profile_id="linux_box", content=SAMPLE_SNMPREC)
    assert res.detected_format == "snmprec"
    assert res.profile.vendor == "Linux / Net-SNMP"
    assert res.oid_count == 9
    assert res.skipped_lines == 0

    store = res.profile.build_oid_store()
    assert store.get_entry("1.3.6.1.2.1.1.5.0").value == "linux-01"
    assert store.get_entry("1.3.6.1.2.1.31.1.1.1.6.1").value_type == "Counter64"
    assert store.get_entry("1.3.6.1.2.1.15.3.1.7.10.0.0.2").value == "10.0.0.2"


def test_convert_walk_rejects_empty_and_invalid_input():
    with pytest.raises(ValueError):
        convert_walk_to_profile("bad_empty", "   \n# comment only\n")
    with pytest.raises(ValueError):
        convert_walk_to_profile("../escape", SAMPLE_SNMPWALK)


def test_import_profile_rest_endpoint(tmp_path: Path):
    profiles_dir = tmp_path / "profiles"
    config_dir = tmp_path / "config"
    profiles_dir.mkdir()
    config_dir.mkdir()

    app = create_app(
        profiles_dir=profiles_dir,
        config_dir=config_dir,
        enable_trap_receiver=False,
    )
    with TestClient(app) as client:
        resp = client.post(
            "/api/profiles/import",
            json={
                "profile_id": "pa_lab",
                "content": SAMPLE_SNMPWALK,
                "device_type": "Firewall",
            },
        )
        assert resp.status_code == 200
        body = resp.json()
        assert body["id"] == "pa_lab"
        assert body["vendor"] == "Palo Alto"
        assert body["device_type"] == "Firewall"
        assert body["oid_count"] == 15
        assert (profiles_dir / "pa_lab.yaml").exists()

        # Conflict without overwrite
        conflict = client.post(
            "/api/profiles/import",
            json={"profile_id": "pa_lab", "content": SAMPLE_SNMPREC, "overwrite": False},
        )
        assert conflict.status_code == 409

        # Overwrite succeeds
        replaced = client.post(
            "/api/profiles/import",
            json={"profile_id": "pa_lab", "content": SAMPLE_SNMPREC, "overwrite": True},
        )
        assert replaced.status_code == 200
        assert replaced.json()["format"] == "snmprec"
        assert replaced.json()["oid_count"] == 9


def test_all_builtin_profiles_have_valid_trap_refs():
    profiles = load_all_profiles(Path("profiles"))
    assert len(profiles) == 6
    for pid, prof in profiles.items():
        trap_ids = {t.id for t in prof.traps}
        for sc in prof.scenarios:
            assert sc.trap_template_id in trap_ids, f"{pid}/{sc.id} missing fault trap"
            if sc.id != "ap_auth_fail":
                assert sc.recovery_trap_template_id in trap_ids, (
                    f"{pid}/{sc.id} missing recovery trap"
                )
        for rule in prof.thresholds:
            assert rule.trap_template_id in trap_ids, f"{pid}/{rule.id} missing trap"
            if rule.recovery_trap_template_id:
                assert rule.recovery_trap_template_id in trap_ids, (
                    f"{pid}/{rule.id} missing recovery trap"
                )
