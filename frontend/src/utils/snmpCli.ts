import type { DeviceSummary, SnmpV3User } from "../api/client";

export function resolveDisplayHost(
  device: Pick<DeviceSummary, "bind_ip" | "display_ip">
): string {
  const isWildcardLocal =
    (!device.bind_ip || device.bind_ip === "0.0.0.0") &&
    (!device.display_ip ||
      device.display_ip === "127.0.0.1" ||
      device.display_ip === "localhost");
  if (isWildcardLocal && typeof window !== "undefined" && window.location.hostname) {
    return window.location.hostname;
  }
  return device.display_ip || device.bind_ip || "127.0.0.1";
}

export async function copyToClipboard(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    try {
      const el = document.createElement("textarea");
      el.value = text;
      el.style.position = "fixed";
      el.style.opacity = "0";
      document.body.appendChild(el);
      el.select();
      const ok = document.execCommand("copy");
      document.body.removeChild(el);
      return ok;
    } catch {
      return false;
    }
  }
}

const MASKED_SENTINEL = "********";

export function buildSnmpV3Flags(u: SnmpV3User): string {
  const level =
    u.auth_protocol === "NONE"
      ? "noAuthNoPriv"
      : u.priv_protocol === "NONE"
      ? "authNoPriv"
      : "authPriv";
  const parts = [`-v3 -l ${level} -u ${u.username}`];
  if (u.auth_protocol !== "NONE") {
    const authVal =
      !u.auth_key || u.auth_key === MASKED_SENTINEL ? "<AUTH_KEY>" : u.auth_key;
    parts.push(`-a ${u.auth_protocol} -A "${authVal}"`);
  }
  if (u.priv_protocol !== "NONE") {
    const privVal =
      !u.priv_key || u.priv_key === MASKED_SENTINEL ? "<PRIV_KEY>" : u.priv_key;
    parts.push(`-x ${u.priv_protocol} -X "${privVal}"`);
  }
  return parts.join(" ");
}

export function formatCliCopyToast(baseToast: string, command: string): string {
  const placeholders: string[] = [];
  if (command.includes("<AUTH_KEY>")) placeholders.push("<AUTH_KEY>");
  if (command.includes("<PRIV_KEY>")) placeholders.push("<PRIV_KEY>");
  if (placeholders.length === 0) return baseToast;
  return `${baseToast} — replace ${placeholders.join(" / ")} before running`;
}

export function buildSnmpCommand(
  device: DeviceSummary,
  op: "GET" | "WALK" = "WALK",
  oid = "1.3.6.1.2.1.1",
  preferredVersion?: "v2c" | "v3",
  specificV3User?: SnmpV3User
): string {
  const bin = op === "GET" ? "snmpget" : "snmpwalk";
  const target = `${resolveDisplayHost(device)}:${device.port}`;
  const cleanOid = oid.replace(/^\.+/, "");

  const useV3 =
    preferredVersion === "v3" ||
    Boolean(specificV3User) ||
    (!device.snmp_v2.enabled && device.snmp_v3_users.length > 0);

  if (useV3) {
    const u = specificV3User ?? device.snmp_v3_users[0];
    if (u) {
      return `${bin} ${buildSnmpV3Flags(u)} ${target} .${cleanOid}`;
    }
  }
  return `${bin} -v2c -c ${device.snmp_v2.read_community || "public"} ${target} .${cleanOid}`;
}

export function buildSnmpWalkCommand(device: DeviceSummary, oid = "1.3.6.1.2.1.1"): string {
  return buildSnmpCommand(device, "WALK", oid);
}

export function getSnmpCliCopyMeta(
  op: "GET" | "WALK",
  version?: "v2c" | "v3",
  oid?: string
): { bin: "snmpget" | "snmpwalk"; label: string; tooltip: string; toast: string } {
  const bin = op === "GET" ? "snmpget" : "snmpwalk";
  const label = `Copy ${bin} CLI`;
  const verSuffix = version ? ` (${version})` : "";
  const oidSuffix = oid ? ` for .${oid.replace(/^\.+/, "")}` : "";
  return {
    bin,
    label,
    tooltip: `${label}${verSuffix}${oidSuffix}`,
    toast: `Copied ${bin} CLI${oidSuffix}`,
  };
}

export interface MetricSemantics {
  percent: number | null;
  tone: "healthy" | "warning" | "critical" | "neutral";
  hasStatusDot: boolean;
}

export function analyzeMetric(display: string): MetricSemantics {
  const trimmed = display.trim();
  const upper = trimmed.toUpperCase();

  // Check percentage values like "42%" or "91.5 %"
  const pctMatch = trimmed.match(/^(-?\d+(?:\.\d+)?)\s*%$/);
  if (pctMatch) {
    const num = Math.max(0, Math.min(100, parseFloat(pctMatch[1])));
    const tone = num >= 85 ? "critical" : num >= 70 ? "warning" : "healthy";
    return { percent: num, tone, hasStatusDot: false };
  }

  // Check ratio values like "5/5 Online" or "4/5 Online"
  const ratioMatch = trimmed.match(/^(\d+)\s*\/\s*(\d+)\b/);
  if (ratioMatch) {
    const cur = parseInt(ratioMatch[1], 10);
    const total = parseInt(ratioMatch[2], 10);
    if (total > 0) {
      const tone = cur === 0 ? "critical" : cur < total ? "warning" : "healthy";
      return { percent: null, tone, hasStatusDot: true };
    }
  }

  const isCritical = /\b(DOWN|RED|FAILED|CRITICAL|OFFLINE|DISASSOCIATED|ALARM|ERROR)\b/.test(
    upper
  );

  if (isCritical) {
    return { percent: null, tone: "critical", hasStatusDot: true };
  }

  const isWarning = /\b(STANDBY|DEGRADED|ATTENTION|IDLE|YELLOW|AMBER|WARN|WARNING)\b/.test(upper);

  if (isWarning) {
    return { percent: null, tone: "warning", hasStatusDot: true };
  }

  const isHealthy =
    /\b(UP|OK|ONLINE|ACTIVE|ESTABLISHED|GREEN|NORMAL|HEALTHY|ASSOCIATED|REDUNDANT|SYNCED)\b/.test(
      upper
    );

  if (isHealthy) {
    return { percent: null, tone: "healthy", hasStatusDot: true };
  }

  return { percent: null, tone: "neutral", hasStatusDot: false };
}
