# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added
- Open-source governance and community documentation (`LICENSE`, `SECURITY.md`, `CONTRIBUTING.md`, `CODE_OF_CONDUCT.md`, `CHANGELOG.md`, `.env.example`).
- GitHub Issue templates (bug report, feature request, vendor profile), Pull Request template, and Dependabot configuration.
- Complete package metadata in `pyproject.toml` and `frontend/package.json`, plus license, security, and trademark disclaimers in `README.md`.

## [1.0.0] - 2026-12-29

### Added
- Multi-vendor SNMPv2c and SNMPv3 (USM `authPriv`) agent simulator built on Python `asyncio`, FastAPI, and PySNMP 7.
- Six out-of-the-box YAML vendor profiles: Cisco Router (IOS-XE), Cisco Switch (Catalyst 9300), Cisco WLC (Catalyst 9800), Cisco Firepower ASA/FTD, F5 BIG-IP LTM, and Check Point Quantum Gaia.
- Interactive React + TypeScript Web Dashboard with Device Workbench, Fleet Overview, OID Browser, Quick Controls, Fault Injection Scenarios, Trap Studio, Poll Monitor, and YAML Profile Editor.
- `snmpwalk` / `.snmprec` profile importer, runtime device state persistence, and single-IP UDP 161 mode switching.
- Optional Multi-IP Docker Compose hub-and-agent architecture (`sim-hub` + dedicated container IPs on UDP 161).
- Rotating NMS traffic (`snmp_traffic.log`) and application (`simulator.log`) logs with live UI/API tailing.
- Optional control-plane authentication (`SIM_ADMIN_TOKEN`, `SIM_AGENT_TOKEN`) and validated CORS allowlist (`SIM_CORS_ORIGINS`).
