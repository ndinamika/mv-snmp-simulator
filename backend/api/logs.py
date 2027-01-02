"""REST endpoints for inspecting rotating application and SNMP NMS traffic log files."""

from __future__ import annotations

import asyncio
from collections import deque
from pathlib import Path
from typing import Literal

from fastapi import APIRouter, HTTPException, Query, Request
from fastapi.responses import PlainTextResponse

from backend.logging_config import get_logging_info

router = APIRouter(prefix="/api/logs", tags=["logs"])


def _read_tail_lines(log_path: Path, lines: int) -> list[str]:
    """Read the last N lines of a log file using bounded reverse-block reads."""
    with log_path.open("rb") as fh:
        fh.seek(0, 2)
        file_size = fh.tell()
        if file_size == 0:
            return []
        chunk_size = 65536
        pos = file_size
        chunks: list[bytes] = []
        newline_count = 0
        while pos > 0 and newline_count <= lines:
            read_size = min(chunk_size, pos)
            pos -= read_size
            fh.seek(pos)
            data = fh.read(read_size)
            chunks.append(data)
            newline_count += data.count(b"\n")
        raw = b"".join(reversed(chunks)).decode("utf-8", errors="replace")
        return list(deque((line.rstrip("\r") for line in raw.splitlines()), maxlen=lines))


@router.get("/status")
async def logging_status(request: Request):
    """Return active log level, file paths, and PySNMP debug configuration."""
    info = dict(get_logging_info())
    mgr = request.app.state.manager
    info["mode"] = mgr.sim_mode
    if mgr.sim_mode == "hub":
        info["agents"] = sorted(mgr.remote_agent_urls.keys())
    return info


@router.get("/tail")
async def tail_log_file(
    request: Request,
    file: Literal["snmp_traffic", "simulator"] = "snmp_traffic",
    lines: int = Query(default=200, ge=1, le=2000),
    agent: str = Query(default="", description="Optional remote device/agent ID in hub mode"),
):
    """Return the last N lines of the selected rotating log file."""
    mgr = request.app.state.manager
    if agent and mgr.sim_mode == "hub":
        try:
            return await mgr.tail_agent_log(agent, file=file, lines=lines)
        except KeyError as exc:
            raise HTTPException(status_code=404, detail=str(exc)) from exc
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc

    info = get_logging_info()
    key = "snmp_traffic_log" if file == "snmp_traffic" else "simulator_log"
    path_str = info.get(key)
    if not path_str:
        raise HTTPException(status_code=404, detail="File logging is disabled")
    log_path = Path(str(path_str))
    if not log_path.exists():
        return {"file": file, "path": str(log_path), "count": 0, "lines": []}

    tail = await asyncio.to_thread(_read_tail_lines, log_path, lines)
    return {"file": file, "path": str(log_path), "count": len(tail), "lines": tail}


@router.get("/download")
async def download_log_file(
    request: Request,
    file: Literal["snmp_traffic", "simulator"] = "snmp_traffic",
    max_lines: int = Query(default=5000, ge=1, le=20000),
    agent: str = Query(default="", description="Optional remote device/agent ID in hub mode"),
):
    """Download recent lines of the selected rotating log file as plain text."""
    mgr = request.app.state.manager
    if agent and mgr.sim_mode == "hub":
        try:
            data = await mgr.tail_agent_log(agent, file=file, lines=min(max_lines, 2000))
        except KeyError as exc:
            raise HTTPException(status_code=404, detail=str(exc)) from exc
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc
        content = "\n".join(data.get("lines", [])) + ("\n" if data.get("lines") else "")
        safe_agent = "".join(c for c in agent if c.isalnum() or c in ("-", "_")) or "agent"
        return PlainTextResponse(
            content=content,
            headers={
                "Content-Disposition": f'attachment; filename="{safe_agent}_{file}.log"'
            },
        )

    info = get_logging_info()
    key = "snmp_traffic_log" if file == "snmp_traffic" else "simulator_log"
    path_str = info.get(key)
    if not path_str:
        raise HTTPException(status_code=404, detail="File logging is disabled")
    log_path = Path(str(path_str))
    if not log_path.exists():
        content = ""
    else:
        lines = await asyncio.to_thread(_read_tail_lines, log_path, max_lines)
        content = "\n".join(lines) + ("\n" if lines else "")
    return PlainTextResponse(
        content=content,
        headers={"Content-Disposition": f'attachment; filename="{file}.log"'},
    )
