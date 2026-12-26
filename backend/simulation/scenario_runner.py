"""Fault scenario execution, auto-recovery, flapping loops, and threshold evaluation."""

from __future__ import annotations

import asyncio
import copy
import datetime
import logging
import time
from typing import TYPE_CHECKING, Any, Optional

from backend.models.scenario import ScenarioDefinition, ScenarioTriggerRequest, ThresholdRule
from backend.models.trap import TrapLogEntry, TrapSendRequest
from backend.simulation.device_model import (
    ScenarioAutomationState,
    SimulatedDevice,
    compare_threshold,
)

if TYPE_CHECKING:
    from backend.simulation.manager import SimulatorManager

logger = logging.getLogger(__name__)


class ScenarioRunner:
    """Executes fault scenarios, automated flapping/recovery timers, and threshold rules."""

    def __init__(self, manager: "SimulatorManager") -> None:
        self.manager = manager

    def cancel_automation(self, dev: SimulatedDevice, scenario_id: str) -> None:
        auto = dev.scenario_automations.pop(scenario_id, None)
        if auto is not None and not auto.task.done():
            auto.task.cancel()

    def cancel_all_automations(self, dev: SimulatedDevice) -> None:
        for sc_id in list(dev.scenario_automations.keys()):
            self.cancel_automation(dev, sc_id)

    def apply_fault_state(self, dev: SimulatedDevice, sc: ScenarioDefinition) -> None:
        for action in sc.actions:
            if dev.store.get_entry(action.oid) is not None:
                dev.store.set_value(
                    action.oid,
                    action.value,
                    pin=action.pin,
                    rate_per_sec=action.rate_per_sec,
                )
        dev.active_scenarios.add(sc.id)
        # Prevent duplicate trap when a threshold rule maps to the same trap template
        if sc.trap_template_id:
            for rule in dev.thresholds.values():
                if rule.enabled and rule.trap_template_id == sc.trap_template_id:
                    entry = dev.store.get_entry(rule.oid)
                    if entry is not None:
                        try:
                            val = float(dev.store.get_live_value(entry))
                            if compare_threshold(val, rule.operator, rule.threshold):
                                rule.breached = True
                                rule.last_value = val
                        except (TypeError, ValueError):
                            pass

    async def apply_recovery_state(
        self, dev: SimulatedDevice, sc: ScenarioDefinition
    ) -> list[TrapLogEntry]:
        for action in sc.actions:
            dev.store.restore_oid_baseline(action.oid)
        dev.active_scenarios.discard(sc.id)
        if sc.recovery_trap_template_id:
            for rule in dev.thresholds.values():
                if (
                    rule.enabled
                    and rule.breached
                    and rule.recovery_trap_template_id == sc.recovery_trap_template_id
                ):
                    entry = dev.store.get_entry(rule.oid)
                    if entry is not None:
                        try:
                            val = float(dev.store.get_live_value(entry))
                            if not compare_threshold(val, rule.operator, rule.threshold):
                                rule.breached = False
                                rule.last_value = val
                        except (TypeError, ValueError):
                            pass
        return await self.evaluate_thresholds(dev.id)

    async def _run_auto_recover(
        self,
        device_id: str,
        scenario_id: str,
        duration_sec: int,
        emit_trap: bool,
        destination_ids: Optional[list[str]],
    ) -> None:
        try:
            await asyncio.sleep(duration_sec)
            dev = self.manager.local_devices.get(device_id)
            if dev is None:
                return
            sc = dev.scenarios.get(scenario_id)
            if sc is None:
                return
            dev.scenario_automations.pop(scenario_id, None)
            await self.apply_recovery_state(dev, sc)
            if (
                emit_trap
                and sc.recovery_trap_template_id
                and sc.recovery_trap_template_id in dev.traps
            ):
                await self.manager.send_template_trap(
                    TrapSendRequest(
                        device_id=device_id,
                        template_id=sc.recovery_trap_template_id,
                        destination_ids=destination_ids,
                    )
                )
            logger.info(
                "Auto-recovered scenario %s on %s after %ds",
                scenario_id,
                device_id,
                duration_sec,
            )
            self.manager._publish_event("device_updated", dev.to_summary().model_dump())
        except asyncio.CancelledError:
            pass
        except Exception as exc:
            logger.warning("Auto-recover task error for %s/%s: %s", device_id, scenario_id, exc)

    async def _run_flap_loop(
        self,
        device_id: str,
        scenario_id: str,
        flap_interval_sec: int,
        duration_sec: Optional[int],
        emit_trap: bool,
        destination_ids: Optional[list[str]],
    ) -> None:
        end_mono = (time.monotonic() + duration_sec) if duration_sec else None
        try:
            while True:
                if end_mono is not None:
                    remaining = end_mono - time.monotonic()
                    if remaining <= 0:
                        break
                    sleep_for = min(float(flap_interval_sec), remaining)
                else:
                    sleep_for = float(flap_interval_sec)

                await asyncio.sleep(sleep_for)

                dev = self.manager.local_devices.get(device_id)
                if dev is None:
                    return
                sc = dev.scenarios.get(scenario_id)
                auto = dev.scenario_automations.get(scenario_id)
                if sc is None or auto is None:
                    return
                if end_mono is not None and time.monotonic() >= end_mono:
                    break

                if scenario_id in dev.active_scenarios:
                    await self.apply_recovery_state(dev, sc)
                    auto.flap_count += 1
                    if (
                        emit_trap
                        and sc.recovery_trap_template_id
                        and sc.recovery_trap_template_id in dev.traps
                    ):
                        await self.manager.send_template_trap(
                            TrapSendRequest(
                                device_id=device_id,
                                template_id=sc.recovery_trap_template_id,
                                destination_ids=destination_ids,
                            )
                        )
                else:
                    self.apply_fault_state(dev, sc)
                    await self.evaluate_thresholds(dev.id)
                    auto.flap_count += 1
                    if emit_trap and sc.trap_template_id and sc.trap_template_id in dev.traps:
                        await self.manager.send_template_trap(
                            TrapSendRequest(
                                device_id=device_id,
                                template_id=sc.trap_template_id,
                                destination_ids=destination_ids,
                            )
                        )
                self.manager._publish_event("device_updated", dev.to_summary().model_dump())

            dev = self.manager.local_devices.get(device_id)
            if dev is not None:
                dev.scenario_automations.pop(scenario_id, None)
                sc = dev.scenarios.get(scenario_id)
                if sc is not None:
                    was_active = scenario_id in dev.active_scenarios
                    await self.apply_recovery_state(dev, sc)
                    if (
                        was_active
                        and emit_trap
                        and sc.recovery_trap_template_id
                        and sc.recovery_trap_template_id in dev.traps
                    ):
                        await self.manager.send_template_trap(
                            TrapSendRequest(
                                device_id=device_id,
                                template_id=sc.recovery_trap_template_id,
                                destination_ids=destination_ids,
                            )
                        )
                self.manager._publish_event("device_updated", dev.to_summary().model_dump())
        except asyncio.CancelledError:
            pass
        except Exception as exc:
            logger.warning("Flap task error for %s/%s: %s", device_id, scenario_id, exc)

    def build_scenario_list(self, dev: SimulatedDevice) -> list[ScenarioDefinition]:
        out: list[ScenarioDefinition] = []
        for s in dev.scenarios.values():
            sc = copy.deepcopy(s)
            sc.active = s.id in dev.active_scenarios
            auto = dev.scenario_automations.get(s.id)
            if auto is not None:
                sc.auto_recover_at = auto.auto_recover_at
                sc.flapping = auto.flapping
                sc.flap_interval_sec = auto.flap_interval_sec
                sc.flap_count = auto.flap_count
            for action in sc.actions:
                entry = dev.store.get_entry(action.oid)
                if entry is not None:
                    action.name = entry.name or None
                    action.mib = entry.mib or None
            if sc.trap_template_id and sc.trap_template_id in dev.traps:
                sc.trap_oid = dev.traps[sc.trap_template_id].trap_oid
            if sc.recovery_trap_template_id and sc.recovery_trap_template_id in dev.traps:
                sc.recovery_trap_oid = dev.traps[sc.recovery_trap_template_id].trap_oid
            out.append(sc)
        return out

    async def trigger(
        self, dev: SimulatedDevice, scenario_id: str, req: ScenarioTriggerRequest
    ) -> dict[str, Any]:
        sc = dev.scenarios.get(scenario_id)
        if sc is None:
            raise KeyError(f"Scenario '{scenario_id}' not found on {dev.id}")

        self.cancel_automation(dev, scenario_id)
        self.apply_fault_state(dev, sc)
        threshold_traps = await self.evaluate_thresholds(dev.id)

        trap_logs: list[TrapLogEntry] = list(threshold_traps)
        if req.emit_trap and sc.trap_template_id and sc.trap_template_id in dev.traps:
            trap_logs.extend(
                await self.manager.send_template_trap(
                    TrapSendRequest(
                        device_id=dev.id,
                        template_id=sc.trap_template_id,
                        destination_ids=req.destination_ids,
                    )
                )
            )

        auto_recover_at: Optional[str] = None
        if req.duration_sec:
            auto_recover_at = (
                datetime.datetime.now(datetime.timezone.utc)
                + datetime.timedelta(seconds=req.duration_sec)
            ).isoformat()

        if req.flap_interval_sec:
            task = asyncio.create_task(
                self._run_flap_loop(
                    device_id=dev.id,
                    scenario_id=scenario_id,
                    flap_interval_sec=req.flap_interval_sec,
                    duration_sec=req.duration_sec,
                    emit_trap=req.emit_trap,
                    destination_ids=req.destination_ids,
                ),
                name=f"flap-{dev.id}-{scenario_id}",
            )
            dev.scenario_automations[scenario_id] = ScenarioAutomationState(
                task=task,
                flapping=True,
                flap_interval_sec=req.flap_interval_sec,
                auto_recover_at=auto_recover_at,
                flap_count=0,
            )
        elif req.duration_sec:
            task = asyncio.create_task(
                self._run_auto_recover(
                    device_id=dev.id,
                    scenario_id=scenario_id,
                    duration_sec=req.duration_sec,
                    emit_trap=req.emit_trap,
                    destination_ids=req.destination_ids,
                ),
                name=f"autorecover-{dev.id}-{scenario_id}",
            )
            dev.scenario_automations[scenario_id] = ScenarioAutomationState(
                task=task,
                flapping=False,
                auto_recover_at=auto_recover_at,
            )

        self.manager._publish_event("device_updated", dev.to_summary().model_dump())
        return {
            "device": dev.to_detail().model_dump(),
            "scenario_id": scenario_id,
            "active": True,
            "flapping": bool(req.flap_interval_sec),
            "auto_recover_at": auto_recover_at,
            "traps_sent": [t.model_dump() for t in trap_logs],
        }

    async def recover(
        self, dev: SimulatedDevice, scenario_id: str, req: ScenarioTriggerRequest
    ) -> dict[str, Any]:
        sc = dev.scenarios.get(scenario_id)
        if sc is None:
            raise KeyError(f"Scenario '{scenario_id}' not found on {dev.id}")

        self.cancel_automation(dev, scenario_id)
        threshold_traps = await self.apply_recovery_state(dev, sc)

        trap_logs: list[TrapLogEntry] = list(threshold_traps)
        if (
            req.emit_trap
            and sc.recovery_trap_template_id
            and sc.recovery_trap_template_id in dev.traps
        ):
            trap_logs.extend(
                await self.manager.send_template_trap(
                    TrapSendRequest(
                        device_id=dev.id,
                        template_id=sc.recovery_trap_template_id,
                        destination_ids=req.destination_ids,
                    )
                )
            )

        self.manager._publish_event("device_updated", dev.to_summary().model_dump())
        return {
            "device": dev.to_detail().model_dump(),
            "scenario_id": scenario_id,
            "active": False,
            "traps_sent": [t.model_dump() for t in trap_logs],
        }

    def enrich_threshold(self, dev: SimulatedDevice, rule: ThresholdRule) -> ThresholdRule:
        out = copy.deepcopy(rule)
        entry = dev.store.get_entry(out.oid)
        if entry is not None:
            out.oid_name = entry.name or None
            try:
                out.last_value = float(dev.store.get_live_value(entry))
            except (TypeError, ValueError):
                pass
        if out.trap_template_id in dev.traps:
            out.trap_oid = dev.traps[out.trap_template_id].trap_oid
        if out.recovery_trap_template_id and out.recovery_trap_template_id in dev.traps:
            out.recovery_trap_oid = dev.traps[out.recovery_trap_template_id].trap_oid
        return out

    async def evaluate_thresholds(
        self, device_id: str, target_oids: Optional[set[str]] = None
    ) -> list[TrapLogEntry]:
        dev = self.manager.local_devices.get(device_id)
        if dev is None or not dev.thresholds:
            return []
        fired: list[TrapLogEntry] = []
        now_mono = time.monotonic()
        for rule in list(dev.thresholds.values()):
            if not rule.enabled:
                continue
            clean_oid = rule.oid.lstrip(".")
            if target_oids is not None and clean_oid not in target_oids:
                continue
            entry = dev.store.get_entry(clean_oid)
            if entry is None:
                continue
            try:
                val = float(dev.store.get_live_value(entry))
            except (TypeError, ValueError):
                continue
            rule.last_value = val
            is_breached = compare_threshold(val, rule.operator, rule.threshold)

            if is_breached and not rule.breached:
                last_mono = dev.threshold_last_fired_mono.get(rule.id, -1e9)
                if rule.cooldown_sec == 0 or (now_mono - last_mono) >= rule.cooldown_sec:
                    rule.breached = True
                    rule.trigger_count += 1
                    rule.last_triggered_at = datetime.datetime.now(
                        datetime.timezone.utc
                    ).isoformat()
                    dev.threshold_last_fired_mono[rule.id] = now_mono
                    if rule.trap_template_id in dev.traps:
                        logger.info(
                            "Threshold '%s' breached on %s (OID .%s = %s %s %s) -> trap %s",
                            rule.name,
                            device_id,
                            clean_oid,
                            val,
                            rule.operator,
                            rule.threshold,
                            rule.trap_template_id,
                        )
                        logs = await self.manager.send_template_trap(
                            TrapSendRequest(
                                device_id=device_id,
                                template_id=rule.trap_template_id,
                            )
                        )
                        fired.extend(logs)
            elif not is_breached and rule.breached:
                rule.breached = False
                if (
                    rule.recovery_trap_template_id
                    and rule.recovery_trap_template_id in dev.traps
                ):
                    logger.info(
                        "Threshold '%s' cleared on %s (OID .%s = %s) -> recovery trap %s",
                        rule.name,
                        device_id,
                        clean_oid,
                        val,
                        rule.recovery_trap_template_id,
                    )
                    logs = await self.manager.send_template_trap(
                        TrapSendRequest(
                            device_id=device_id,
                            template_id=rule.recovery_trap_template_id,
                        )
                    )
                    fired.extend(logs)
        return fired

    async def evaluate_all_thresholds(self) -> None:
        for dev_id, dev in list(self.manager.local_devices.items()):
            if dev.agent.running and dev.thresholds:
                try:
                    await self.evaluate_thresholds(dev_id)
                except Exception as exc:
                    logger.debug("Threshold evaluation error on %s: %s", dev_id, exc)
