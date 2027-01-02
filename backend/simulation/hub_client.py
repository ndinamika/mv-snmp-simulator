"""Async HTTP client encapsulating Docker hub-to-agent discovery and proxying."""

from __future__ import annotations

import asyncio
import logging
from typing import Any, Callable, Optional

import httpx

from backend.models.device import DeviceSummary, PollEvent

logger = logging.getLogger(__name__)


class HubProxyClient:
    """Manages remote agent discovery, caching, and authenticated HTTP proxying in hub mode."""

    def __init__(
        self,
        hub_agents: list[str],
        agent_token: str = "",
        transport: Optional[httpx.AsyncBaseTransport] = None,
        on_sync_credentials: Optional[Callable[[], None]] = None,
    ) -> None:
        self.hub_agents = [u.rstrip("/") for u in hub_agents if u.strip()]
        self.agent_token = agent_token
        self._transport = transport
        self._on_sync_credentials = on_sync_credentials
        self.remote_agent_urls: dict[str, str] = {}
        self.remote_agent_cache: dict[str, list[DeviceSummary]] = {}
        self.remote_agent_status: dict[str, dict[str, Any]] = {}

    def make_client(self, timeout: float = 5.0) -> httpx.AsyncClient:
        headers = {"X-API-Key": self.agent_token} if self.agent_token else {}
        kwargs: dict[str, Any] = {"timeout": timeout, "headers": headers}
        if self._transport is not None:
            kwargs["transport"] = self._transport
        return httpx.AsyncClient(**kwargs)

    async def _fetch_single_agent_devices(
        self, client: httpx.AsyncClient, base_url: str
    ) -> list[DeviceSummary]:
        clean_url = base_url.rstrip("/")
        try:
            resp = await client.get(f"{clean_url}/api/devices")
            resp.raise_for_status()
            raw_list = resp.json()
            devices = [DeviceSummary(**d) for d in raw_list]
            for d in devices:
                self.remote_agent_urls[d.id] = clean_url
            self.remote_agent_cache[clean_url] = devices
            self.remote_agent_status[clean_url] = {
                "url": clean_url,
                "reachable": True,
                "device_ids": [d.id for d in devices],
                "error": None,
            }
            return devices
        except Exception as exc:
            err_msg = str(exc) or exc.__class__.__name__
            logger.warning("Hub could not reach agent %s: %s", clean_url, err_msg)
            cached = self.remote_agent_cache.get(clean_url, [])
            self.remote_agent_status[clean_url] = {
                "url": clean_url,
                "reachable": False,
                "device_ids": [d.id for d in cached],
                "error": err_msg,
            }
            if cached:
                return [
                    d.model_copy(
                        update={
                            "running": False,
                            "reachable": False,
                            "error": f"Agent unreachable ({clean_url}): {err_msg}",
                        }
                    )
                    for d in cached
                ]
            slug = clean_url.split("://")[-1].replace(":", "-").replace("/", "-")
            return [
                DeviceSummary(
                    id=f"unreachable-{slug}",
                    name=f"Unreachable Agent ({clean_url})",
                    vendor="Unknown",
                    device_type="Agent",
                    platform=clean_url,
                    profile="unknown",
                    bind_ip="0.0.0.0",
                    display_ip=clean_url,
                    port=161,
                    running=False,
                    reachable=False,
                    error=f"Agent unreachable: {err_msg}",
                )
            ]

    async def discover_agents(self) -> list[DeviceSummary]:
        if not self.hub_agents:
            return []
        async with self.make_client(timeout=3.0) as client:
            results = await asyncio.gather(
                *(self._fetch_single_agent_devices(client, u) for u in self.hub_agents),
                return_exceptions=False,
            )
        out: list[DeviceSummary] = []
        for batch in results:
            out.extend(batch)
        if self._on_sync_credentials is not None:
            self._on_sync_credentials()
        return out

    async def proxy(
        self,
        device_id: str,
        method: str,
        path: str,
        json_body: Any = None,
        params: Optional[dict[str, Any]] = None,
    ) -> Any:
        base = self.remote_agent_urls.get(device_id)
        if not base:
            await self.discover_agents()
            base = self.remote_agent_urls.get(device_id)
        if not base:
            raise KeyError(f"Device '{device_id}' not found")
        async with self.make_client(timeout=10.0) as client:
            resp = await client.request(method, f"{base}{path}", json=json_body, params=params)
            if resp.status_code >= 400:
                detail = resp.text
                try:
                    detail = resp.json().get("detail", detail)
                except Exception:
                    pass
                if resp.status_code == 404:
                    raise KeyError(str(detail))
                if resp.status_code == 409:
                    raise OSError(str(detail))
                raise ValueError(str(detail))
            return resp.json()

    async def fetch_poll_logs(
        self, device_id: str = "", status: str = "", limit: int = 200
    ) -> list[PollEvent]:
        if not self.hub_agents:
            return []
        params: dict[str, Any] = {"limit": limit}
        if device_id:
            params["device_id"] = device_id
        if status:
            params["status"] = status

        async def _fetch(client: httpx.AsyncClient, base_url: str) -> list[PollEvent]:
            try:
                resp = await client.get(
                    f"{base_url.rstrip('/')}/api/devices/logs/polls", params=params
                )
                if resp.status_code == 200:
                    return [PollEvent(**item) for item in resp.json()]
            except Exception:
                pass
            return []

        async with self.make_client(timeout=4.0) as client:
            batches = await asyncio.gather(*(_fetch(client, u) for u in self.hub_agents))
        merged: list[PollEvent] = []
        for batch in batches:
            merged.extend(batch)
        merged.sort(key=lambda e: e.timestamp, reverse=True)
        return merged[:limit]

    async def clear_poll_logs(self) -> None:
        if not self.hub_agents:
            return

        async def _clear(client: httpx.AsyncClient, base_url: str) -> None:
            try:
                await client.delete(f"{base_url.rstrip('/')}/api/devices/logs/polls")
            except Exception:
                pass

        async with self.make_client(timeout=4.0) as client:
            await asyncio.gather(*(_clear(client, u) for u in self.hub_agents))

    async def reload_profile(self, profile_id: str) -> list[str]:
        reloaded: list[str] = []

        async def _reload(client: httpx.AsyncClient, base_url: str) -> list[str]:
            try:
                resp = await client.post(
                    f"{base_url.rstrip('/')}/api/profiles/{profile_id}/reload"
                )
                if resp.status_code == 200:
                    return list(resp.json().get("reloaded_devices", []))
            except Exception:
                pass
            return []

        async with self.make_client(timeout=10.0) as client:
            batches = await asyncio.gather(*(_reload(client, u) for u in self.hub_agents))
        for b in batches:
            reloaded.extend(b)
        return reloaded

    async def update_agents_logging(
        self, payload: dict[str, Any]
    ) -> list[dict[str, Any]]:
        if not self.hub_agents:
            return []
        body = {**payload, "apply_to_agents": False}

        async def _push(client: httpx.AsyncClient, base_url: str) -> dict[str, Any]:
            clean_url = base_url.rstrip("/")
            try:
                resp = await client.put(f"{clean_url}/api/settings/logging", json=body)
                if resp.status_code < 400:
                    return {"url": clean_url, "ok": True, "error": None}
                detail = resp.text
                try:
                    detail = resp.json().get("detail", detail)
                except Exception:
                    pass
                return {"url": clean_url, "ok": False, "error": str(detail)}
            except Exception as exc:
                return {"url": clean_url, "ok": False, "error": str(exc)}

        async with self.make_client(timeout=5.0) as client:
            return list(await asyncio.gather(*(_push(client, u) for u in self.hub_agents)))
