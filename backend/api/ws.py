"""WebSocket endpoint streaming real-time SNMP polling events, traps, and telemetry."""

from __future__ import annotations

import asyncio
import secrets
from fastapi import APIRouter, WebSocket, WebSocketDisconnect

from backend.simulation.manager import SimulatorManager

router = APIRouter(tags=["websocket"])


def _extract_ws_token(websocket: WebSocket) -> str:
    query_token = websocket.query_params.get("token", "").strip()
    if query_token:
        return query_token
    auth_header = websocket.headers.get("authorization", "")
    if auth_header.lower().startswith("bearer "):
        return auth_header[7:].strip()
    return websocket.headers.get("x-api-key", "").strip()


@router.websocket("/ws")
async def websocket_stream(websocket: WebSocket):
    required_token = getattr(websocket.app.state, "admin_token", "")
    if required_token:
        provided = _extract_ws_token(websocket)
        if not provided or not secrets.compare_digest(provided, required_token):
            await websocket.close(code=4401, reason="Unauthorized")
            return

    await websocket.accept()
    mgr: SimulatorManager = websocket.app.state.manager
    queue = mgr.subscribe_ws()
    try:
        # Send initial snapshot immediately on connect
        devices = await mgr.list_devices()
        await websocket.send_json(
            {"type": "telemetry", "data": [d.model_dump() for d in devices]}
        )
        while True:
            try:
                msg = await asyncio.wait_for(queue.get(), timeout=25.0)
                await websocket.send_json(msg)
            except asyncio.TimeoutError:
                await websocket.send_json({"type": "ping"})
    except (WebSocketDisconnect, Exception):
        pass
    finally:
        mgr.unsubscribe_ws(queue)
