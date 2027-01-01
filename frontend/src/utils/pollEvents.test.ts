import { describe, expect, it } from "vitest";
import type { PollEvent } from "../api/client";
import {
  isAuthOrAccessEvent,
  isChaosDropEvent,
  isOidMissEvent,
  isRealSnmpError,
  makePollEventId,
} from "./pollEvents";

const baseEvent: PollEvent = {
  timestamp: "2027-01-02T00:00:00Z",
  device_id: "cisco-rtr-01",
  device_name: "Cisco WAN Router 01",
  operation: "GET",
  requested_oids: ["1.3.6.1.2.1.1.1.0"],
  results: [{ oid: "1.3.6.1.2.1.1.1.0", type: "OctetString", value: "Cisco IOS" }],
  latency_ms: 1.2,
  source: "127.0.0.1:54321",
  status: "ok",
};

describe("pollEvents", () => {
  it("builds deterministic event IDs", () => {
    expect(makePollEventId(baseEvent)).toBe(
      "2027-01-02T00:00:00Z|cisco-rtr-01|GET|127.0.0.1:54321|1.3.6.1.2.1.1.1.0|1.2"
    );
  });

  it("classifies auth/access, chaos drop, OID miss, and real error events", () => {
    const authFail: PollEvent = { ...baseEvent, operation: "AUTH_FAIL", status: "error" };
    const chaosDrop: PollEvent = { ...baseEvent, operation: "CHAOS_DROP", status: "error" };
    const oidMiss: PollEvent = {
      ...baseEvent,
      results: [{ oid: "1.3.6.1.9.9.9.0", type: "NoSuchObject", value: "" }],
    };
    const setErr: PollEvent = { ...baseEvent, operation: "SET", status: "error" };

    expect(isAuthOrAccessEvent(authFail)).toBe(true);
    expect(isRealSnmpError(authFail)).toBe(false);

    expect(isChaosDropEvent(chaosDrop)).toBe(true);
    expect(isRealSnmpError(chaosDrop)).toBe(false);

    expect(isOidMissEvent(oidMiss)).toBe(true);
    expect(isOidMissEvent(baseEvent)).toBe(false);

    expect(isRealSnmpError(setErr)).toBe(true);
  });
});
