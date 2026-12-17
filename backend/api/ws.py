"""WebSocket endpoint streaming real-time SNMP polling events, traps, and telemetry."""

from __future__ import annotations

import asyncio
from fastapi import APIRouter, WebSocket, WebSocketDisconnect

from backend.simulation.manager import SimulatorManager

router = APIRouter(tags=["websocket"])


@router.websocket("/ws")
async def websocket_stream(websocket: WebSocket):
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
