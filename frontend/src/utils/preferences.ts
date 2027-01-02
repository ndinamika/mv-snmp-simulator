export type OidRefreshIntervalMs = 0 | 1000 | 3000 | 5000 | 10000;

export const OID_REFRESH_OPTIONS: readonly { label: string; value: OidRefreshIntervalMs }[] = [
  { label: "Off (Manual)", value: 0 },
  { label: "Every 1s", value: 1000 },
  { label: "Every 3s (Default)", value: 3000 },
  { label: "Every 5s", value: 5000 },
  { label: "Every 10s", value: 10000 },
] as const;

export const OID_REFRESH_STORAGE_KEY = "netsim.oidRefreshMs";
export const DEFAULT_OID_REFRESH_MS: OidRefreshIntervalMs = 3000;

export function isValidOidRefreshMs(value: number): value is OidRefreshIntervalMs {
  return value === 0 || value === 1000 || value === 3000 || value === 5000 || value === 10000;
}

export function getStoredOidRefreshMs(): OidRefreshIntervalMs {
  try {
    const raw = localStorage.getItem(OID_REFRESH_STORAGE_KEY);
    if (raw === null) return DEFAULT_OID_REFRESH_MS;
    const parsed = Number(raw);
    if (isValidOidRefreshMs(parsed)) return parsed;
  } catch {
    // ignore storage errors
  }
  return DEFAULT_OID_REFRESH_MS;
}

export function setStoredOidRefreshMs(ms: OidRefreshIntervalMs): void {
  try {
    localStorage.setItem(OID_REFRESH_STORAGE_KEY, String(ms));
  } catch {
    // ignore storage errors
  }
}
