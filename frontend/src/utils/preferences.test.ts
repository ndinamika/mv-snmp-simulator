import { beforeEach, describe, expect, it } from "vitest";
import {
  DEFAULT_OID_REFRESH_MS,
  getStoredOidRefreshMs,
  isValidOidRefreshMs,
  OID_REFRESH_STORAGE_KEY,
  setStoredOidRefreshMs,
} from "./preferences";

describe("preferences", () => {
  beforeEach(() => {
    const store = new Map<string, string>();
    Object.defineProperty(globalThis, "localStorage", {
      value: {
        getItem: (key: string) => (store.has(key) ? store.get(key)! : null),
        setItem: (key: string, val: string) => {
          store.set(key, String(val));
        },
        removeItem: (key: string) => {
          store.delete(key);
        },
      },
      configurable: true,
    });
  });

  it("validates allowed OID refresh intervals", () => {
    expect(isValidOidRefreshMs(0)).toBe(true);
    expect(isValidOidRefreshMs(1000)).toBe(true);
    expect(isValidOidRefreshMs(3000)).toBe(true);
    expect(isValidOidRefreshMs(5000)).toBe(true);
    expect(isValidOidRefreshMs(10000)).toBe(true);
    expect(isValidOidRefreshMs(2500)).toBe(false);
    expect(isValidOidRefreshMs(-1)).toBe(false);
  });

  it("persists and falls back cleanly for stored OID refresh interval", () => {
    expect(getStoredOidRefreshMs()).toBe(DEFAULT_OID_REFRESH_MS);

    setStoredOidRefreshMs(5000);
    expect(getStoredOidRefreshMs()).toBe(5000);

    setStoredOidRefreshMs(0);
    expect(getStoredOidRefreshMs()).toBe(0);

    localStorage.setItem(OID_REFRESH_STORAGE_KEY, "invalid");
    expect(getStoredOidRefreshMs()).toBe(DEFAULT_OID_REFRESH_MS);
  });
});
