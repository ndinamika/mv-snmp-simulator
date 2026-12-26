"""REST endpoints for SNMP Trap destinations, vendor templates, custom traps, and trap logs."""

from __future__ import annotations

from fastapi import APIRouter, HTTPException, Request

from backend.models.trap import (
    CustomTrapRequest,
    InternalCustomTrapRequest,
    InternalTrapSendRequest,
    TrapDestination,
    TrapSendRequest,
)
from backend.simulation.manager import SimulatorManager

router = APIRouter(prefix="/api/traps", tags=["traps"])


def _mgr(request: Request) -> SimulatorManager:
    return request.app.state.manager


@router.get("/destinations")
async def list_destinations(request: Request):
    return _mgr(request).list_destinations()


@router.put("/destinations")
async def upsert_destination(request: Request, body: TrapDestination):
    try:
        return _mgr(request).upsert_destination(body)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@router.delete("/destinations/{dest_id}")
async def delete_destination(request: Request, dest_id: str):
    if not _mgr(request).delete_destination(dest_id):
        raise HTTPException(status_code=404, detail=f"Destination '{dest_id}' not found")
    return {"deleted": True, "id": dest_id}


@router.get("/templates/{device_id}")
async def list_templates(request: Request, device_id: str):
    try:
        return await _mgr(request).list_device_trap_templates(device_id)
    except KeyError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc


@router.post("/send")
async def send_template_trap(request: Request, body: TrapSendRequest):
    try:
        return await _mgr(request).send_template_trap(body)
    except KeyError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@router.post("/send/custom")
async def send_custom_trap(request: Request, body: CustomTrapRequest):
    try:
        return await _mgr(request).send_custom_trap(body)
    except KeyError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@router.post("/internal/send")
async def internal_send_template_trap(request: Request, body: InternalTrapSendRequest):
    mgr = _mgr(request)
    if mgr.sim_mode != "agent":
        raise HTTPException(
            status_code=403,
            detail="Internal trap forwarding endpoint is only available in agent mode",
        )
    try:
        return await mgr.send_template_trap(
            body, resolved_destinations=body.resolved_destinations
        )
    except KeyError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@router.post("/internal/send/custom")
async def internal_send_custom_trap(request: Request, body: InternalCustomTrapRequest):
    mgr = _mgr(request)
    if mgr.sim_mode != "agent":
        raise HTTPException(
            status_code=403,
            detail="Internal trap forwarding endpoint is only available in agent mode",
        )
    try:
        return await mgr.send_custom_trap(
            body, resolved_destinations=body.resolved_destinations
        )
    except KeyError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@router.get("/logs")
async def get_trap_logs(
    request: Request, direction: str = "", device_id: str = "", limit: int = 200
):
    logs = list(_mgr(request).trap_logs)
    if direction:
        logs = [t for t in logs if t.direction == direction]
    if device_id:
        logs = [t for t in logs if t.device_id == device_id]
    return logs[:limit]


@router.delete("/logs")
async def clear_trap_logs(request: Request):
    _mgr(request).trap_logs.clear()
    return {"cleared": True}


@router.get("/receiver/status")
async def receiver_status(request: Request):
    mgr = _mgr(request)
    return {
        "running": mgr.trap_receiver.running,
        "port": mgr.trap_receiver_port,
        "enabled": mgr.enable_trap_receiver,
    }
