"""Runtime configuration for the SNMP Simulator."""

from __future__ import annotations

import os
from pathlib import Path

BASE_DIR = Path(__file__).resolve().parent.parent
PROFILES_DIR = Path(os.getenv("SIM_PROFILES_DIR", str(BASE_DIR / "profiles")))
CONFIG_DIR = Path(os.getenv("SIM_CONFIG_DIR", str(BASE_DIR / "config")))
FRONTEND_DIST_DIR = Path(os.getenv("SIM_FRONTEND_DIST", str(BASE_DIR / "frontend" / "dist")))

# SIM_MODE:
#   "standalone" -> Local single-process (UI + all agents on UDP 1161..1166 + built-in trap receiver on 1160)
#   "agent"      -> Docker single-device container (single SNMP agent on UDP 161 + internal control API on 9000)
#   "hub"        -> Docker UI & federated control plane (UI on 8080 + trap receiver on 162 + proxies to agents)
SIM_MODE = os.getenv("SIM_MODE", "standalone").lower()
SIM_AGENT_DEVICE_ID = os.getenv("SIM_AGENT_DEVICE_ID", "")
SIM_BIND_HOST = os.getenv("SIM_BIND_HOST", "0.0.0.0")
SIM_HTTP_PORT = int(os.getenv("SIM_HTTP_PORT", "8080"))
SIM_TRAP_RECEIVER_PORT = int(os.getenv("SIM_TRAP_RECEIVER_PORT", "1160"))
SIM_TRAP_RECEIVER_ENABLED = os.getenv("SIM_TRAP_RECEIVER_ENABLED", "true").lower() == "true"

# Comma-separated list of agent control URLs when SIM_MODE=hub, e.g.:
# "http://172.28.0.11:9000,http://172.28.0.12:9000"
SIM_HUB_AGENTS = [
    u.strip() for u in os.getenv("SIM_HUB_AGENTS", "").split(",") if u.strip()
]

# Control-plane security & CORS configuration
# When SIM_ADMIN_TOKEN is non-empty, all /api/* (except /api/health & /api/auth/status)
# and /ws connections require Authorization: Bearer <token>, X-API-Key: <token>, or ?token=<token>.
SIM_ADMIN_TOKEN = os.getenv("SIM_ADMIN_TOKEN", "").strip()
# Optional dedicated shared secret for hub <-> agent control traffic (falls back to SIM_ADMIN_TOKEN)
SIM_AGENT_TOKEN = os.getenv("SIM_AGENT_TOKEN", "").strip()
# Comma-separated CORS allowlist (defaults to local dashboard/dev origins; never '*' + credentials)
_DEFAULT_CORS_ORIGINS = [
    "http://localhost:8080",
    "http://127.0.0.1:8080",
    "http://localhost:5173",
    "http://127.0.0.1:5173",
]
_RAW_CORS_ORIGINS = os.getenv("SIM_CORS_ORIGINS", "").strip()


def validate_cors_origins(origins: list[str]) -> list[str]:
    validated: list[str] = []
    for origin in origins:
        cleaned = origin.strip()
        if not cleaned:
            continue
        if cleaned == "*" or cleaned.startswith("http://") or cleaned.startswith("https://"):
            validated.append(cleaned.rstrip("/") if cleaned != "*" else cleaned)
        else:
            raise ValueError(
                f"Invalid CORS origin {cleaned!r}: must be '*' or start with http:// or https://"
            )
    return validated


SIM_CORS_ORIGINS = (
    validate_cors_origins(_RAW_CORS_ORIGINS.split(","))
    if _RAW_CORS_ORIGINS
    else list(_DEFAULT_CORS_ORIGINS)
)

TELEMETRY_INTERVAL_SEC = float(os.getenv("SIM_TELEMETRY_INTERVAL", "1.0"))
MAX_POLL_LOG_SIZE = int(os.getenv("SIM_MAX_POLL_LOG", "500"))
MAX_TRAP_LOG_SIZE = int(os.getenv("SIM_MAX_TRAP_LOG", "500"))

# Logging & NMS troubleshooting configuration
LOG_DIR = Path(os.getenv("SIM_LOG_DIR", str(BASE_DIR / "logs")))
LOG_LEVEL = os.getenv("SIM_LOG_LEVEL", "INFO").upper()
LOG_TO_FILE = os.getenv("SIM_LOG_TO_FILE", "true").lower() == "true"
LOG_MAX_BYTES = int(os.getenv("SIM_LOG_MAX_BYTES", str(10 * 1024 * 1024)))
LOG_BACKUP_COUNT = int(os.getenv("SIM_LOG_BACKUP_COUNT", "5"))
# Optional comma-separated PySNMP debug flags (e.g. "secmod,msgproc,dsp,io" or "all")
PYSNMP_DEBUG = os.getenv("SIM_PYSNMP_DEBUG", "").strip()
