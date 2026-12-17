"""Background telemetry loop updating dynamic counters and random-walk gauges."""

from __future__ import annotations

import asyncio
import logging
import random
from typing import TYPE_CHECKING

if TYPE_CHECKING:
    from backend.simulation.manager import SimulatorManager

logger = logging.getLogger(__name__)


class TelemetryEngine:
    """Periodically ticks dynamic OID generators across all running simulated devices."""

    def __init__(self, manager: "SimulatorManager", interval_sec: float = 1.0) -> None:
        self.manager = manager
        self.interval_sec = interval_sec
        self._task: asyncio.Task | None = None
        self._stop_event = asyncio.Event()

    def start(self) -> None:
        if self._task is not None and not self._task.done():
            return
        self._stop_event.clear()
        self._task = asyncio.create_task(self._run(), name="snmp-telemetry-engine")

    async def stop(self) -> None:
        self._stop_event.set()
        if self._task is not None:
            self._task.cancel()
            try:
                await self._task
            except asyncio.CancelledError:
                pass
            self._task = None

    async def _run(self) -> None:
        tick = 0
        while not self._stop_event.is_set():
            try:
                await asyncio.sleep(self.interval_sec)
                tick += 1
                self.tick_once(self.interval_sec)
                await self.manager.evaluate_all_thresholds()
                # Push live UI telemetry every 2 seconds
                if tick % 2 == 0:
                    await self.manager.broadcast_telemetry()
            except asyncio.CancelledError:
                break
            except Exception as exc:
                logger.debug("Telemetry tick error: %s", exc)

    def tick_once(self, dt: float) -> None:
        for dev in self.manager.local_devices.values():
            if not dev.agent.running:
                continue
            store = dev.store
            for entry in store.iter_entries():
                gen = entry.generator
                if gen is None or entry.pinned:
                    continue
                if gen.kind == "uptime":
                    entry.value = store.uptime_ticks
                elif gen.kind == "random_walk":
                    current = float(entry.value)
                    delta = random.uniform(-gen.step, gen.step)
                    updated = max(gen.min_val, min(gen.max_val, current + delta))
                    entry.value = int(round(updated))
                elif gen.kind == "counter_rate":
                    if gen.status_oid:
                        st = store.get_entry(gen.status_oid)
                        if st is not None and int(st.value) != gen.active_status_value:
                            continue
                    factor = 1.0 + random.uniform(-gen.jitter, gen.jitter)
                    inc = max(0, int(round(gen.rate_per_sec * dt * factor)))
                    mod = 2**64 if entry.value_type == "Counter64" else 2**32
                    entry.value = (int(entry.value) + inc) % mod
