#!/usr/bin/env python3
"""Live native-mode E2E verification suite for NetSim SNMP Simulator."""

from __future__ import annotations

import argparse
import asyncio
import json
import os
import subprocess
import sys
import time
import urllib.error
import urllib.request
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

SYS_DESCR_OID = "1.3.6.1.2.1.1.1.0"
SYS_OBJECT_ID = "1.3.6.1.2.1.1.2.0"
SYS_NAME_OID = "1.3.6.1.2.1.1.5.0"
SYSTEM_SUBTREE = "1.3.6.1.2.1.1"

AUTH_PROTO_NAMES = {
    "NONE": "usmNoAuthProtocol",
    "MD5": "usmHMACMD5AuthProtocol",
    "SHA": "usmHMACSHAAuthProtocol",
    "SHA224": "usmHMAC128SHA224AuthProtocol",
    "SHA256": "usmHMAC192SHA256AuthProtocol",
    "SHA384": "usmHMAC256SHA384AuthProtocol",
    "SHA512": "usmHMAC384SHA512AuthProtocol",
}
PRIV_PROTO_NAMES = {
    "NONE": "usmNoPrivProtocol",
    "DES": "usmDESPrivProtocol",
    "AES128": "usmAesCfb128Protocol",
    "AES192": "usmAesCfb192Protocol",
    "AES256": "usmAesCfb256Protocol",
}


def detect_commit_sha(repo_dir: Path) -> str:
    try:
        proc = subprocess.run(
            ["git", "-C", str(repo_dir), "rev-parse", "--short", "HEAD"],
            check=True,
            capture_output=True,
            text=True,
        )
        return proc.stdout.strip()
    except Exception:
        return "unknown"


def detect_log_anomalies(lines: list[str], ignore_patterns: tuple[str, ...] = ()) -> list[str]:
    anomalies: list[str] = []
    for line in lines:
        if any(pat in line for pat in ignore_patterns):
            continue
        if "Traceback (most recent call last)" in line or " ERROR " in line or "[ERROR]" in line:
            anomalies.append(line.strip()[:240])
    return anomalies


def summarize_report(checks: list[dict[str, Any]], *, commit_sha: str, base_url: str, log_anomalies: list[str] | None = None) -> dict[str, Any]:
    passed = sum(1 for c in checks if c["status"] == "pass")
    failed = sum(1 for c in checks if c["status"] == "fail")
    skipped = sum(1 for c in checks if c["status"] == "skip")
    anomalies = list(log_anomalies or [])
    overall = "PASS" if failed == 0 else "FAIL"
    return {
        "commit_sha": commit_sha,
        "timestamp": datetime.now(timezone.utc).isoformat(),
        "base_url": base_url,
        "overall": overall,
        "passed": passed,
        "failed": failed,
        "skipped": skipped,
        "checks": checks,
        "log_anomalies": anomalies,
    }


def render_feedback_issue_body(report: dict[str, Any]) -> str:
    lines = [
        f"BoxCompute native E2E verification reported **{report['overall']}** on commit `{report['commit_sha']}`.",
        "",
        f"- **Target:** `{report['base_url']}`",
        f"- **Timestamp (UTC):** `{report['timestamp']}`",
        f"- **Counts:** {report['passed']} passed, {report['failed']} failed, {report['skipped']} skipped",
        "",
        "## Failed Checks",
    ]
    failures = [c for c in report["checks"] if c["status"] == "fail"]
    if not failures:
        lines.append("None.")
    else:
        for item in failures:
            lines.append(f"- **{item['name']}** ({item.get('severity', 'P1')}): {item['detail']}")

    if report.get("log_anomalies"):
        lines.extend(["", "## Log Anomalies (`simulator.log`)"])
        for entry in report["log_anomalies"][:15]:
            lines.append(f"- `{entry}`")

    lines.extend([
        "",
        "## Requested Next Step",
        "Reproduce locally, add/update a regression test in `tests/`, and open a PR referencing this issue (`Fixes #<id>`).",
    ])
    return "\n".join(lines) + "\n"


