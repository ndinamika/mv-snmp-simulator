# MV SNMP Simulator — Multi-Vendor Polling & Trap Simulator

[![CI](https://github.com/ndinamika/mv-snmp-simulator/actions/workflows/ci.yml/badge.svg)](https://github.com/ndinamika/mv-snmp-simulator/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![Python 3.11+](https://img.shields.io/badge/python-3.11%2B-blue.svg)](https://www.python.org/downloads/)
[![Node 18+](https://img.shields.io/badge/node-18%2B-brightgreen.svg)](https://nodejs.org/)

An interactive **SNMPv2c & SNMPv3 (USM authPriv)** simulator with a live Web Dashboard, REST API, WebSocket monitoring stream, one-click fault injection scenarios, and editable YAML profiles covering **Cisco**, **F5 BIG-IP**, and **Check Point**.

## Live Web Dashboard

| Fleet Overview (6 Simulated Multi-Vendor Agents) | Device Workbench (Live Controls, Faults & OIDs) |
|---|---|
| ![MV SNMP Simulator Fleet Overview](docs/images/fleet-overview.png) | ![MV SNMP Simulator Device Workbench](docs/images/device-workbench.png) |

## Architecture Overview

```mermaid
flowchart LR
  NMS["NMS / Poller<br/>(Zabbix, LibreNMS, Prometheus, snmpwalk)"]
  UI["Web Dashboard / REST API<br/>(React + FastAPI :8080 & /ws)"]

  subgraph Standalone["Standalone Mode (Single Process)"]
    HUB1["SimulatorManager + Trap Receiver<br/>(UDP :1160 or :162)"]
    A1["6+ SNMPv2c/v3 Agents<br/>(UDP :1161–:1166 or single :161)"]
    HUB1 <--> A1
  end

  subgraph Docker["Optional Multi-IP Docker Compose Mode"]
    HUB2["sim-hub (:8080, Trap Rx :162)<br/>172.28.0.10"]
    C1["Agent Containers (:161 each)<br/>172.28.0.11 – 172.28.0.16"]
    HUB2 <-->|"Internal HTTP :9000"| C1
  end

  UI <--> HUB1
  UI <--> HUB2
  NMS <-->|"SNMP GET / WALK / SET / TRAP"| A1
  NMS <-->|"SNMP GET / WALK / SET / TRAP"| C1
```

## Out-of-the-Box Simulated Devices

| Device ID | Vendor | Role | Platform | Local UDP Port | Docker IP (Port 161) |
|---|---|---|---|---:|---|
| `cisco-rtr-01` | Cisco | Router | Catalyst 8300 / ISR 4451 (IOS-XE) | `1161` | `172.28.0.11:161` |
| `cisco-sw-01` | Cisco | Switch | Catalyst 9300-48P (StackWise + PoE) | `1162` | `172.28.0.12:161` |
| `cisco-wlc-01` | Cisco | WLC | Catalyst 9800-40 Wireless Controller | `1163` | `172.28.0.13:161` |
| `cisco-fw-01` | Cisco | Firewall | Firepower 2130 ASA/FTD | `1164` | `172.28.0.14:161` |
| `f5-lb-01` | F5 | Load Balancer | BIG-IP i5800 LTM | `1165` | `172.28.0.15:161` |
| `cp-fw-01` | Check Point | Firewall | Quantum 6600 (Gaia R81.20) | `1166` | `172.28.0.16:161` |

## Default SNMP Credentials

- **SNMPv2c**: Read community `public`, Write community `private`
- **SNMPv3**: User `snmpadmin`, Auth `SHA` (`AuthPass123!`), Priv `AES128` (`PrivPass123!`)
- All credentials and EngineIDs can be modified live in the Web UI or `config/devices.yaml`.

> **Security Notice (Lab & Testing Tool):** Default SNMP credentials are intentional test fixtures, and the HTTP/WebSocket control plane listens on `0.0.0.0:8080` without authentication unless `SIM_ADMIN_TOKEN` is set. Before exposing the simulator on a shared network, configure `SIM_ADMIN_TOKEN` (see `.env.example`) or bind `SIM_BIND_HOST=127.0.0.1`. See [SECURITY.md](SECURITY.md) for deployment hardening and vulnerability reporting.

## Supported Platforms & System Requirements

Runs natively on **Windows**, **Linux**, and **macOS** (pure Python `asyncio` backend + static React build, no database required).

### Hardware Specs

| Mode | Minimum | Recommended | Typical Runtime Footprint |
|---|---|---|---|
| **Native (Windows / Linux)** — 6 default devices in 1 process | **1 vCPU**, **512 MB RAM**, **1 GB disk** | **2 vCPU**, **1 GB RAM**, **2 GB disk** | ~80–150 MB RAM, <2% CPU idle *(one-time `npm run build` peaks at ~400 MB RAM)* |
| **Docker Compose (Multi-IP)** — 1 hub + 6 device containers | **2 vCPU**, **1 GB RAM**, **2 GB disk** | **2 vCPU**, **2 GB RAM**, **4 GB disk** | ~450–650 MB RAM total (~65–90 MB per container) |

### Software Prerequisites
- **Native**: Python **3.11+** (tested on 3.13) and Node.js **18+** (Node is only needed once to build `frontend/dist`, not at runtime).
- **Docker Mode**: Docker Engine + Docker Compose v2 (no local Python or Node installation needed).

### Scaling Notes
- **Native mode**: Each additional simulated device uses ~5–10 MB RAM (**50+ devices** run comfortably on a 2 vCPU / 2 GB RAM Linux VM).
- **SNMPv3 (`authPriv` AES/SHA)** uses slightly more CPU than SNMPv2c under heavy polling bursts; allocate **2+ vCPUs** if your NMS polls dozens of devices every few seconds over SNMPv3.

## Quick Start (Docker — Prebuilt Image)

```bash
docker run --rm -p 8080:8080 -p 1160-1166:1160-1166/udp \
  ghcr.io/ndinamika/mv-snmp-simulator:latest
```

Then open **http://localhost:8080** in your browser (Swagger API docs at **http://localhost:8080/docs**).

## Quick Start (Windows)

```powershell
.\start.ps1
```

Then open **http://localhost:8080** in your browser (Swagger API docs at **http://localhost:8080/docs**).

## Quick Start (Linux)

```bash
git clone https://github.com/ndinamika/mv-snmp-simulator.git
cd mv-snmp-simulator
python3 -m venv .venv && source .venv/bin/activate
pip install -r requirements.txt
npm --prefix frontend ci && npm --prefix frontend run build
python -m backend.main
# Or install as a CLI command:
# pip install -e . && mv-snmp-simulator --host 0.0.0.0 --port 8080
```

Then open **http://localhost:8080** (or `http://<server-ip>:8080`).

## Networking & SNMP Port Modes (UDP 161 / 162 vs. Custom Ports)

Most monitoring systems (NMS) default to **UDP 161** for SNMP polling and **UDP 162** for SNMP traps, and map each monitored device to a **unique IP address**.

> **Important Limitation (1 IP + Standard UDP 161/162):** An operating system only allows **one** SNMP agent to bind to `<Server-IP>:161` at a time, and traps sent from a single-IP host all share that same source IP. Therefore, on a server with **1 IP address using standard UDP 161/162**, you can only run **1 active simulated device at a time**.

Choose the deployment mode that matches your monitoring server and available IP addresses:

| Mode | Host IPs Needed | Polling Port | Traps (to NMS) | Concurrent Devices | Best For |
|---|---:|---|---|---|---|
| **Single-IP, Standard Ports (1 at a time)** | **1 IP** | `UDP 161` | `UDP 162` (from host IP) | **1 active** (switch in UI) | Most NMS platforms on a 1-IP Windows/Linux server |
| **Single-IP, Custom Ports** *(default)* | **1 IP** | `UDP 1161–1166` | `UDP 162` (shared host IP) | **All 6+** | Local dev or NMS tools supporting custom SNMP ports |
| **Multi-IP, Standard Ports** | **1 IP per device** | `UDP 161` | `UDP 162` | **All 6+** | Full multi-device NMS testing on standard port 161 |

### Using Standard Ports (UDP 161 / 162) on a Single-IP Server (1 Device at a Time)

1. **Free UDP 161 on the host**: Ensure the OS built-in SNMP service (e.g., Windows `SNMP` Service or Linux `snmpd`) is stopped/disabled.
2. **Allow firewall traffic**: Open **inbound UDP 161** (for NMS polling) and **outbound UDP 162** (for traps to your NMS), plus **TCP 8080** if accessing the Web UI remotely.
3. **Switch to Standard Port 161 mode**: Click **Port 161** in the sidebar footer (or on the optional **Multi-Device Fleet** page), or set `port: 161` in `config/devices.yaml` with `auto_start: true` on only one device.
4. **Configure your NMS trap destination**: In `config/trap_destinations.yaml` (or **Trap Studio** in the Web UI), set `host` to your monitoring server's IP, `port: 162`, and `enabled: true`.
5. **Switch devices in one click**: Select any device from the **Device Workbench** dropdown and click **Activate on UDP :161** — the simulator automatically stops the currently active agent and binds UDP `161` to the newly selected device.
   - *Tip:* Because the IP address stays the same, trigger a **Rescan / Rediscover** on your NMS after switching devices so it updates the cached `sysObjectID`, interfaces, and SNMPv3 `EngineID`.

### Optional Multi-IP Mode (All 6 Devices Simultaneously on Port 161)

- **Windows / Linux (Native with Secondary IPs)**: Assign one IP per device to the server's NIC (e.g., `10.0.1.51`–`10.0.1.56`), then set each device's `bind_ip` to its assigned IP and `port: 161` in `config/devices.yaml`. *(Note: outbound traps currently use the OS default outbound interface IP.)*
- **Linux (Docker Compose Multi-IP)**:

```bash
docker compose up -d --build
```

Each simulated device runs on its own IP (`172.28.0.11` – `172.28.0.16`) listening on standard **UDP port 161**, controlled centrally via `http://localhost:8080`.

> **Tip**: Linux is recommended for Docker Multi-IP mode when testing with an external NMS, because the Docker bridge subnet is natively routable from the host and can also be switched to `macvlan` for direct LAN IPs. On Windows Docker Desktop, container IPs are isolated inside the WSL2 VM unless your NMS also runs in Docker.

## Example `snmpwalk` Commands

```bash
# SNMPv2c walk of Cisco Router
snmpwalk -v2c -c public 127.0.0.1:1161 1.3.6.1.2.1.1

# SNMPv3 authPriv walk of F5 BIG-IP LTM
snmpwalk -v3 -u snmpadmin -l authPriv -a SHA -A "AuthPass123!" -x AES -X "PrivPass123!" 127.0.0.1:1165 1.3.6.1.4.1.3375

# SNMPv2c GET Check Point ClusterXL HA state
snmpget -v2c -c public 127.0.0.1:1166 1.3.6.1.4.1.2620.1.5.6.0
```

## Connecting Your NMS (Zabbix / LibreNMS / Prometheus)

- **Zabbix**: Add a Host with an **SNMP interface** pointing to `<simulator-host>` on port `1161` (or `161` in Single-IP Port 161 / Docker Multi-IP mode), set `SNMPv2` community `public` or `SNMPv3` (`snmpadmin`, `SHA` / `AuthPass123!`, `AES128` / `PrivPass123!`), and attach standard Cisco IOS / F5 BIG-IP / Check Point templates.
- **LibreNMS**: Run `lnms device:add <simulator-ip> --v2c -c public --port=1161` (or `--v3` with `authPriv`, `SHA`, `AES`). Trigger a rediscovery after switching devices in Single-IP Port 161 mode.
- **Prometheus `snmp_exporter`**: Point a scrape target at `<simulator-ip>:1161` using the standard `if_mib` or vendor module in `snmp.yml`:
  ```yaml
  scrape_configs:
    - job_name: mv-snmp-simulator
      static_configs:
        - targets: ["127.0.0.1:1161", "127.0.0.1:1165", "127.0.0.1:1166"]
      metrics_path: /snmp
      params:
        auth: [public_v2]
        module: [if_mib]
  ```

## Updating an Existing Installation

The helper scripts automatically stash and restore local edits (such as `config/devices.yaml` or custom `profiles/`), pull the latest changes, update Python dependencies, and rebuild the React UI:

**Windows (Native):**
```powershell
.\update.ps1        # Update only
.\update.ps1 -Start # Update and launch immediately
```

**Linux / macOS (Native):**
```bash
chmod +x update.sh
./update.sh
```

**Docker Compose (Multi-IP):**
```bash
./update.sh --docker
# Or manually:
git pull && docker compose up -d --build
```

## Logging & NMS Troubleshooting

The simulator writes both console logs and rotating log files (default `logs/`, 10 MB × 5 backups; mounted per-container under `./logs/<service>/` in Docker Compose):

- **`logs/snmp_traffic.log`**: Focused NMS ↔ Simulator traffic stream including source IP:port, SNMP version, community/USM username, security level, `GET`/`GETNEXT`/`GETBULK`/`SET` operations, OID misses (`NoSuchObject`/`NoSuchInstance`), failed `SET`s, outbound/inbound traps (with EngineID), VACM `ACCESS_DENIED`, and silent auth/USM `AUTH_FAIL` packets (wrong community, unknown v3 user, auth digest mismatch, priv decryption error).
- **`logs/simulator.log`**: Full application, API, device lifecycle, and SNMP logs.
- **Web UI & REST API**: Inspect live errors in **Poll Monitor** (with **Errors & Misses** filter and inline **Log File** tail viewer) or via `GET /api/logs/status` and `GET /api/logs/tail?file=snmp_traffic&lines=200`.

### Logging Environment Variables

| Variable | Default | Description |
|---|---|---|
| `SIM_LOG_DIR` | `./logs` | Directory for rotating log files |
| `SIM_LOG_LEVEL` | `INFO` | Log verbosity (`DEBUG`, `INFO`, `WARNING`, `ERROR`) |
| `SIM_LOG_TO_FILE` | `true` | Set to `false` to disable rotating file output |
| `SIM_LOG_MAX_BYTES` | `10485760` | Max size per log file before rotation (10 MB) |
| `SIM_LOG_BACKUP_COUNT` | `5` | Number of rotated backup files to retain |
| `SIM_PYSNMP_DEBUG` | *(empty)* | Optional PySNMP protocol debug flags (e.g. `secmod,msgproc,io` or `all`) |

### Security & Control-Plane Environment Variables

| Variable | Default | Description |
|---|---|---|
| `SIM_ADMIN_TOKEN` | *(empty)* | Optional API token protecting `/api/*` (via `X-API-Key` or `Authorization: Bearer`) and `/ws` (via `Sec-WebSocket-Protocol: netsim-token.<token>`, header, or legacy `?token=`). Static SPA serving strictly rejects path traversal outside `frontend/dist`. Prompts for unlock in the Web UI when set. |
| `SIM_AGENT_TOKEN` | `SIM_ADMIN_TOKEN` | Shared internal secret for `hub` ↔ `agent` control traffic (including `/api/traps/internal/*`) in Docker Compose mode. |
| `SIM_CORS_ORIGINS` | `http://localhost:8080,http://127.0.0.1:8080,http://localhost:5173,http://127.0.0.1:5173` | Comma-separated CORS allowlist (validated `http://`/`https://` origins or `*`). |

## Running Automated Tests

**Linux / macOS:**
```bash
pip install -r requirements-dev.txt
pytest -v
ruff check backend tests
mypy backend
npm --prefix frontend test
```

**Windows:**
```powershell
.\.venv\Scripts\python.exe -m pip install -r requirements-dev.txt
.\.venv\Scripts\python.exe -m pytest -v
npm --prefix frontend test
```

## Non-Root Linux (`systemd`) Tip for UDP 161 / 162

When running natively as a non-root user on Linux and binding privileged SNMP ports (`161`/`162`), grant only `CAP_NET_BIND_SERVICE` in your `systemd` unit rather than running as `root`:

```ini
[Service]
User=netsim
Group=netsim
WorkingDirectory=/opt/mv-snmp-simulator
ExecStart=/opt/mv-snmp-simulator/.venv/bin/python -m backend.main
AmbientCapabilities=CAP_NET_BIND_SERVICE
CapabilityBoundingSet=CAP_NET_BIND_SERVICE
NoNewPrivileges=true
```

## Contributing

Contributions, bug reports, and new vendor YAML profiles are welcome! Please read [CONTRIBUTING.md](CONTRIBUTING.md) and our [Code of Conduct](CODE_OF_CONDUCT.md) before opening a pull request. To report a security issue privately, see [SECURITY.md](SECURITY.md).

## License

This project is licensed under the **MIT License** — see [LICENSE](LICENSE) for details.

## Trademarks & Affiliation Disclaimer

Cisco, Catalyst, IOS-XE, Firepower, F5, BIG-IP, Check Point, Quantum, and Gaia are trademarks or registered trademarks of their respective owners. MV SNMP Simulator is an independent open-source testing and simulation tool and is not affiliated with, endorsed by, or sponsored by Cisco Systems, F5, or Check Point Software Technologies. All bundled device profiles contain synthetic lab data for NMS testing purposes.
