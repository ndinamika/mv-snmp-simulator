import type { DeviceSummary } from "../api/client";

export type Page = "dashboard" | "device" | "traps" | "monitor" | "profiles";
export type DeviceTab = "oids" | "controls" | "scenarios" | "credentials";

export const VALID_TABS: DeviceTab[] = ["oids", "controls", "scenarios", "credentials"];

export interface RouteState {
  page: Page;
  deviceId: string | null;
  deviceTab: DeviceTab;
}

export function endpointsConflict(a: DeviceSummary, b: DeviceSummary): boolean {
  if (a.port !== b.port) return false;
  const ipA = (a.bind_ip || "0.0.0.0").trim();
  const ipB = (b.bind_ip || "0.0.0.0").trim();
  return ipA === ipB || ipA === "0.0.0.0" || ipB === "0.0.0.0";
}

export function parseHashRoute(hash: string): RouteState {
  const cleaned = hash.replace(/^#\/?/, "").trim();
  if (!cleaned || cleaned === "workbench") {
    return { page: "device", deviceId: null, deviceTab: "oids" };
  }
  if (cleaned === "dashboard" || cleaned === "fleet") {
    return { page: "dashboard", deviceId: null, deviceTab: "oids" };
  }
  const parts = cleaned.split("/").filter(Boolean);
  if (parts[0] === "devices" && parts[1]) {
    const tabCandidate = parts[2] as DeviceTab | undefined;
    const deviceTab =
      tabCandidate && VALID_TABS.includes(tabCandidate) ? tabCandidate : "oids";
    return {
      page: "device",
      deviceId: decodeURIComponent(parts[1]),
      deviceTab,
    };
  }
  if (parts[0] === "traps" || parts[0] === "monitor" || parts[0] === "profiles") {
    return { page: parts[0], deviceId: null, deviceTab: "oids" };
  }
  return { page: "device", deviceId: null, deviceTab: "oids" };
}

export function buildHashRoute(route: RouteState): string {
  if (route.page === "device") {
    if (route.deviceId) {
      return `#/devices/${encodeURIComponent(route.deviceId)}/${route.deviceTab}`;
    }
    return "#/workbench";
  }
  if (route.page === "dashboard") return "#/fleet";
  return `#/${route.page}`;
}
