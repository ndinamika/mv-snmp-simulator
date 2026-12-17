# Repository Instructions — NetSim SNMP Simulator

## Project Overview
Multi-vendor SNMPv2c & SNMPv3 (USM) polling and trap simulator with:
- **Backend**: Python 3.11+, FastAPI, `asyncio`, `pysnmp>=7.1.0`, Pydantic v2 (`backend/`)
- **Frontend**: React 18, TypeScript, Vite, Tailwind CSS (`frontend/`)
- **Profiles & Config**: Vendor device YAML profiles (`profiles/`) and device/trap configs (`config/`)
- **Tests**: `pytest` + `pytest-asyncio` (`tests/`, configured in `pytest.ini`)

## Key Commands
- Run backend tests: `pytest`
- Build frontend (type-check + bundle): `npm --prefix frontend run build`

## General Standards
- Keep PRs focused and preserve compatibility with both native mode (Windows/Linux/macOS) and Docker Compose multi-IP mode.
- Avoid blocking the `asyncio` event loop in backend handlers, telemetry loops, or SNMP instrumentation.
- Validate untrusted input (API payloads, file paths, YAML uploads, OID strings, SNMPv3 credentials).
- Never commit real secrets, private keys, or environment-specific credentials; default simulator lab credentials in `config/` and `README.md` are intentional test fixtures.
- Update or add tests in `tests/` whenever changing backend API routes, SNMP agent behavior, OID storage, logging, or scenarios.
