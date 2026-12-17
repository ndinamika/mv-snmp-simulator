---
applyTo: "**"
excludeAgent: "cloud-agent"
---

# Pull Request Code Review Guidelines

Evaluate every pull request to determine whether it is **safe to approve and merge** or **requires fixes/changes first**.

## Review Verdict & Summary Format
In your review overview, clearly state:
1. **Verdict**:
   - **Safe to Approve / Merge** — no blocking issues found.
   - **Changes Requested / Fix Before Merge** — one or more blocking issues must be resolved first.
2. **Summary of Risk**: Briefly note what areas were modified (backend, SNMP engine, frontend, YAML profiles, Docker/CI) and any merge risks.
3. **Actionable Findings**: Group findings by severity (`High / Blocking`, `Medium`, `Low / Nit`). Provide concrete fix suggestions on the relevant lines.

## Blocking Criteria (Do NOT Approve if Present)
Flag as **High / Blocking** and recommend fixes before merging if any of the following exist:
- **Security vulnerabilities**: path traversal (e.g. unsanitized profile/log file names), command/shell injection, unsafe YAML deserialization (`yaml.load` instead of `yaml.safe_load`), unintended secret exposure, or broken input validation.
- **Correctness bugs & regressions**: unhandled exceptions on valid requests, race conditions, broken `asyncio` lifecycle (leaked tasks/sockets, blocking I/O on the event loop), or broken SNMPv2c/v3 protocol handling.
- **Breaking contract changes**: incompatible REST API/WebSocket payload changes without updating `frontend/src/api/client.ts` and affected components, or invalid YAML/OID schemas in `profiles/` or `config/`.
- **Build or test breakage**: TypeScript compile errors, missing imports, invalid syntax, or behavioral backend changes lacking updated `pytest` coverage in `tests/`.
- **Cross-platform / Docker breakage**: hard-coded OS paths or assumptions that break Windows native mode, Linux native mode, or `docker-compose.yml` multi-IP mode.

## Non-Blocking Criteria (Safe to Approve with Notes)
Treat style nits, minor naming improvements, optional refactors, and documentation polish as **Low / Non-blocking**—do not block an otherwise safe PR solely for stylistic preferences.

## Review Style
- Be concise, specific, and evidence-based; reference exact symbols, lines, and failure modes.
- Avoid speculative comments when behavior is already handled elsewhere in the diff or codebase.
- Prefer direct code suggestions when a fix is small and unambiguous.
