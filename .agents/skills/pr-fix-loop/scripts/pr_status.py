#!/usr/bin/env python3
"""Print a clean, cross-platform summary of a PR's checks, labels, and latest AI review."""

from __future__ import annotations

import json
import subprocess
import sys
from typing import Any

AI_REVIEW_MARKER = "<!-- ai-pr-review -->"


def _run_gh_json(args: list[str]) -> Any:
    proc = subprocess.run(
        ["gh", *args],
        check=True,
        capture_output=True,
        text=True,
        encoding="utf-8",
    )
    return json.loads(proc.stdout) if proc.stdout.strip() else None


def find_latest_ai_review(reviews: list[dict[str, Any]]) -> dict[str, Any] | None:
    """Return the most recent review containing the AI PR review marker."""
    for review in reversed(reviews):
        body = review.get("body") or ""
        if AI_REVIEW_MARKER in body:
            return review
    return None


def summarize_pr_status(pr_data: dict[str, Any], reviews: list[dict[str, Any]]) -> dict[str, Any]:
    labels = sorted(lbl.get("name", "") for lbl in (pr_data.get("labels") or []) if lbl.get("name"))
    checks: list[dict[str, str]] = []
    failing_checks: list[str] = []
    pending_checks: list[str] = []

    for item in pr_data.get("statusCheckRollup") or []:
        name = str(item.get("name") or item.get("context") or "unknown")
        status = str(item.get("status") or "").upper()
        conclusion = str(item.get("conclusion") or item.get("state") or "").upper()
        outcome = conclusion if conclusion else status or "PENDING"
        url = str(item.get("detailsUrl") or item.get("targetUrl") or "")
        checks.append({"name": name, "outcome": outcome, "url": url})
        if outcome in {"FAILURE", "CANCELLED", "TIMED_OUT", "ERROR", "ACTION_REQUIRED"}:
            failing_checks.append(name)
        elif outcome in {"PENDING", "QUEUED", "IN_PROGRESS", "WAITING", "EXPECTED"}:
            pending_checks.append(name)

    ai_review = find_latest_ai_review(reviews)
    ai_body = (ai_review or {}).get("body", "")

    return {
        "number": pr_data.get("number"),
        "title": pr_data.get("title", ""),
        "state": pr_data.get("state", ""),
        "merged_at": pr_data.get("mergedAt"),
        "head_ref": pr_data.get("headRefName", ""),
        "head_sha": (pr_data.get("headRefOid") or "")[:7],
        "labels": labels,
        "needs_human_review": "needs-human-review" in labels,
        "ai_changes_requested": "ai-review:changes-requested" in labels,
        "ai_approved": "ai-review:approved" in labels,
        "checks": checks,
        "failing_checks": failing_checks,
        "pending_checks": pending_checks,
        "ai_review_commit": ((ai_review or {}).get("commit_id") or "")[:7],
        "ai_review_body": ai_body,
    }


def format_summary(summary: dict[str, Any]) -> str:
    lines = [
        f"PR #{summary['number']}: {summary['title']}",
        f"State: {summary['state']} | Branch: {summary['head_ref']} ({summary['head_sha']})",
        f"Labels: {', '.join(summary['labels']) if summary['labels'] else '(none)'}",
    ]
    if summary["needs_human_review"]:
        lines.append("Gate: HUMAN REVIEW REQUIRED (touches sensitive files)")
    if summary["ai_changes_requested"]:
        lines.append("Gate: AI review requested changes")
    if summary["failing_checks"]:
        lines.append(f"Failing checks: {', '.join(summary['failing_checks'])}")
    if summary["pending_checks"]:
        lines.append(f"Pending checks: {', '.join(summary['pending_checks'])}")

    lines.append("\nChecks:")
    if not summary["checks"]:
        lines.append("  (none reported)")
    for chk in summary["checks"]:
        suffix = f"  {chk['url']}" if chk["url"] else ""
        lines.append(f"  - [{chk['outcome']}] {chk['name']}{suffix}")

    lines.append("\nLatest AI Review:")
    if summary["ai_review_body"]:
        tag = f" (commit {summary['ai_review_commit']})" if summary["ai_review_commit"] else ""
        if tag:
            lines[-1] = f"\nLatest AI Review{tag}:"
        lines.append(summary["ai_review_body"].strip())
    else:
        lines.append("  (no AI review comment found yet)")

    return "\n".join(lines)


def main() -> int:
    if len(sys.argv) != 2 or not sys.argv[1].isdigit():
        print("Usage: python .agents/skills/pr-fix-loop/scripts/pr_status.py <pr_number>", file=sys.stderr)
        return 2

    pr_number = sys.argv[1]
    repo_info = _run_gh_json(["repo", "view", "--json", "nameWithOwner"])
    repo = repo_info["nameWithOwner"]

    pr_data = _run_gh_json(
        [
            "pr",
            "view",
            pr_number,
            "--json",
            "number,title,state,mergedAt,headRefName,headRefOid,labels,statusCheckRollup",
        ]
    )
    reviews = _run_gh_json(["api", f"repos/{repo}/pulls/{pr_number}/reviews"]) or []
    summary = summarize_pr_status(pr_data, reviews)
    print(format_summary(summary))
    return 1 if summary["failing_checks"] else 0


if __name__ == "__main__":
    raise SystemExit(main())
