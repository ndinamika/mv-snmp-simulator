import type { OidEntry } from "../api/client";

const SYMBOL_ENUMS: Record<string, Record<number, string>> = {
  ifOperStatus: {
    1: "up",
    2: "down",
    3: "testing",
    4: "unknown",
    5: "dormant",
    6: "notPresent",
    7: "lowerLayerDown",
  },
  ifAdminStatus: {
    1: "up",
    2: "down",
    3: "testing",
  },
  ifType: {
    1: "other",
    6: "ethernetCsmacd",
    24: "softwareLoopback",
    53: "propVirtual",
    131: "tunnel",
    135: "l2vlan",
    161: "ieee8023adLag",
  },
  bgpPeerState: {
    1: "idle",
    2: "connect",
    3: "active",
    4: "opensent",
    5: "openconfirm",
    6: "established",
  },
  ospfNbrState: {
    1: "down",
    2: "attempt",
    3: "init",
    4: "twoWay",
    5: "exchangeStart",
    6: "exchange",
    7: "loading",
    8: "full",
  },
  ciscoEnvMonTemperatureState: {
    1: "normal",
    2: "warning",
    3: "critical",
    4: "shutdown",
    5: "notPresent",
    6: "notFunctioning",
  },
  ciscoEnvMonFanState: {
    1: "normal",
    2: "warning",
    3: "critical",
    4: "shutdown",
    5: "notPresent",
    6: "notFunctioning",
  },
  ciscoEnvMonSupplyState: {
    1: "normal",
    2: "warning",
    3: "critical",
    4: "shutdown",
    5: "notPresent",
    6: "notFunctioning",
  },
  cswRingRedundant: {
    1: "redundant",
    2: "half-ring",
  },
  cswSwitchRole: {
    1: "master",
    2: "member",
    3: "notMember",
    4: "standby",
  },
  cswSwitchState: {
    1: "waiting",
    4: "ready",
    11: "removed",
  },
  pethMainPseOperStatus: {
    1: "on",
    2: "off",
    3: "faulty",
  },
  bsnAPOperationStatus: {
    1: "associated",
    2: "disassociated",
    3: "downloading",
  },
  ltmPoolStatusAvailState: {
    0: "none",
    1: "green",
    2: "yellow",
    3: "red",
    4: "blue",
  },
  ltmPoolMbrStatusAvailState: {
    0: "none",
    1: "green",
    2: "yellow",
    3: "red",
    4: "blue",
  },
  ltmVsStatusAvailState: {
    0: "none",
    1: "green",
    2: "yellow",
    3: "red",
    4: "blue",
  },
  ltmPoolStatusEnabledState: {
    0: "none",
    1: "enabled",
    2: "disabled",
  },
  cfwHardwareStatusValue: {
    4: "failed",
    9: "activeUnit",
    10: "standbyUnit",
  },
  sysCmSyncStatusId: {
    3: "In Sync",
    4: "Changes Pending",
    6: "Disconnected",
  },
  sysCmFailoverStatusId: {
    1: "offline",
    3: "standby",
    4: "active",
  },
  sysChassisPowerSupplyStatus: {
    0: "bad",
    1: "good",
    2: "notPresent",
  },
  haInstalled: {
    0: "no",
    1: "yes",
  },
  haStatCode: {
    0: "OK",
    1: "Problem",
  },
};

const OID_PREFIX_TO_SYMBOL: [string, string][] = [
  ["1.3.6.1.2.1.1.7.", "sysServices"],
  ["1.3.6.1.2.1.2.2.1.3.", "ifType"],
  ["1.3.6.1.2.1.2.2.1.5.", "ifSpeed"],
  ["1.3.6.1.2.1.2.2.1.7.", "ifAdminStatus"],
  ["1.3.6.1.2.1.2.2.1.8.", "ifOperStatus"],
  ["1.3.6.1.2.1.2.2.1.10.", "ifInOctets"],
  ["1.3.6.1.2.1.2.2.1.16.", "ifOutOctets"],
  ["1.3.6.1.2.1.31.1.1.1.6.", "ifHCInOctets"],
  ["1.3.6.1.2.1.31.1.1.1.10.", "ifHCOutOctets"],
  ["1.3.6.1.2.1.31.1.1.1.15.", "ifHighSpeed"],
  ["1.3.6.1.2.1.15.3.1.2.", "bgpPeerState"],
  ["1.3.6.1.2.1.14.10.1.6.", "ospfNbrState"],
];

