export type ColorSchemeId = "midnight" | "daylight" | "terminal" | "amber" | "nebula";

export interface ColorSchemeOption {
  id: ColorSchemeId;
  name: string;
  description: string;
  appearance: "dark" | "light";
  /** Hex preview swatches shown in the theme picker (bg, surface, accent) */
  swatches: [string, string, string];
}

export const COLOR_SCHEME_STORAGE_KEY = "netsim.colorScheme";
export const DEFAULT_COLOR_SCHEME: ColorSchemeId = "midnight";

export const COLOR_SCHEMES: readonly ColorSchemeOption[] = [
  {
    id: "midnight",
    name: "Midnight NOC",
    description: "Deep navy slate · Sky accent",
    appearance: "dark",
    swatches: ["#080c14", "#111827", "#38bdf8"],
  },
  {
    id: "daylight",
    name: "Daylight Ops",
    description: "Crisp light canvas · Ocean blue",
    appearance: "light",
    swatches: ["#f1f5f9", "#ffffff", "#0284c7"],
  },
  {
    id: "terminal",
    name: "Matrix Terminal",
    description: "Dark forest · Emerald phosphor",
    appearance: "dark",
    swatches: ["#060d0a", "#0c1713", "#34d399"],
  },
  {
    id: "amber",
    name: "Amber Radar",
    description: "Warm obsidian · Low-blue amber",
    appearance: "dark",
    swatches: ["#0e0b08", "#18130e", "#fbbf24"],
  },
  {
    id: "nebula",
    name: "Cyber Nebula",
    description: "Deep indigo · Electric violet",
    appearance: "dark",
    swatches: ["#0b0914", "#141024", "#a78bfa"],
  },
] as const;

export function isColorSchemeId(value: string | null | undefined): value is ColorSchemeId {
  return COLOR_SCHEMES.some((s) => s.id === value);
}

export function getStoredColorScheme(): ColorSchemeId {
  try {
    const stored = localStorage.getItem(COLOR_SCHEME_STORAGE_KEY);
    if (isColorSchemeId(stored)) return stored;
  } catch {
    // ignore storage errors
  }
  return DEFAULT_COLOR_SCHEME;
}

export function applyColorScheme(scheme: ColorSchemeId): void {
  const option = COLOR_SCHEMES.find((s) => s.id === scheme) ?? COLOR_SCHEMES[0];
  const root = document.documentElement;
  root.dataset.theme = option.id;
  root.classList.toggle("dark", option.appearance === "dark");
  try {
    localStorage.setItem(COLOR_SCHEME_STORAGE_KEY, option.id);
  } catch {
    // ignore storage errors
  }
}
