# NetSim SNMP — Multi-Vendor Polling & Trap Simulator

An interactive **SNMPv2c & SNMPv3 (USM authPriv)** simulator with a live Web Dashboard, REST API, WebSocket monitoring stream, one-click fault injection scenarios, and editable YAML profiles covering **Cisco**, **F5 BIG-IP**, and **Check Point**.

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

## Quick Start (Windows Local)

```powershell
.\start.ps1
```

Then open **http://localhost:8080** in your browser.
API docs (Swagger UI): **http://localhost:8080/docs**.

## Optional Multi-IP Docker Mode (Port 161 per Device)

```powershell
docker compose up --build
```

Each simulated device runs on its own IP (`172.28.0.11` – `172.28.0.16`) listening on standard **UDP port 161**, controlled centrally via `http://localhost:8080`.

## Example `snmpwalk` Commands

```bash
# SNMPv2c walk of Cisco Router
snmpwalk -v2c -c public 127.0.0.1:1161 1.3.6.1.2.1.1

# SNMPv3 authPriv walk of F5 BIG-IP LTM
snmpwalk -v3 -u snmpadmin -l authPriv -a SHA -A "AuthPass123!" -x AES -X "PrivPass123!" 127.0.0.1:1165 1.3.6.1.4.1.3375

# SNMPv2c GET Check Point ClusterXL HA state
snmpget -v2c -c public 127.0.0.1:1166 1.3.6.1.4.1.2620.1.5.6.0
```

## Running Automated Tests

```powershell
.\.venv\Scripts\python.exe -m pytest -v
```
