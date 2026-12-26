"""REST endpoints for devices, controls, OIDs, fault scenarios, and polling."""

from __future__ import annotations

from fastapi import APIRouter, HTTPException, Request

from backend.models.device import (
    ControlUpdateRequest,
    CreateDeviceRequest,
    DeviceChaosUpdate,
    DeviceCredentialsUpdate,
    DeviceUpdateRequest,
    OidUpsertRequest,
    PortModeRequest,
    SelfPollRequest,
)
from backend.models.scenario import ScenarioTriggerRequest, ThresholdRuleUpsertRequest
from backend.simulation.manager import SimulatorManager

router = APIRouter(prefix="/api/devices", tags=["devices"])


def _mgr(request: Request) -> SimulatorManager:
    return request.app.state.manager


@router.get("")
async def list_devices(request: Request):
    return await _mgr(request).list_devices()


@router.post("")
async def create_device(request: Request, body: CreateDeviceRequest):
    try:
        return await _mgr(request).create_device(body, persist=True)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except OSError as exc:
        raise HTTPException(status_code=409, detail=f"Port bind failed: {exc}") from exc


@router.post("/port-mode")
async def set_port_mode(request: Request, body: PortModeRequest):
    try:
        return await _mgr(request).set_port_mode(body)
    except KeyError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except OSError as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from exc


@router.get("/logs/polls")
async def get_poll_logs(
    request: Request, device_id: str = "", status: str = "", limit: int = 200
):
    return await _mgr(request).get_poll_logs(
        device_id=device_id, status=status, limit=limit
    )


@router.delete("/logs/polls")
async def clear_poll_logs(request: Request):
    await _mgr(request).clear_poll_logs()
    return {"cleared": True}


@router.get("/{device_id}")
async def get_device(request: Request, device_id: str):
    try:
        return await _mgr(request).get_device_detail(device_id)
    except KeyError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc


@router.patch("/{device_id}")
async def update_device(request: Request, device_id: str, body: DeviceUpdateRequest):
    try:
        return await _mgr(request).update_device(device_id, body)
    except KeyError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except OSError as exc:
        raise HTTPException(status_code=409, detail=f"Port bind failed: {exc}") from exc


@router.delete("/{device_id}")
async def delete_device(request: Request, device_id: str):
    try:
        await _mgr(request).delete_device(device_id)
        return {"deleted": True, "id": device_id}
    except KeyError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@router.post("/{device_id}/start")
async def start_device(
    request: Request, device_id: str, auto_stop_conflicting: bool = True
):
    try:
        return await _mgr(request).start_device(
            device_id, auto_stop_conflicting=auto_stop_conflicting
        )
    except KeyError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except OSError as exc:
        raise HTTPException(status_code=409, detail=f"Port bind failed: {exc}") from exc


@router.post("/{device_id}/stop")
async def stop_device(request: Request, device_id: str):
    try:
        return await _mgr(request).stop_device(device_id)
    except KeyError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc


@router.post("/{device_id}/reset")
async def reset_device(request: Request, device_id: str):
    try:
        return await _mgr(request).reset_device_baseline(device_id)
    except KeyError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc


@router.put("/{device_id}/credentials")
async def update_credentials(
    request: Request, device_id: str, body: DeviceCredentialsUpdate
):
    try:
        return await _mgr(request).update_credentials(device_id, body)
    except KeyError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except OSError as exc:
        raise HTTPException(status_code=409, detail=f"Agent reload failed: {exc}") from exc


@router.put("/{device_id}/chaos")
async def update_chaos(
    request: Request, device_id: str, body: DeviceChaosUpdate
):
    try:
        return await _mgr(request).update_chaos(device_id, body)
    except KeyError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc


@router.get("/{device_id}/thresholds")
async def list_thresholds(request: Request, device_id: str):
    try:
        return await _mgr(request).list_thresholds(device_id)
    except KeyError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc


@router.put("/{device_id}/thresholds")
async def upsert_threshold(
    request: Request, device_id: str, body: ThresholdRuleUpsertRequest
):
    try:
        return await _mgr(request).upsert_threshold(device_id, body)
    except KeyError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@router.delete("/{device_id}/thresholds/{rule_id}")
async def delete_threshold(request: Request, device_id: str, rule_id: str):
    try:
        deleted = await _mgr(request).delete_threshold(device_id, rule_id)
        return {"deleted": deleted, "id": rule_id}
    except KeyError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc


@router.post("/{device_id}/controls/{control_id}")
async def update_control(
    request: Request, device_id: str, control_id: str, body: ControlUpdateRequest
):
    try:
        return await _mgr(request).update_control(device_id, control_id, body)
    except KeyError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc


@router.get("/{device_id}/oids")
async def list_oids(
    request: Request, device_id: str, search: str = "", prefix: str = ""
):
    try:
        return await _mgr(request).list_oids(device_id, search=search, prefix=prefix)
    except KeyError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc


@router.put("/{device_id}/oids")
async def upsert_oid(request: Request, device_id: str, body: OidUpsertRequest):
    try:
        return await _mgr(request).upsert_oid(device_id, body)
    except KeyError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@router.post("/{device_id}/oids/{oid}/unpin")
async def unpin_oid(request: Request, device_id: str, oid: str):
    try:
        return await _mgr(request).unpin_oid(device_id, oid)
    except KeyError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc


@router.delete("/{device_id}/oids/{oid}")
async def delete_oid(request: Request, device_id: str, oid: str):
    try:
        deleted = await _mgr(request).delete_oid(device_id, oid)
        return {"deleted": deleted, "oid": oid}
    except KeyError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc


@router.get("/{device_id}/scenarios")
async def list_scenarios(request: Request, device_id: str):
    try:
        return await _mgr(request).list_scenarios(device_id)
    except KeyError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc


@router.post("/{device_id}/scenarios/{scenario_id}/trigger")
async def trigger_scenario(
    request: Request,
    device_id: str,
    scenario_id: str,
    body: ScenarioTriggerRequest | None = None,
):
    try:
        return await _mgr(request).trigger_scenario(
            device_id, scenario_id, body or ScenarioTriggerRequest()
        )
    except KeyError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc


@router.post("/{device_id}/scenarios/{scenario_id}/recover")
async def recover_scenario(
    request: Request,
    device_id: str,
    scenario_id: str,
    body: ScenarioTriggerRequest | None = None,
):
    try:
        return await _mgr(request).recover_scenario(
            device_id, scenario_id, body or ScenarioTriggerRequest()
        )
    except KeyError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc


@router.post("/{device_id}/poll")
async def poll_device(request: Request, device_id: str, body: SelfPollRequest):
    try:
        return await _mgr(request).self_poll_device(device_id, body)
    except KeyError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
