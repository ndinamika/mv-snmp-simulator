"""REST endpoints for inspecting, editing, and creating YAML vendor profiles."""

from __future__ import annotations

from fastapi import APIRouter, HTTPException, Request
from pydantic import BaseModel

from backend.simulation.manager import SimulatorManager

router = APIRouter(prefix="/api/profiles", tags=["profiles"])


class ProfileYamlPayload(BaseModel):
    yaml_content: str
    reload_devices: bool = False


def _mgr(request: Request) -> SimulatorManager:
    return request.app.state.manager


@router.get("")
async def list_profiles(request: Request):
    return _mgr(request).list_profiles()


@router.get("/{profile_id}")
async def get_profile(request: Request, profile_id: str):
    try:
        return {
            "id": profile_id,
            "yaml_content": _mgr(request).get_profile_yaml(profile_id),
        }
    except KeyError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc


@router.put("/{profile_id}")
async def save_profile(request: Request, profile_id: str, body: ProfileYamlPayload):
    try:
        return await _mgr(request).save_profile(
            profile_id, body.yaml_content, reload_devices=body.reload_devices
        )
    except Exception as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@router.post("/{profile_id}/reload")
async def reload_profile_devices(request: Request, profile_id: str):
    try:
        reloaded = await _mgr(request).reload_profile_devices(profile_id)
        return {"profile_id": profile_id, "reloaded_devices": reloaded}
    except KeyError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc


@router.delete("/{profile_id}")
async def delete_profile(request: Request, profile_id: str):
    try:
        deleted = await _mgr(request).delete_profile(profile_id)
        return {"deleted": deleted, "id": profile_id}
    except KeyError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
