"""FastAPI application entrypoint for the Multi-Vendor SNMP Simulator."""

from __future__ import annotations

import secrets
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Optional

import uvicorn
from fastapi import FastAPI, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles

from backend import config as app_cfg
from backend.api import devices as devices_router
from backend.api import logs as logs_router
from backend.api import profiles as profiles_router
from backend.api import traps as traps_router
from backend.api import ws as ws_router
from backend.logging_config import setup_logging
from backend.simulation.manager import SimulatorManager

setup_logging()


def _extract_request_token(request: Request) -> str:
    auth_header = request.headers.get("authorization", "")
    if auth_header.lower().startswith("bearer "):
        return auth_header[7:].strip()
    api_key = request.headers.get("x-api-key", "").strip()
    if api_key:
        return api_key
    return ""


def create_app(
    profiles_dir: Optional[Path] = None,
    config_dir: Optional[Path] = None,
    sim_mode: Optional[str] = None,
    enable_trap_receiver: Optional[bool] = None,
    trap_receiver_port: Optional[int] = None,
    admin_token: Optional[str] = None,
    agent_token: Optional[str] = None,
    agent_device_id: Optional[str] = None,
    cors_origins: Optional[list[str]] = None,
    hub_agents: Optional[list[str]] = None,
    hub_transport=None,
) -> FastAPI:
    effective_admin_token = (
        app_cfg.SIM_ADMIN_TOKEN if admin_token is None else admin_token.strip()
    )
    effective_agent_token = (
        (app_cfg.SIM_AGENT_TOKEN or effective_admin_token)
        if agent_token is None
        else agent_token.strip()
    )
    effective_mode = (sim_mode or app_cfg.SIM_MODE).lower()
    required_api_token = (
        effective_agent_token if effective_mode == "agent" else effective_admin_token
    )

    manager = SimulatorManager(
        profiles_dir=profiles_dir,
        config_dir=config_dir,
        sim_mode=effective_mode,
        enable_trap_receiver=enable_trap_receiver,
        trap_receiver_port=trap_receiver_port,
        hub_agents=hub_agents,
        agent_token=effective_agent_token,
        agent_device_id=agent_device_id,
        hub_transport=hub_transport,
    )

    @asynccontextmanager
    async def lifespan(app: FastAPI):
        app.state.manager = manager
        await manager.startup()
        yield
        await manager.shutdown()

    app = FastAPI(
        title="Multi-Vendor SNMP Polling & Trap Simulator",
        version="1.0.0",
        description="Simulates SNMPv2c/v3 polling and traps for Cisco, F5 BIG-IP, and Check Point.",
        lifespan=lifespan,
    )
    app.state.manager = manager
    app.state.admin_token = required_api_token

    @app.middleware("http")
    async def control_plane_auth_middleware(request: Request, call_next):
        token_required = app.state.admin_token
        path = request.url.path
        if (
            token_required
            and request.method != "OPTIONS"
            and path.startswith("/api/")
            and path not in ("/api/health", "/api/auth/status")
        ):
            provided = _extract_request_token(request)
            if not provided or not secrets.compare_digest(provided, token_required):
                return JSONResponse(
                    status_code=401,
                    content={"detail": "Authentication required. Provide X-API-Key or Authorization: Bearer <token>."},
                )
        return await call_next(request)

    effective_origins = (
        list(app_cfg.SIM_CORS_ORIGINS)
        if cors_origins is None
        else app_cfg.validate_cors_origins(list(cors_origins))
    )
    allow_wildcard = "*" in effective_origins
    app.add_middleware(
        CORSMiddleware,
        allow_origins=effective_origins,
        allow_credentials=not allow_wildcard,
        allow_methods=["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
        allow_headers=["Authorization", "Content-Type", "X-API-Key"],
    )

    @app.get("/api/auth/status")
    async def auth_status(request: Request):
        token_required = app.state.admin_token
        if not token_required:
            return {"auth_required": False, "authenticated": True}
        provided = _extract_request_token(request)
        ok = bool(provided) and secrets.compare_digest(provided, token_required)
        return {"auth_required": True, "authenticated": ok}

    @app.get("/api/health")
    async def health():
        return await manager.get_health()

    app.include_router(devices_router.router)
    app.include_router(traps_router.router)
    app.include_router(profiles_router.router)
    app.include_router(logs_router.router)
    app.include_router(ws_router.router)

    # Serve compiled React frontend when present
    dist_dir = app_cfg.FRONTEND_DIST_DIR
    if dist_dir.exists() and (dist_dir / "index.html").exists():
        dist_root = dist_dir.resolve()
        assets_dir = dist_dir / "assets"
        if assets_dir.exists():
            app.mount("/assets", StaticFiles(directory=str(assets_dir)), name="assets")

        @app.get("/{full_path:path}")
        async def serve_spa(full_path: str):
            if "\x00" in full_path or "\\" in full_path or full_path.startswith("/"):
                return JSONResponse(status_code=404, content={"detail": "Not found"})
            candidate = (dist_root / full_path).resolve()
            if not candidate.is_relative_to(dist_root):
                return JSONResponse(status_code=404, content={"detail": "Not found"})
            if full_path and candidate.is_file():
                return FileResponse(str(candidate))
            return FileResponse(str(dist_root / "index.html"))

    return app


app = create_app()


if __name__ == "__main__":
    uvicorn.run(
        "backend.main:app",
        host=app_cfg.SIM_BIND_HOST,
        port=app_cfg.SIM_HTTP_PORT,
        reload=False,
    )
