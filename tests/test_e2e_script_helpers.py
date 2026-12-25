"""Offline unit tests for helpers in scripts/e2e_boxcompute.py."""

from __future__ import annotations

import importlib.util
from pathlib import Path
from typing import Any

REPO_ROOT = Path(__file__).resolve().parents[1]


def _load_e2e_module() -> Any:
    script_path = REPO_ROOT / "scripts" / "e2e_boxcompute.py"
    spec = importlib.util.spec_from_file_location("e2e_boxcompute", script_path)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


e2e = _load_e2e_module()


def test_detect_log_anomalies_filters_error_and_traceback() -> None:
    lines = [
        "2026-12-25 10:00:00 INFO startup complete",
        "2026-12-25 10:00:01 ERROR unhandled packet error",
        "Traceback (most recent call last):",
        "2026-12-25 10:00:02 WARNING ignored",
    ]
    found = e2e.detect_log_anomalies(lines)
    assert len(found) == 2
    assert "ERROR" in found[0]
    assert "Traceback" in found[1]


def test_summarize_report_and_render_issue_body() -> None:
    checks = [
        {"name": "web-ui-root", "status": "pass", "severity": "P0", "detail": "HTTP 200"},
        {"name": "snmpv3-authpriv:f5-lb-01", "status": "fail", "severity": "P0", "detail": "timeout"},
        {"name": "trap-loopback-inbound", "status": "skip", "severity": "P1", "detail": "disabled"},
    ]
    report = e2e.summarize_report(
        checks,
        commit_sha="169b788",
        base_url="http://127.0.0.1:8080",
        log_anomalies=["ERROR boom"],
    )
    assert report["overall"] == "FAIL"
    assert report["passed"] == 1
    assert report["failed"] == 1
    assert report["skipped"] == 1

    body = e2e.render_feedback_issue_body(report)
    assert "FAIL" in body
    assert "`169b788`" in body
    assert "snmpv3-authpriv:f5-lb-01" in body
    assert "ERROR boom" in body
    assert "Fixes #<id>" in body