def _http_request(url: str, *, method: str = "GET", token: str = "", body: dict[str, Any] | None = None, timeout: int = 10) -> tuple[int, str, str]:
    headers = {"User-Agent": "netsim-e2e-boxcompute"}
    if token:
        headers["Authorization"] = f"Bearer {token}"
    data = None
    if body is not None:
        data = json.dumps(body).encode("utf-8")
        headers["Content-Type"] = "application/json"
    req = urllib.request.Request(url, data=data, headers=headers, method=method)
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        return resp.status, resp.headers.get("Content-Type", ""), resp.read().decode("utf-8", errors="replace")


def _http_json(url: str, *, method: str = "GET", token: str = "", body: dict[str, Any] | None = None, timeout: int = 10) -> Any:
    _, _, raw = _http_request(url, method=method, token=token, body=body, timeout=timeout)
    return json.loads(raw) if raw.strip() else None


def _load_device_credentials(repo_dir: Path) -> dict[str, dict[str, Any]]:
    local_cfg = repo_dir / "config" / "devices.local.yaml"
    cfg_path = local_cfg if local_cfg.exists() else (repo_dir / "config" / "devices.yaml")
    if not cfg_path.exists():
        return {}
    try:
        import yaml  # type: ignore
    except ImportError:
        return {}
    data = yaml.safe_load(cfg_path.read_text(encoding="utf-8")) or {}
    out: dict[str, dict[str, Any]] = {}
    for dev in data.get("devices") or []:
        if isinstance(dev, dict) and dev.get("id"):
            out[str(dev["id"])] = dev
    return out


async def _snmp_op(
    op: str,
    *,
    host: str,
    port: int,
    oid: str,
    community: str = "public",
    v3_user: dict[str, Any] | None = None,
    timeout: float = 2.0,
    retries: int = 1,
) -> tuple[str | None, str | None, str | None]:
    """Return (oid_str, value_str, error_str) using PySNMP v3arch asyncio."""
    from pysnmp.hlapi.v3arch.asyncio import (
        CommunityData,
        ContextData,
        ObjectIdentity,
        ObjectType,
        SnmpEngine,
        UdpTransportTarget,
        UsmUserData,
        get_cmd,
        next_cmd,
    )
    import pysnmp.hlapi.v3arch.asyncio as hlapi

    engine = SnmpEngine()
    try:
        if v3_user is not None:
            auth_proto = getattr(hlapi, AUTH_PROTO_NAMES.get(str(v3_user.get("auth_protocol", "SHA")), "usmHMACSHAAuthProtocol"))
            priv_proto = getattr(hlapi, PRIV_PROTO_NAMES.get(str(v3_user.get("priv_protocol", "AES128")), "usmAesCfb128Protocol"))
            auth_key = v3_user.get("auth_key") or None
            priv_key = v3_user.get("priv_key") or None
            auth_data = UsmUserData(
                str(v3_user["username"]),
                authKey=auth_key,
                privKey=priv_key,
                authProtocol=auth_proto,
                privProtocol=priv_proto,
            )
        else:
            auth_data = CommunityData(community, mpModel=1)

        target = await UdpTransportTarget.create((host, port), timeout=timeout, retries=retries)
        cmd = get_cmd if op == "get" else next_cmd
        err_indication, err_status, err_index, var_binds = await cmd(
            engine,
            auth_data,
            target,
            ContextData(),
            ObjectType(ObjectIdentity(oid)),
        )
        if err_indication:
            return None, None, str(err_indication)
        if err_status:
            return None, None, f"{err_status.prettyPrint()} at {err_index}"
        if not var_binds:
            return None, None, "Empty varBinds response"
        rb_oid, rb_val = var_binds[0]
        return str(rb_oid), str(rb_val.prettyPrint()), None
    finally:
        engine.close_dispatcher()


