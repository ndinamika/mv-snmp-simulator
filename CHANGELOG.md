# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [1.1.0] - 2027-01-02

### Added
- Five-option Web UI color scheme switcher with CSS theme tokens (`frontend/src/utils/themes.ts`).
- Installable Python CLI entrypoint (`mv-snmp-simulator`) in `pyproject.toml` and `backend/main.py` with `--host`, `--port`, `--mode`, `--profiles-dir`, `--config-dir`, `--log-level`, and `--version` flags, plus unit tests (`tests/test_cli.py`).
- Frontend unit test suite using Vitest covering `oidDecode`, `snmpCli`, `routing`, `pollEvents`, and `themes` utilities (`npm --prefix frontend test`).
- Cross-platform CI compatibility matrix (Ubuntu Python 3.11/3.12 + Windows Python 3.13) and PR Docker image build verification in `.github/workflows/ci.yml`.
- Expanded SNMP monitoring OID coverage across Check Point, Cisco (Router, Switch, WLC), and F5 BIG-IP/VPN vendor profiles, backed by automated coverage tests (`tests/test_monitoring_coverage.py`).
- Per-send trap targeting, polished trap labels in Trap Studio, and BGP hex encoding support.

### Changed
- Upgraded frontend stack to React 19, Vite 8, Tailwind CSS 4 (`@tailwindcss/vite`), Vitest 5, and TypeScript 7, along with updated backend and GitHub Actions dependencies.

### Fixed
- Isolated SNMPv3 INFORM engine instances and scoped SNMPv2c `communityIndex` per trap target to prevent cross-target collisions.

## [1.0.0] - 2027-01-01

### Added
- Multi-vendor SNMPv2c and SNMPv3 (USM `authPriv`) agent simulator built on Python `asyncio`, FastAPI, and PySNMP 7.
- Six out-of-the-box YAML vendor profiles: Cisco Router (IOS-XE), Cisco Switch (Catalyst 9300), Cisco WLC (Catalyst 9800), Cisco Firepower ASA/FTD, F5 BIG-IP LTM, and Check Point Quantum Gaia.
- Interactive React + TypeScript Web Dashboard with Device Workbench, Fleet Overview, OID Browser, Quick Controls, Fault Injection Scenarios, Trap Studio, Poll Monitor, and YAML Profile Editor.
- `snmpwalk` / `.snmprec` profile importer, runtime device state persistence, and single-IP UDP 161 mode switching.
- Optional Multi-IP Docker Compose hub-and-agent architecture (`sim-hub` + dedicated container IPs on UDP 161).
- Rotating NMS traffic (`snmp_traffic.log`) and application (`simulator.log`) logs with live UI/API tailing.
- Optional control-plane authentication (`SIM_ADMIN_TOKEN`, `SIM_AGENT_TOKEN`) and validated CORS allowlist (`SIM_CORS_ORIGINS`).
- GitHub Actions release workflow (`.github/workflows/release.yml`) to verify tests/builds, publish multi-arch (`linux/amd64`, `linux/arm64`) Docker images to GHCR, and create GitHub Releases on `v*.*.*` tags.
- Live Web Dashboard screenshots (`docs/images/`), Mermaid architecture diagram, GHCR Docker quick start, and Zabbix / LibreNMS / Prometheus `snmp_exporter` integration guide in `README.md`.
- Open-source governance and community documentation (`LICENSE`, `SECURITY.md`, `CONTRIBUTING.md`, `CODE_OF_CONDUCT.md`, `CHANGELOG.md`, `.env.example`).
- GitHub Issue templates (bug report, feature request, vendor profile), Pull Request template, and Dependabot configuration.
- Complete package metadata in `pyproject.toml` and `frontend/package.json`, plus license, security, and trademark disclaimers in `README.md`.

### Changed
- Standardized user-facing project naming to **MV SNMP Simulator** across repository guidelines, scripts, and docstrings.
