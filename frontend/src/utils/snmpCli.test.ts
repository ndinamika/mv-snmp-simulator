import { describe, expect, it } from "vitest";
import type { DeviceSummary, SnmpV3User } from "../api/client";
import {
  analyzeMetric,
  buildSnmpCommand,
  buildSnmpV3Flags,
  formatCliCopyToast,
  getSnmpCliCopyMeta,
  resolveDisplayHost,
} from "./snmpCli";

const baseDevice: DeviceSummary = {
  id: "cisco-rtr-01",
  name: "Cisco WAN Router 01",
  profile: "cisco_router",
  vendor: "Cisco",
  device_type: "Router",
  platform: "Catalyst 8300",
  bind_ip: "0.0.0.0",
  display_ip: "10.0.0.10",
  port: 1161,
  auto_start: true,
  running: true,
  engine_id: "80004e2004636973636f",
  oid_count: 77,
  poll_count: 0,
  trap_count: 0,
  active_scenarios: [],
  metrics: {},
  snmp_v2: {
    enabled: true,
    read_community: "public",
    write_community: "private",
  },
  snmp_v3_users: [
    {
      username: "snmpadmin",
      auth_protocol: "SHA",
      auth_key: "********",
      priv_protocol: "AES128",
      priv_key: "********",
      writable: true,
    },
  ],
  chaos: {
    latency_ms: 0,
    jitter_ms: 0,
    packet_loss_pct: 0,
    blackhole: false,
    dropped_packets: 0,
    delayed_packets: 0,
  },
};

describe("snmpCli", () => {
  it("resolves explicit display_ip and falls back cleanly", () => {
    expect(resolveDisplayHost(baseDevice)).toBe("10.0.0.10");
    expect(resolveDisplayHost({ bind_ip: "172.28.0.11", display_ip: "" })).toBe("172.28.0.11");
  });

  it("builds SNMPv2c and SNMPv3 CLI commands with masked-key placeholders", () => {
    expect(buildSnmpCommand(baseDevice, "WALK", "1.3.6.1.2.1.1")).toBe(
      "snmpwalk -v2c -c public 10.0.0.10:1161 .1.3.6.1.2.1.1"
    );

    const v3Cmd = buildSnmpCommand(baseDevice, "GET", ".1.3.6.1.2.1.1.1.0", "v3");
    expect(v3Cmd).toBe(
      'snmpget -v3 -l authPriv -u snmpadmin -a SHA -A "<AUTH_KEY>" -x AES128 -X "<PRIV_KEY>" 10.0.0.10:1161 .1.3.6.1.2.1.1.1.0'
    );
    expect(formatCliCopyToast("Copied snmpget CLI", v3Cmd)).toContain("<AUTH_KEY> / <PRIV_KEY>");

    const noAuthUser: SnmpV3User = {
      username: "rouser",
      auth_protocol: "NONE",
      auth_key: "",
      priv_protocol: "NONE",
      priv_key: "",
      writable: false,
    };
    expect(buildSnmpV3Flags(noAuthUser)).toBe("-v3 -l noAuthNoPriv -u rouser");
  });

  it("builds CLI copy metadata labels", () => {
    const meta = getSnmpCliCopyMeta("GET", "v3", "..1.3.6.1.2.1.1.5.0");
    expect(meta.bin).toBe("snmpget");
    expect(meta.tooltip).toBe("Copy snmpget CLI (v3) for .1.3.6.1.2.1.1.5.0");
  });

  it("analyzes percentage, ratio, and status metric semantics", () => {
    expect(analyzeMetric("24%")).toEqual({ percent: 24, tone: "healthy", hasStatusDot: false });
    expect(analyzeMetric("78%")).toEqual({ percent: 78, tone: "warning", hasStatusDot: false });
    expect(analyzeMetric("95%")).toEqual({ percent: 95, tone: "critical", hasStatusDot: false });
    expect(analyzeMetric("5/5 Online")).toEqual({ percent: null, tone: "healthy", hasStatusDot: true });
    expect(analyzeMetric("3/5 Online")).toEqual({ percent: null, tone: "warning", hasStatusDot: true });
    expect(analyzeMetric("0/5 Online")).toEqual({ percent: null, tone: "critical", hasStatusDot: true });
    expect(analyzeMetric("DOWN")).toEqual({ percent: null, tone: "critical", hasStatusDot: true });
    expect(analyzeMetric("STANDBY")).toEqual({ percent: null, tone: "warning", hasStatusDot: true });
    expect(analyzeMetric("established")).toEqual({ percent: null, tone: "healthy", hasStatusDot: true });
  });
});
