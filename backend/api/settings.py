"""REST endpoints for inspecting and managing runtime, logging, and lab config settings."""

from __future__ import annotations

from fastapi import APIRouter, HTTPException, Request

from backend.models.settings import (
    ConfigImportRequest,
    ConfigResetRequest,
    LoggingSettingsUpdate,
    RuntimeSettingsUpdate,
)

router = APIRouter(prefix="/api/settings", tags=["settings"])


@router.get("")
async def get_settings(request: Request):
    """Return full runtime, logging, security, and persistence settings snapshot."""
    mgr = request.app.state.manager
    return await mgr.get_settings_snapshot(
        app_version=request.app.version,
        auth_enabled=bool(getattr(request.app.state, "admin_token", "")),
        cors_origins=list(getattr(request.app.state, "cors_origins", [])),
    )


@router.put("/runtime")
async def update_runtime_settings(req: RuntimeSettingsUpdate, request: Request):
    """Update live runtime settings (trap receiver, telemetry interval, ring buffers)."""
    mgr = request.app.state.manager
    try:
        updated = await mgr.update_runtime_settings(req)
        snapshot = await mgr.get_settings_snapshot(
            app_version=request.app.version,
            auth_enabled=bool(getattr(request.app.state, "admin_token", "")),
            cors_origins=list(getattr(request.app.state, "cors_origins", [])),
        )
        return {"updated": updated, "settings": snapshot}
    except OSError as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@router.put("/logging")
async def update_logging_settings(req: LoggingSettingsUpdate, request: Request):
    """Update live log level and PySNMP protocol debug flags (with optional hub fan-out)."""
    mgr = request.app.state.manager
    try:
        result = await mgr.update_logging_settings(req)
        snapshot = await mgr.get_settings_snapshot(
            app_version=request.app.version,
            auth_enabled=bool(getattr(request.app.state, "admin_token", "")),
            cors_origins=list(getattr(request.app.state, "cors_origins", [])),
        )
        return {"updated": result, "settings": snapshot}
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@router.get("/export")
async def export_lab_config(request: Request):
    """Export current devices, trap destinations, custom OID/threshold state, and runtime settings."""
    mgr = request.app.state.manager
    return await mgr.export_lab_config(app_version=request.app.version)


@router.post("/import")
async def import_lab_config(req: ConfigImportRequest, request: Request):
    """Validate and apply an exported lab configuration snapshot."""
    mgr = request.app.state.manager
    try:
        summary = await mgr.import_lab_config(req)
        snapshot = await mgr.get_settings_snapshot(
            app_version=request.app.version,
            auth_enabled=bool(getattr(request.app.state, "admin_token", "")),
            cors_origins=list(getattr(request.app.state, "cors_origins", [])),
        )
        return {"summary": summary, "settings": snapshot}
    except OSError as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@router.post("/reset")
async def reset_config(req: ConfigResetRequest, request: Request):
    """Delete selected gitignored local override files and reload seed defaults."""
    mgr = request.app.state.manager
    try:
        result = await mgr.reset_config(req.scope)
        snapshot = await mgr.get_settings_snapshot(
            app_version=request.app.version,
            auth_enabled=bool(getattr(request.app.state, "admin_token", "")),
            cors_origins=list(getattr(request.app.state, "cors_origins", [])),
        )
        return {"result": result, "settings": snapshot}
    except OSError as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
