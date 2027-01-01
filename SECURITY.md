# Security Policy

## Supported Versions

Security fixes are provided on the latest minor release on the `main` branch.

| Version | Supported |
|---|---|
| `1.x` (`main`) | Yes |
| `< 1.0` | No |

## Reporting a Vulnerability

Please **do not** report security vulnerabilities through public GitHub issues.

Instead, report them privately using GitHub Security Advisories:

- **GitHub Private Vulnerability Reporting:** https://github.com/ndinamika/mv-snmp-simulator/security/advisories/new

Please include as much of the following as possible:

- A description of the vulnerability and its potential impact
- Steps to reproduce or a proof-of-concept
- Affected version/commit SHA and deployment mode (`standalone`, `hub`, or `agent`)
- Any suggested mitigations or patches

We aim to acknowledge reports within **5 business days** and coordinate a fix and disclosure timeline with the reporter.

## Deployment & Operational Security Notes

MV SNMP Simulator is designed for **lab, development, and NMS testing environments**:

- **Control-plane authentication:** By default, `SIM_ADMIN_TOKEN` is unset and the HTTP/WebSocket control plane listens on `0.0.0.0:8080`. Before exposing the dashboard or API on a shared network, set a strong `SIM_ADMIN_TOKEN` (and `SIM_AGENT_TOKEN` in Docker Compose multi-IP mode), restrict `SIM_CORS_ORIGINS`, or bind `SIM_BIND_HOST=127.0.0.1` behind a reverse proxy with TLS.
- **Default SNMP lab credentials:** The sample device fleet in `config/devices.yaml` ships with well-known test credentials (`public`/`private`, `snmpadmin` / `AuthPass123!` / `PrivPass123!`). These are intentional lab fixtures and should be changed when simulating in shared testbeds.
- **Privileged ports (`161`/`162`):** Prefer running as a non-root user with `CAP_NET_BIND_SERVICE` (as configured in `Dockerfile` and documented in `README.md`) rather than running the process as `root`.
