"""FastAPI application entrypoint for the Multi-Vendor SNMP Simulator."""

from __future__ import annotations

import logging
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Optional

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles
import uvicorn

from backend import config as app_cfg
from backend.api import devices as devices_router
from backend.api import logs as logs_router
from backend.api import profiles as profiles_router
from backend.api import traps as traps_router
from backend.api import ws as ws_router
from backend.logging_config import setup_logging
from backend.simulation.manager import SimulatorManager

setup_logging()


def create_app(
    profiles_dir: Optional[Path] = None,
    config_dir: Optional[Path] = None,
    sim_mode: Optional[str] = None,
    enable_trap_receiver: Optional[bool] = None,
    trap_receiver_port: Optional[int] = None,
) -> FastAPI:
    manager = SimulatorManager(
        profiles_dir=profiles_dir,
        config_dir=config_dir,
        sim_mode=sim_mode,
        enable_trap_receiver=enable_trap_receiver,
        trap_receiver_port=trap_receiver_port,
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

    app.add_middleware(
        CORSMiddleware,
        allow_origins=["*"],
        allow_credentials=True,
        allow_methods=["*"],
        allow_headers=["*"],
    )

    @app.get("/api/health")
    async def health():
        return {
            "status": "ok",
            "mode": manager.sim_mode,
            "device_count": len(manager.local_devices) + len(manager.remote_agent_urls),
            "trap_receiver_running": manager.trap_receiver.running,
            "trap_receiver_port": manager.trap_receiver_port,
        }

    app.include_router(devices_router.router)
    app.include_router(traps_router.router)
    app.include_router(profiles_router.router)
    app.include_router(logs_router.router)
    app.include_router(ws_router.router)

    # Serve compiled React frontend when present
    dist_dir = app_cfg.FRONTEND_DIST_DIR
    if dist_dir.exists() and (dist_dir / "index.html").exists():
        assets_dir = dist_dir / "assets"
        if assets_dir.exists():
            app.mount("/assets", StaticFiles(directory=str(assets_dir)), name="assets")

        @app.get("/{full_path:path}")
        async def serve_spa(full_path: str):
            candidate = dist_dir / full_path
            if full_path and candidate.is_file():
                return FileResponse(str(candidate))
            return FileResponse(str(dist_dir / "index.html"))

    return app


app = create_app()


if __name__ == "__main__":
    uvicorn.run(
        "backend.main:app",
        host=app_cfg.SIM_BIND_HOST,
        port=app_cfg.SIM_HTTP_PORT,
        reload=False,
    )