const ENTERPRISE_VENDORS: [string, string][] = [
  ["1.3.6.1.4.1.9.", "Cisco enterprise"],
  ["1.3.6.1.4.1.3375.", "F5 Networks enterprise"],
  ["1.3.6.1.4.1.2620.", "Check Point enterprise"],
  ["1.3.6.1.4.1.2636.", "Juniper enterprise"],
  ["1.3.6.1.4.1.25461.", "Palo Alto enterprise"],
  ["1.3.6.1.4.1.12356.", "Fortinet enterprise"],
  ["1.3.6.1.4.1.14179.", "Airespace / Cisco WLC"],
];

function stripTrailingZero(numStr: string): string {
  return numStr.replace(/\.0+$/, "").replace(/(\.\d*[1-9])0+$/, "$1");
}

/**
 * Formats SNMP TimeTicks (hundredths of a second / centiseconds) into a concise human-readable duration.
 * Example: 59348 -> "9m 53s"
 */
export function formatTimeTicks(ticks: number): string {
  if (!Number.isFinite(ticks) || ticks < 0) return "";
  if (ticks === 0) return "0s";
  if (ticks < 100) return `${(ticks / 100).toFixed(2)}s`;

  const totalSeconds = Math.floor(ticks / 100);
  const days = Math.floor(totalSeconds / 86400);
  const hours = Math.floor((totalSeconds % 86400) / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;

  if (days > 0) {
    const parts = [`${days}d`];
    if (hours > 0 || minutes > 0) parts.push(`${hours}h`);
    if (minutes > 0) parts.push(`${minutes}m`);
    return parts.join(" ");
  }
  if (hours > 0) {
    return `${hours}h ${minutes}m ${seconds}s`;
  }
  if (minutes > 0) {
    return `${minutes}m ${seconds}s`;
  }
  return `${seconds}s`;
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 1024) return "";
  const units = ["B", "KiB", "MiB", "GiB", "TiB", "PiB"];
  let value = bytes;
  let idx = 0;
  while (value >= 1024 && idx < units.length - 1) {
    value /= 1024;
    idx++;
  }
  const decimals = value >= 100 ? 1 : value >= 10 ? 1 : 2;
  return `${stripTrailingZero(value.toFixed(decimals))} ${units[idx]}`;
}

export function formatBitsPerSec(bps: number): string {
  if (!Number.isFinite(bps) || bps <= 0) return "";
  if (bps === 4294967295) return "≥4.29 Gbps (max32)";
  if (bps >= 1e9) return `${stripTrailingZero((bps / 1e9).toFixed(1))} Gbps`;
  if (bps >= 1e6) return `${stripTrailingZero((bps / 1e6).toFixed(1))} Mbps`;
  if (bps >= 1e3) return `${stripTrailingZero((bps / 1e3).toFixed(1))} Kbps`;
  return `${bps} bps`;
}

export function formatMbps(mbps: number): string {
  if (!Number.isFinite(mbps) || mbps <= 0) return "";
  if (mbps >= 1000) return `${stripTrailingZero((mbps / 1000).toFixed(1))} Gbps`;
  return `${mbps} Mbps`;
}

export function decodeSysServices(mask: number): string | null {
  if (!Number.isInteger(mask) || mask < 1 || mask > 127) return null;
  const layers: string[] = [];
  for (let bit = 0; bit < 7; bit++) {
    if ((mask & (1 << bit)) !== 0) {
      layers.push(`L${bit + 1}`);
    }
  }
  return layers.length > 0 ? layers.join("/") : null;
}

function parseDescriptionEnum(description: string | undefined, value: number): string | null {
  if (!description) return null;
  const regex = /\b(-?\d+)\s*=\s*([^,;]+)/g;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(description)) !== null) {
    if (Number(match[1]) === value) {
      const label = match[2].trim();
      if (label) return label;
    }
  }
  return null;
}

