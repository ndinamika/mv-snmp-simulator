"""REST endpoints for inspecting rotating application and SNMP NMS traffic log files."""

from __future__ import annotations

from collections import deque
from pathlib import Path
from typing import Literal

from fastapi import APIRouter, HTTPException, Query

from backend.logging_config import get_logging_info

router = APIRouter(prefix="/api/logs", tags=["logs"])


@router.get("/status")
async def logging_status():
    """Return active log level, file paths, and PySNMP debug configuration."""
    return get_logging_info()


@router.get("/tail")
async def tail_log_file(
    file: Literal["snmp_traffic", "simulator"] = "snmp_traffic",
    lines: int = Query(default=200, ge=1, le=2000),
):
    """Return the last N lines of the selected rotating log file."""
    info = get_logging_info()
    key = "snmp_traffic_log" if file == "snmp_traffic" else "simulator_log"
    path_str = info.get(key)
    if not path_str:
        raise HTTPException(status_code=404, detail="File logging is disabled")
    log_path = Path(str(path_str))
    if not log_path.exists():
        return {"file": file, "path": str(log_path), "lines": []}

    with log_path.open("r", encoding="utf-8", errors="replace") as fh:
        tail = list(deque((line.rstrip("\r\n") for line in fh), maxlen=lines))
    return {"file": file, "path": str(log_path), "count": len(tail), "lines": tail}
