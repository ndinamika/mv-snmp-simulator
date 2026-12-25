---
name: pr-fix-loop
description: >-
  Runs the repository's Antigravity dev, PR submission, CI/AI-review feedback,
  and fix loop for mv-snmp-simulator. Use when implementing a feature, fixing a
  bug, picking up an open `boxcompute-feedback` GitHub Issue, opening or
  updating a pull request, or addressing CI failures and `ai-review:*` feedback
  until ready to merge.
---

# PR & Self-Improvement Fix Loop

Use this runbook to move cleanly from issue/task -> tested PR -> CI + Gemini review -> fix loop (max 3 rounds) -> merge gate.

## 1. Pick Up Work & Create a Branch

1. Check open BoxCompute feedback issues if starting a new iteration:
   ```text
   gh issue list --label boxcompute-feedback --state open
   ```
2. Fetch and branch from `origin/main` (never commit directly to `main`):
   ```text
   git fetch origin main
   git checkout -b <feat|fix>/<short-slug> origin/main
   ```

## 2. Implement & Run Local Gates

Follow [.github/copilot-instructions.md](../../../.github/copilot-instructions.md) and scoped rules under `.github/instructions/`. Before pushing, run:

- **Profiles & config:** `python .github/scripts/validate_profiles.py` *(Windows venv: `.\.venv\Scripts\python.exe`)*
- **Backend tests:** `pytest -v` *(add or update tests in `tests/` for backend/SNMP/API/script changes)*
- **Frontend build** *(when touching `frontend/`)*: `npm --prefix frontend run build`

## 3. Commit, Push & Open PR

1. Stage only intended files and commit with a clear conventional message (`feat:`, `fix:`, `ci:`, `docs:`).
2. Push the branch:
   ```text
   git push -u origin <branch>
   ```
3. Write the PR body to a temporary markdown file and pass `--body-file` (avoids PowerShell quote-escaping issues). Include `Fixes #<issue>` when resolving a `boxcompute-feedback` issue:
   ```text
   gh pr create --base main --head <branch> --title "<title>" --body-file <path>
   ```

## 4. Check CI & AI Review (Max 3 Fix Rounds)

Wait briefly for checks to finish (or check status on demand with `gh pr checks <pr> --watch`), then inspect everything in one command with the bundled helper:

```text
python .agents/skills/pr-fix-loop/scripts/pr_status.py <pr_number>
```

*Helper output includes PR state, labels (`ai-review:approved`, `ai-review:changes-requested`, `needs-human-review`), check conclusions/URLs, and the latest `<!-- ai-pr-review -->` review comment (ignoring empty human approval reviews).*

Handle each outcome:

- **CI job failed:** fetch logs with `gh run view <run-id> --log-failed`, fix the root cause, re-run local gates, commit, and push.
- **AI review says `ai-review:changes-requested` or lists `High / Blocking` findings:** verify each finding against the actual code (dismiss clear false positives briefly in a PR comment rather than making speculative changes). Fix valid issues, add regression tests, commit, and push.
- **Non-blocking `Low / Nit` items:** optional—do not churn the PR purely for stylistic nits.
- **Hard loop cap:** stop after **3 fix-and-push rounds** if checks or blocking findings still fail, and escalate to the user with exact links and root causes.

## 5. Merge Gate

- If the PR carries the **`needs-human-review`** label (touches `config/`, `.github/workflows/`, `docker-compose.yml`, or `Dockerfile`), **always stop for human approval before merging**.
- Otherwise, when all deterministic CI checks (`Backend Tests (pytest)`, `Frontend Build (TypeScript + Vite)`, `Validate Profiles & Config`) pass and no unresolved `High / Blocking` findings remain, report the PR summary and verdict (merge only when the user approves or explicitly requested auto-merge).
- **After merge to `main`:** trigger or run the post-merge BoxCompute E2E verification loop (Phase 3) against the new `main` commit SHA.