function inferBaseSymbol(oid: string, name?: string): string {
  if (name) {
    const dotIdx = name.indexOf(".");
    return dotIdx > 0 ? name.slice(0, dotIdx) : name;
  }
  const cleanOid = oid.replace(/^\.+/, "");
  for (const [prefix, sym] of OID_PREFIX_TO_SYMBOL) {
    if (cleanOid.startsWith(prefix)) return sym;
  }
  return "";
}

const NUMERIC_SNMP_TYPES = new Set([
  "integer",
  "integer32",
  "gauge",
  "gauge32",
  "counter",
  "counter32",
  "counter64",
  "unsigned32",
]);

/**
 * Returns a concise human-readable decoded hint for encoded SNMP protocol values,
 * or null when the raw value is already self-explanatory.
 */
export function decodeOidValueHint(
  entry: Pick<OidEntry, "oid" | "type" | "value"> & {
    name?: string;
    description?: string;
  }
): string | null {
  const rawStr = String(entry.value ?? "").trim();
  if (!rawStr) return null;

  const baseSymbol = inferBaseSymbol(entry.oid, entry.name);
  const typeLower = entry.type.toLowerCase();

  // 1. TimeTicks (centiseconds -> human duration, e.g. 59348 -> "9m 53s")
  if (typeLower === "timeticks") {
    const ticks = Number(rawStr);
    if (Number.isFinite(ticks) && ticks >= 0) {
      return formatTimeTicks(ticks);
    }
    return null;
  }

  // 2. ObjectIdentifier enterprise vendor hint
  if (typeLower === "objectidentifier") {
    const clean = rawStr.replace(/^\.+/, "");
    for (const [prefix, vendor] of ENTERPRISE_VENDORS) {
      if (clean.startsWith(prefix)) return vendor;
    }
    return null;
  }

  // 3. Only decode numeric SNMP types (avoid misinterpreting OctetString values like "1")
  if (!NUMERIC_SNMP_TYPES.has(typeLower)) {
    return null;
  }

  const num = Number(rawStr);
  if (!Number.isFinite(num)) return null;

  // 3. Explicit enum from description or standard MIB symbol table
  if (Number.isInteger(num)) {
    const fromDesc = parseDescriptionEnum(entry.description, num);
    if (fromDesc) return fromDesc;

    if (baseSymbol && SYMBOL_ENUMS[baseSymbol] && SYMBOL_ENUMS[baseSymbol][num] !== undefined) {
      return SYMBOL_ENUMS[baseSymbol][num];
    }

    if (baseSymbol === "sysServices") {
      return decodeSysServices(num);
    }
  }

  // 4. Interface speed gauges
  if (baseSymbol === "ifSpeed") {
    return formatBitsPerSec(num) || null;
  }
  if (baseSymbol === "ifHighSpeed") {
    return formatMbps(num) || null;
  }

  // 5. Byte counters & memory pools
  if (
    /Octets$/i.test(baseSymbol) ||
    /Bytes(In|Out)?$/i.test(baseSymbol) ||
    /Memory(Pool(Used|Free)|Total|Used|Free)$/i.test(baseSymbol) ||
    /^mem(Total|Active|Free)Real/i.test(baseSymbol)
  ) {
    return formatBytes(num) || null;
  }

  // 6. Percentage gauges (CPU / Disk)
  if (
    /^cpmCPUTotal/i.test(baseSymbol) ||
    /CpuUsageRatio/i.test(baseSymbol) ||
    /^(multi)?procUsage$/i.test(baseSymbol) ||
    /^diskPercent$/i.test(baseSymbol)
  ) {
    return `${num}%`;
  }

  // 7. Temperature sensors (°C)
  if (/Temp(erature)?(StatusValue)?$/i.test(baseSymbol) && !/State$|Descr$/i.test(baseSymbol)) {
    return `${num} °C`;
  }

  // 8. PoE power draw / budget (Watts)
  if (/^pethMainPse(Consumption)?Power$/i.test(baseSymbol)) {
    return `${num} W`;
  }

  return null;
}