def run_suite(
    *,
    base_url: str,
    snmp_host: str,
    repo_dir: Path,
    token: str = "",
) -> dict[str, Any]:
    checks: list[dict[str, Any]] = []
    commit_sha = detect_commit_sha(repo_dir)
    base = base_url.rstrip("/")

    def record(name: str, status: str, detail: str, *, severity: str = "P1", latency_ms: int | None = None) -> None:
        entry: dict[str, Any] = {"name": name, "status": status, "severity": severity, "detail": detail}
        if latency_ms is not None:
            entry["latency_ms"] = latency_ms
        checks.append(entry)

    # 1. HTTP / UI / Docs checks
    for label, path, expect_substr in (
        ("web-ui-root", "/", "root"),
        ("api-docs", "/docs", "swagger"),
    ):
        t0 = time.monotonic()
        try:
            code, _, body = _http_request(f"{base}{path}", token=token)
            ms = int((time.monotonic() - t0) * 1000)
            if code == 200 and expect_substr.lower() in body.lower():
                record(label, "pass", f"HTTP {code}", severity="P0", latency_ms=ms)
            else:
                record(label, "fail", f"HTTP {code}, expected '{expect_substr}' in response", severity="P0", latency_ms=ms)
        except Exception as exc:
            record(label, "fail", str(exc), severity="P0")

    # 2. Logging & Trap receiver status
    try:
        log_status = _http_json(f"{base}/api/logs/status", token=token)
        record("api-logs-status", "pass", f"mode={log_status.get('mode')} level={log_status.get('level')}", severity="P1")
    except Exception as exc:
        record("api-logs-status", "fail", str(exc), severity="P1")

    try:
        rx = _http_json(f"{base}/api/traps/receiver/status", token=token)
        if rx.get("enabled") and rx.get("running"):
            record("trap-receiver-status", "pass", f"running on UDP {rx.get('port')}", severity="P0")
        elif not rx.get("enabled"):
            record("trap-receiver-status", "skip", "trap receiver disabled in config", severity="P1")
        else:
            record("trap-receiver-status", "fail", f"enabled but not running: {rx}", severity="P0")
    except Exception as exc:
        record("trap-receiver-status", "fail", str(exc), severity="P0")

    # Capture baseline simulator.log tail count to detect fresh anomalies
    baseline_sim_lines: set[str] = set()
    try:
        tail = _http_json(f"{base}/api/logs/tail?file=simulator&lines=200", token=token) or {}
        baseline_sim_lines = set(tail.get("lines") or [])
    except Exception:
        pass

    # 3. Devices list + SNMPv2c / v3 checks
    devices: list[dict[str, Any]] = []
    try:
        devices = _http_json(f"{base}/api/devices", token=token) or []
        if devices:
            record("api-devices-list", "pass", f"{len(devices)} device(s) returned", severity="P0")
        else:
            record("api-devices-list", "fail", "No devices returned by /api/devices", severity="P0")
    except Exception as exc:
        record("api-devices-list", "fail", str(exc), severity="P0")

    creds_by_id = _load_device_credentials(repo_dir)
    first_running_device: dict[str, Any] | None = None

    for dev in devices:
        dev_id = str(dev.get("id", "unknown"))
        port = int(dev.get("port", 0))
        running = bool(dev.get("running"))
        if not running:
            record(f"snmp:{dev_id}", "fail", f"device not running (port={port})", severity="P0")
            continue
        if first_running_device is None:
            first_running_device = dev

        dev_cfg = creds_by_id.get(dev_id, {})
        read_comm = str((dev_cfg.get("snmp_v2") or {}).get("read_community") or "public")
        v3_users = dev_cfg.get("snmp_v3_users") or []

        # v2c GET sysDescr.0
        t0 = time.monotonic()
        _, val, err = asyncio.run(_snmp_op("get", host=snmp_host, port=port, oid=SYS_DESCR_OID, community=read_comm))
        ms = int((time.monotonic() - t0) * 1000)
        if err or not val:
            record(f"snmpv2c-get:{dev_id}", "fail", err or "empty sysDescr.0", severity="P0", latency_ms=ms)
        else:
            record(f"snmpv2c-get:{dev_id}", "pass", f"sysDescr.0={val[:60]}", severity="P0", latency_ms=ms)

        # v2c GET sysObjectID.0
        _, val, err = asyncio.run(_snmp_op("get", host=snmp_host, port=port, oid=SYS_OBJECT_ID, community=read_comm))
        if err or not val:
            record(f"snmpv2c-sysobjectid:{dev_id}", "fail", err or "empty sysObjectID.0", severity="P1")
        else:
            record(f"snmpv2c-sysobjectid:{dev_id}", "pass", f"sysObjectID.0={val}", severity="P1")

        # v2c GETNEXT 1.3.6.1.2.1.1
        roid, val, err = asyncio.run(_snmp_op("next", host=snmp_host, port=port, oid=SYSTEM_SUBTREE, community=read_comm))
        if err or not roid or not roid.startswith(f"{SYSTEM_SUBTREE}."):
            record(f"snmpv2c-getnext:{dev_id}", "fail", err or f"unexpected next OID: {roid}", severity="P1")
        else:
            record(f"snmpv2c-getnext:{dev_id}", "pass", f"next={roid}", severity="P1")

        # v3 authPriv GET sysName.0
        if v3_users:
            user = v3_users[0]
            t0 = time.monotonic()
            _, val, err = asyncio.run(_snmp_op("get", host=snmp_host, port=port, oid=SYS_NAME_OID, v3_user=user))
            ms = int((time.monotonic() - t0) * 1000)
            if err or not val:
                record(f"snmpv3-authpriv:{dev_id}", "fail", err or "empty sysName.0", severity="P0", latency_ms=ms)
            else:
                record(f"snmpv3-authpriv:{dev_id}", "pass", f"sysName.0={val[:40]}", severity="P0", latency_ms=ms)
        else:
            record(f"snmpv3-authpriv:{dev_id}", "skip", "no SNMPv3 user in config/devices.yaml", severity="P1")

    # 4. Scenario trigger -> trap check -> recover
    if first_running_device is not None:
        dev_id = str(first_running_device["id"])
        try:
            scenarios = _http_json(f"{base}/api/devices/{dev_id}/scenarios", token=token) or []
            dests = _http_json(f"{base}/api/traps/destinations", token=token) or []
            builtin_enabled = any(d.get("id") == "builtin-v2c" and d.get("enabled") for d in dests)
            before_logs = _http_json(f"{base}/api/traps/logs?limit=200", token=token) or []
            before_ids = {t.get("id") or f"{t.get('timestamp')}:{t.get('trap_oid')}" for t in before_logs}

            chosen = next((s for s in scenarios if s.get("trap_template_id")), scenarios[0] if scenarios else None)
            if not chosen:
                record("scenario-roundtrip", "skip", f"no scenarios on {dev_id}", severity="P1")
            else:
                sc_id = str(chosen["id"])
                try:
                    _http_json(
                        f"{base}/api/devices/{dev_id}/scenarios/{sc_id}/trigger",
                        method="POST",
                        token=token,
                        body={},
                    )
                    record("scenario-trigger", "pass", f"triggered {dev_id}/{sc_id}", severity="P1")

                    if chosen.get("trap_template_id") and builtin_enabled:
                        matched = False
                        for _ in range(10):
                            time.sleep(0.3)
                            after_logs = _http_json(f"{base}/api/traps/logs?limit=200", token=token) or []
                            for t in after_logs:
                                key = t.get("id") or f"{t.get('timestamp')}:{t.get('trap_oid')}"
                                if key not in before_ids and t.get("direction") == "inbound":
                                    matched = True
                                    break
                            if matched:
                                break
                        if matched:
                            record("trap-loopback-inbound", "pass", f"inbound trap observed for {dev_id}/{sc_id}", severity="P0")
                        else:
                            record("trap-loopback-inbound", "fail", f"no inbound trap received within 3s for {dev_id}/{sc_id}", severity="P0")
                    else:
                        record("trap-loopback-inbound", "skip", "builtin-v2c disabled or scenario has no trap template", severity="P1")
                finally:
                    try:
                        _http_json(
                            f"{base}/api/devices/{dev_id}/scenarios/{sc_id}/recover",
                            method="POST",
                            token=token,
                            body={},
                        )
                        record("scenario-recover", "pass", f"recovered {dev_id}/{sc_id}", severity="P1")
                    except Exception as exc:
                        record("scenario-recover", "fail", f"failed to recover {dev_id}/{sc_id}: {exc}", severity="P1")
        except Exception as exc:
            record("scenario-roundtrip", "fail", str(exc), severity="P1")

    # 5. Wrong-community negative auth check + traffic log check
    if first_running_device is not None:
        dev_id = str(first_running_device["id"])
        port = int(first_running_device["port"])
        _, _, err = asyncio.run(
            _snmp_op("get", host=snmp_host, port=port, oid=SYS_DESCR_OID, community="wrong-e2e-community", timeout=1.0, retries=0)
        )
        if err:
            record("snmpv2c-auth-reject", "pass", f"rejected bad community ({err})", severity="P0")
        else:
            record("snmpv2c-auth-reject", "fail", "bad community unexpectedly succeeded", severity="P0")

        time.sleep(0.2)
        try:
            traffic = _http_json(f"{base}/api/logs/tail?file=snmp_traffic&lines=80", token=token) or {}
            tlines = traffic.get("lines") or []
            if any("AUTH_FAIL" in line for line in tlines):
                record("log-auth-fail-recorded", "pass", "AUTH_FAIL recorded in snmp_traffic.log", severity="P1")
            else:
                record("log-auth-fail-recorded", "fail", f"AUTH_FAIL missing from last {len(tlines)} lines of snmp_traffic.log", severity="P1")
        except Exception as exc:
            record("log-auth-fail-recorded", "fail", str(exc), severity="P1")

    # 6. Check simulator.log for new ERROR / Traceback lines emitted during the E2E run
    log_anomalies: list[str] = []
    try:
        tail_after = _http_json(f"{base}/api/logs/tail?file=simulator&lines=200", token=token) or {}
        new_lines = [line for line in (tail_after.get("lines") or []) if line not in baseline_sim_lines]
        log_anomalies = detect_log_anomalies(new_lines)
        if log_anomalies:
            record("simulator-log-clean", "fail", f"{len(log_anomalies)} new ERROR/Traceback line(s) in simulator.log", severity="P1")
        else:
            record("simulator-log-clean", "pass", "no new ERROR/Traceback lines during run", severity="P1")
    except Exception as exc:
        record("simulator-log-clean", "skip", f"could not inspect simulator.log: {exc}", severity="P2")

    return summarize_report(checks, commit_sha=commit_sha, base_url=base, log_anomalies=log_anomalies)


