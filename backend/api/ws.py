"""WebSocket endpoint streaming real-time SNMP polling events, traps, and telemetry."""

from __future__ import annotations

import asyncio
import secrets

from fastapi import APIRouter, WebSocket, WebSocketDisconnect

from backend.simulation.manager import SimulatorManager

router = APIRouter(tags=["websocket"])


def _extract_ws_token(websocket: WebSocket) -> str:
    auth_header = websocket.headers.get("authorization", "")
    if auth_header.lower().startswith("bearer "):
        return auth_header[7:].strip()
    api_key = websocket.headers.get("x-api-key", "").strip()
    if api_key:
        return api_key
    # Support Sec-WebSocket-Protocol token smuggling ("netsim-token.<token>") to avoid URL leakage
    subproto = websocket.headers.get("sec-websocket-protocol", "")
    for part in subproto.split(","):
        cleaned = part.strip()
        if cleaned.startswith("netsim-token."):
            return cleaned[len("netsim-token.") :]
    return websocket.query_params.get("token", "").strip()


def _select_ws_subprotocol(websocket: WebSocket) -> str | None:
    subproto = websocket.headers.get("sec-websocket-protocol", "")
    for part in subproto.split(","):
        cleaned = part.strip()
        if cleaned.startswith("netsim-token."):
            return cleaned
    return None


@router.websocket("/ws")
async def websocket_stream(websocket: WebSocket):
    required_token = getattr(websocket.app.state, "admin_token", "")
    if required_token:
        provided = _extract_ws_token(websocket)
        if not provided or not secrets.compare_digest(provided, required_token):
            await websocket.close(code=4401, reason="Unauthorized")
            return

    selected_subproto = _select_ws_subprotocol(websocket)
    if selected_subproto:
        await websocket.accept(subprotocol=selected_subproto)
    else:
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
