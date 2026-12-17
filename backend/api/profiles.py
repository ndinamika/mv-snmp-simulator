"""REST endpoints for inspecting, editing, and creating YAML vendor profiles."""

from __future__ import annotations

from fastapi import APIRouter, HTTPException, Request
from pydantic import BaseModel

from backend.simulation.manager import SimulatorManager

router = APIRouter(prefix="/api/profiles", tags=["profiles"])


class ProfileYamlPayload(BaseModel):
    yaml_content: str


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
        return _mgr(request).save_profile(profile_id, body.yaml_content)
    except Exception as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
