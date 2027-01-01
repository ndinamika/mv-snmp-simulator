import { describe, expect, it } from "vitest";
import { COLOR_SCHEMES, DEFAULT_COLOR_SCHEME, isColorSchemeId } from "./themes";

describe("themes", () => {
  it("validates color scheme IDs and provides valid swatch metadata", () => {
    expect(isColorSchemeId(DEFAULT_COLOR_SCHEME)).toBe(true);
    expect(isColorSchemeId("daylight")).toBe(true);
    expect(isColorSchemeId("unknown-theme")).toBe(false);
    expect(isColorSchemeId(null)).toBe(false);

    expect(COLOR_SCHEMES).toHaveLength(5);
    for (const scheme of COLOR_SCHEMES) {
      expect(scheme.swatches).toHaveLength(3);
      for (const hex of scheme.swatches) {
        expect(hex).toMatch(/^#[0-9a-f]{6}$/i);
      }
    }
  });
});
