import type { PollEvent } from "../api/client";

/** Stable key identifying a single poll log event across re-renders and WS updates. */
export function makePollEventId(ev: PollEvent): string {
  return `${ev.timestamp}|${ev.device_id}|${ev.operation}|${ev.source ?? ""}|${ev.requested_oids.join(",")}|${ev.latency_ms}`;
}

/** True for authentication / VACM access rejections (often expected during NMS credential testing). */
export function isAuthOrAccessEvent(ev: PollEvent): boolean {
  return ev.operation === "AUTH_FAIL" || ev.operation === "ACCESS_DENIED";
}

/** True for intentional simulated chaos drops / blackhole impairments. */
export function isChaosDropEvent(ev: PollEvent): boolean {
  return ev.operation === "CHAOS_DROP";
}

/** True when a poll succeeded at transport level but returned NoSuchObject / NoSuchInstance. */
export function isOidMissEvent(ev: PollEvent): boolean {
  return (
    ev.status !== "error" &&
    ev.results.some((r) => r.type === "NoSuchObject" || r.type === "NoSuchInstance")
  );
}

/** True for unexpected/real SNMP protocol or SET errors (excluding auth/access tests and chaos drops). */
export function isRealSnmpError(ev: PollEvent): boolean {
  return ev.status === "error" && !isAuthOrAccessEvent(ev) && !isChaosDropEvent(ev);
}
