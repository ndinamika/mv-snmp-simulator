# Contributing to MV SNMP Simulator

Thank you for your interest in contributing! Contributions of bug fixes, tests, documentation improvements, UI enhancements, and new vendor YAML profiles are very welcome.

## Code of Conduct

This project adheres to the [Code of Conduct](CODE_OF_CONDUCT.md). By participating, you are expected to uphold this code.

## Development Setup

### Prerequisites

- **Python 3.11+** (tested on 3.13)
- **Node.js 18+** (tested on 20)
- **Git** (and optionally Docker + Docker Compose v2 for multi-IP testing)

### Local Environment

```bash
git clone https://github.com/ndinamika/mv-snmp-simulator.git
cd mv-snmp-simulator

# Backend virtual environment + dev tools
python3 -m venv .venv
source .venv/bin/activate   # Windows: .\.venv\Scripts\Activate.ps1
pip install -r requirements-dev.txt

# Frontend dependencies & build
npm --prefix frontend ci
npm --prefix frontend run build
```

Start the backend in one terminal (`python -m backend.main`) and, if working on the UI, run the Vite dev server in another (`npm --prefix frontend run dev`).

## Quality Checks

Before opening a pull request, run the same checks enforced by CI:

```bash
# 1. Validate all YAML profiles and configs
python .github/scripts/validate_profiles.py

# 2. Lint and type-check backend
ruff check backend tests
mypy backend

# 3. Run backend tests
pytest -v

# 4. Run frontend unit tests, type-check, and build (if touching frontend/)
npm --prefix frontend test
npm --prefix frontend run build

# 5. Validate Docker Compose syntax (if Docker is installed)
docker compose config --quiet
```

## Contributing New Vendor Profiles

Vendor device profiles live in `profiles/*.yaml`. When adding or editing a profile:

1. **Use synthetic data only:** Do not include real customer hostnames, public IPs (use RFC 1918 or RFC 5737 documentation ranges), serial numbers, or sensitive information.
2. **Valid OIDs & types:**
   - Every `oid` must be a valid dotted numeric OID string with no duplicates in the same profile.
   - Supported `type` values are `Integer32`, `Gauge32`, `Counter32`, `Counter64`, `TimeTicks`, `IpAddress`, `ObjectIdentifier`, and `OctetString`.
   - Default values must match their declared `type`.
3. **Cross-references:** Every OID referenced in `headline_metrics`, `controls`, or `scenarios` must exist in `oids`.
4. **Validate:** Run `python .github/scripts/validate_profiles.py` and test polling the profile with `snmpwalk` or `pytest`.

## Pull Request Process

1. Fork the repository and create a feature branch from `main` (e.g. `feat/arista-eos-profile` or `fix/snmpv3-engine-id`).
2. Keep pull requests focused on a single concern and preserve compatibility with Windows native mode, Linux/macOS native mode, and Docker Compose multi-IP mode.
3. Add or update unit/integration tests under `tests/` whenever modifying backend APIs, SNMP protocol behavior, OID storage, logging, or scenarios.
4. Use clear commit messages (Conventional Commits style such as `feat:`, `fix:`, `docs:`, `test:`, `ci:` is preferred).
5. Open a pull request against `main` and fill out the PR template checklist.

## Reporting Issues

- For bugs, feature requests, or vendor profile requests, use the GitHub Issue templates.
- For security vulnerabilities, please follow [SECURITY.md](SECURITY.md) instead of opening a public issue.
