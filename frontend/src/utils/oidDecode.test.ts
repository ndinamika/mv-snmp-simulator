import { describe, expect, it } from "vitest";
import {
  decodeOidValueHint,
  decodeSysServices,
  formatBitsPerSec,
  formatBytes,
  formatMbps,
  formatTimeTicks,
} from "./oidDecode";

describe("oidDecode", () => {
  it("formats TimeTicks centiseconds into human-readable durations", () => {
    expect(formatTimeTicks(0)).toBe("0s");
    expect(formatTimeTicks(50)).toBe("0.50s");
    expect(formatTimeTicks(59348)).toBe("9m 53s");
    expect(formatTimeTicks(366100)).toBe("1h 1m 1s");
    expect(formatTimeTicks(9006000)).toBe("1d 1h 1m");
    expect(formatTimeTicks(-5)).toBe("");
  });

  it("formats byte counters and interface speeds", () => {
    expect(formatBytes(512)).toBe("");
    expect(formatBytes(1024)).toBe("1 KiB");
    expect(formatBytes(1536 * 1024)).toBe("1.5 MiB");
    expect(formatBitsPerSec(1_000_000_000)).toBe("1 Gbps");
    expect(formatBitsPerSec(100_000_000)).toBe("100 Mbps");
    expect(formatBitsPerSec(4294967295)).toBe("≥4.29 Gbps (max32)");
    expect(formatMbps(10000)).toBe("10 Gbps");
    expect(formatMbps(100)).toBe("100 Mbps");
  });

  it("decodes sysServices OSI layer bitmasks", () => {
    expect(decodeSysServices(78)).toBe("L2/L3/L4/L7");
    expect(decodeSysServices(0)).toBeNull();
    expect(decodeSysServices(128)).toBeNull();
  });

  it("decodes OID values across SNMP types, enums, and units", () => {
    expect(
      decodeOidValueHint({
        oid: "1.3.6.1.2.1.1.3.0",
        name: "sysUpTime.0",
        type: "TimeTicks",
        value: 59348,
      })
    ).toBe("9m 53s");

    expect(
      decodeOidValueHint({
        oid: "1.3.6.1.2.1.1.2.0",
        name: "sysObjectID.0",
        type: "ObjectIdentifier",
        value: "1.3.6.1.4.1.3375.2.1.3.4.113",
      })
    ).toBe("F5 Networks enterprise");

    expect(
      decodeOidValueHint({
        oid: "1.3.6.1.2.1.2.2.1.8.1",
        type: "Integer32",
        value: 1,
      })
    ).toBe("up");

    expect(
      decodeOidValueHint({
        oid: "1.3.6.1.4.1.9.9.109.1.1.1.1.8.1",
        name: "cpmCPUTotal5minRev.1",
        type: "Gauge32",
        value: 42,
      })
    ).toBe("42%");

    // Never misinterpret OctetString values as numeric enums
    expect(
      decodeOidValueHint({
        oid: "1.3.6.1.2.1.2.2.1.8.1",
        name: "ifOperStatus.1",
        type: "OctetString",
        value: "1",
      })
    ).toBeNull();
  });
});