def main() -> int:
    parser = argparse.ArgumentParser(description="Run live native-mode E2E checks against NetSim SNMP Simulator.")
    parser.add_argument("--base-url", default="http://127.0.0.1:8080", help="Simulator HTTP base URL")
    parser.add_argument("--snmp-host", default="127.0.0.1", help="Target host for SNMP UDP polls")
    parser.add_argument("--repo-dir", default=str(Path(__file__).resolve().parents[1]), help="Path to repo containing config/devices.yaml")
    parser.add_argument("--report", default="", help="Optional path to write JSON report")
    parser.add_argument("--issue-body", default="", help="Optional path to write GitHub issue markdown on failure")
    args = parser.parse_args()

    token = os.environ.get("SIM_ADMIN_TOKEN", "").strip()
    report = run_suite(
        base_url=args.base_url,
        snmp_host=args.snmp_host,
        repo_dir=Path(args.repo_dir),
        token=token,
    )

    rendered = json.dumps(report, indent=2)
    if args.report:
        Path(args.report).write_text(rendered + "\n", encoding="utf-8")
    print(rendered)

    if args.issue_body and report["failed"] > 0:
        Path(args.issue_body).write_text(render_feedback_issue_body(report), encoding="utf-8")

    return 0 if report["failed"] == 0 else 1


if __name__ == "__main__":
    raise SystemExit(main())
