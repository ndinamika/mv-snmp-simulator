# Agent Guidelines — NetSim SNMP Simulator

Follow [.github/copilot-instructions.md](.github/copilot-instructions.md) and scoped rules under `.github/instructions/` (`backend.instructions.md`, `frontend.instructions.md`, `profiles.instructions.md`, `pr-review.instructions.md`).

## CI/CD & PR Workflow
- Use the workspace skill [.agents/skills/pr-fix-loop/SKILL.md](.agents/skills/pr-fix-loop/SKILL.md) when building features, fixing bugs, addressing `boxcompute-feedback` issues, or iterating on PR feedback.
- Never commit directly to `main`; always branch from `origin/main`, run local checks (`validate_profiles.py`, `pytest -v`, and `npm --prefix frontend run build` if touching `frontend/`), and open a PR.
- Cap automated CI/review fix iterations at **3 rounds** before escalating to the user.
- Always require human approval before merging PRs labeled `needs-human-review` (changes to `config/`, `.github/workflows/`, `docker-compose.yml`, or `Dockerfile`).
