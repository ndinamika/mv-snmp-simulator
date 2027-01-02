import { describe, expect, it } from "vitest";
import type { DeviceSummary } from "../api/client";
import { buildHashRoute, endpointsConflict, parseHashRoute } from "./routing";

function makeDevice(bind_ip: string, port: number): DeviceSummary {
  return { bind_ip, port } as DeviceSummary;
}

describe("routing", () => {
  it("detects UDP endpoint conflicts accurately", () => {
    expect(endpointsConflict(makeDevice("0.0.0.0", 161), makeDevice("10.0.0.1", 161))).toBe(true);
    expect(endpointsConflict(makeDevice("10.0.0.1", 161), makeDevice("10.0.0.2", 161))).toBe(false);
    expect(endpointsConflict(makeDevice("10.0.0.1", 161), makeDevice("10.0.0.1", 1161))).toBe(false);
  });

  it("parses and builds hash routes consistently", () => {
    expect(parseHashRoute("")).toEqual({
      page: "device",
      deviceId: null,
      deviceTab: "controls",
    });
    expect(parseHashRoute("#/fleet")).toEqual({
      page: "dashboard",
      deviceId: null,
      deviceTab: "controls",
    });
    expect(parseHashRoute("#/traffic")).toEqual({
      page: "monitor",
      deviceId: null,
      deviceTab: "controls",
    });
    expect(parseHashRoute("#/settings")).toEqual({
      page: "settings",
      deviceId: null,
      deviceTab: "controls",
    });
    expect(parseHashRoute("#/devices/cisco-rtr-01/oids")).toEqual({
      page: "device",
      deviceId: "cisco-rtr-01",
      deviceTab: "oids",
    });
    expect(parseHashRoute("#/devices/cisco-rtr-01/invalid-tab")).toEqual({
      page: "device",
      deviceId: "cisco-rtr-01",
      deviceTab: "controls",
    });

    expect(buildHashRoute({ page: "dashboard", deviceId: null, deviceTab: "controls" })).toBe(
      "#/fleet"
    );
    expect(buildHashRoute({ page: "settings", deviceId: null, deviceTab: "controls" })).toBe(
      "#/settings"
    );
    expect(buildHashRoute({ page: "device", deviceId: "f5-lb-01", deviceTab: "scenarios" })).toBe(
      "#/devices/f5-lb-01/scenarios"
    );
    expect(buildHashRoute({ page: "device", deviceId: null, deviceTab: "controls" })).toBe(
      "#/workbench"
    );
  });
});
