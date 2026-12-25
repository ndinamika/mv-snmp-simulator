"""Unit tests for .agents/skills/pr-fix-loop/scripts/pr_status.py."""

from __future__ import annotations

import importlib.util
from pathlib import Path
from typing import Any

REPO_ROOT = Path(__file__).resolve().parents[1]


def _load_pr_status() -> Any:
    script_path = REPO_ROOT / ".agents" / "skills" / "pr-fix-loop" / "scripts" / "pr_status.py"
    spec = importlib.util.spec_from_file_location("pr_status", script_path)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


pr_status = _load_pr_status()


def test_find_latest_ai_review_skips_empty_human_approval() -> None:
    reviews = [
        {"body": "<!-- ai-pr-review -->\nOld review", "commit_id": "1111111aaaa"},
        {"body": "<!-- ai-pr-review -->\nNewest AI review", "commit_id": "2222222bbbb"},
        {"body": "", "commit_id": "2222222bbbb"},
    ]
    latest = pr_status.find_latest_ai_review(reviews)
    assert latest is not None
    assert "Newest AI review" in latest["body"]
    assert latest["commit_id"].startswith("2222222")


def test_summarize_pr_status_tracks_checks_and_gates() -> None:
    pr_data = {
        "number": 19,
        "title": "feat: test",
        "state": "OPEN",
        "mergedAt": None,
        "headRefName": "feat/test",
        "headRefOid": "abcdef1234567",
        "labels": [{"name": "needs-human-review"}, {"name": "ai-review:changes-requested"}],
        "statusCheckRollup": [
            {"name": "Backend Tests (pytest)", "status": "COMPLETED", "conclusion": "SUCCESS", "detailsUrl": "https://example/1"},
            {"name": "Validate Profiles & Config", "status": "COMPLETED", "conclusion": "FAILURE", "detailsUrl": "https://example/2"},
            {"name": "AI PR Review", "status": "IN_PROGRESS", "conclusion": "", "detailsUrl": "https://example/3"},
        ],
    }
    reviews = [{"body": "<!-- ai-pr-review -->\n## Automated PR Review\nBlocking issue", "commit_id": "abcdef1234567"}]
    summary = pr_status.summarize_pr_status(pr_data, reviews)

    assert summary["head_sha"] == "abcdef1"
    assert summary["needs_human_review"] is True
    assert summary["ai_changes_requested"] is True
    assert summary["failing_checks"] == ["Validate Profiles & Config"]
    assert summary["pending_checks"] == ["AI PR Review"]

    rendered = pr_status.format_summary(summary)
    assert "HUMAN REVIEW REQUIRED" in rendered
    assert "Validate Profiles & Config" in rendered
    assert "Newest" not in rendered
    assert "Blocking issue" in rendered
