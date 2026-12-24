"""Unit tests for .github/scripts/validate_profiles.py and pr_review.py."""

from __future__ import annotations

import importlib.util
from pathlib import Path
from typing import Any

REPO_ROOT = Path(__file__).resolve().parents[1]


def _load_script(name: str, filename: str) -> Any:
    script_path = REPO_ROOT / ".github" / "scripts" / filename
    spec = importlib.util.spec_from_file_location(name, script_path)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


validate_profiles = _load_script("validate_profiles", "validate_profiles.py")
pr_review = _load_script("pr_review", "pr_review.py")


def test_repo_profiles_and_configs_are_valid() -> None:
    errors = validate_profiles.validate_repo(REPO_ROOT)
    assert errors == []


def test_validate_profile_flags_bad_oid_duplicates_and_refs(tmp_path: Path) -> None:
    profile = tmp_path / "bad.yaml"
    profile.write_text(
        """
metadata:
  profile: bad_dev
oids:
  - oid: "1.3.6.1.2.1.1.1.0"
    type: OctetString
    value: "ok"
  - oid: "1.3.6.1.2.1.1.1.0"
    type: Integer32
    value: "not-an-int"
  - oid: "not.a.valid.oid"
    type: IpAddress
    value: "999.0.0.1"
headline_metrics:
  - key: missing
    oid: "1.3.6.1.2.1.9.9.9.0"
scenarios:
  - id: s1
    actions:
      - oid: "1.3.6.1.2.1.8.8.8.0"
        value: 1
    trap_template_id: missing_trap
""",
        encoding="utf-8",
    )
    pname, errors = validate_profiles.validate_profile_file(profile)
    assert pname == "bad_dev"
    joined = "\n".join(errors)
    assert "duplicate OID" in joined
    assert "expected integer" in joined
    assert "invalid dotted OID" in joined
    assert "not found in profile 'oids'" in joined
    assert "missing_trap" in joined


def test_validate_devices_flags_port_conflict_and_missing_profile(tmp_path: Path) -> None:
    cfg = tmp_path / "devices.yaml"
    cfg.write_text(
        """
devices:
  - id: d1
    profile: known_prof
    bind_ip: "0.0.0.0"
    port: 1161
    auto_start: true
  - id: d2
    profile: missing_prof
    bind_ip: "0.0.0.0"
    port: 1161
    auto_start: true
""",
        encoding="utf-8",
    )
    errors = validate_profiles.validate_devices_config(cfg, {"known_prof"})
    joined = "\n".join(errors)
    assert "UDP port conflict" in joined
    assert "missing_prof" in joined


def test_pr_review_diff_filtering_and_truncation() -> None:
    files = [
        {"filename": "frontend/package-lock.json", "status": "modified", "patch": "@@ huge @@"},
        {"filename": "backend/main.py", "status": "modified", "additions": 2, "deletions": 1, "patch": "+a\n-b"},
        {"filename": "frontend/src/App.tsx", "status": "modified", "additions": 10, "deletions": 0, "patch": "x" * 500},
    ]
    diff, truncated, skipped = pr_review.filter_and_truncate_diff(files, max_chars=250)
    assert skipped == ["frontend/package-lock.json"]
    assert "backend/main.py" in diff
    assert truncated is True


def test_pr_review_instruction_selection_and_sensitive_paths() -> None:
    changed = ["backend/api/devices.py", "profiles/cisco_router.yaml", "docker-compose.yml"]
    inst_names = {p.name for p in pr_review.select_instruction_files(REPO_ROOT, changed)}
    assert "copilot-instructions.md" in inst_names
    assert "pr-review.instructions.md" in inst_names
    assert "backend.instructions.md" in inst_names
    assert "profiles.instructions.md" in inst_names
    assert "frontend.instructions.md" not in inst_names

    sensitive = pr_review.detect_sensitive_files(changed)
    assert sensitive == ["docker-compose.yml"]


def test_pr_review_parse_json_and_format_markdown() -> None:
    fenced = """```json
    {
      "verdict": "REQUEST_CHANGES",
      "risk_summary": "Touches SNMP SET validation.",
      "findings": [
        {
          "severity": "High / Blocking",
          "file": "backend/snmp/store.py",
          "line": "42",
          "message": "Unhandled ValueError on invalid OID",
          "suggestion": "Validate via parse_oid first"
        }
      ]
    }
    ```"""
    parsed = pr_review.parse_review_json(fenced)
    assert parsed["verdict"] == "REQUEST_CHANGES"
    assert len(parsed["findings"]) == 1

    md = pr_review.format_review_markdown(
        parsed,
        model="openai/gpt-4o",
        blocking_mode=False,
        truncated=False,
        skipped_files=["frontend/package-lock.json"],
        sensitive_files=["docker-compose.yml"],
    )
    assert "advisory-only" in md
    assert "Changes Requested / Fix Before Merge" in md
    assert "Human Review Recommended" in md
    assert "`backend/snmp/store.py:42`" in md


def test_pr_review_parse_non_json_falls_back_to_comment() -> None:
    parsed = pr_review.parse_review_json("plain text review without json")
    assert parsed["verdict"] == "COMMENT"
    assert "plain text review" in parsed["raw_note"]


def test_pr_review_extracts_json_after_preamble() -> None:
    text = 'Brief analysis here.\n{"verdict": "APPROVE", "risk_summary": "Low risk.", "findings": []}'
    parsed = pr_review.parse_review_json(text)
    assert parsed["verdict"] == "APPROVE"
    assert parsed["risk_summary"] == "Low risk."


def test_pr_review_resolve_chat_completions_url() -> None:
    assert (
        pr_review.resolve_chat_completions_url("https://generativelanguage.googleapis.com/v1beta/openai/")
        == "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions"
    )
    assert (
        pr_review.resolve_chat_completions_url("https://api.openai.com/v1/chat/completions")
        == "https://api.openai.com/v1/chat/completions"
    )
    assert (
        pr_review.resolve_chat_completions_url("")
        == "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions"
    )
