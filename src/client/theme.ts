import type { EmbedThemeColors, EmbedThemeMessage } from "../shared/embed.ts";

/**
 * Each colour variable in styles.css and the T3 Code colour role it takes when
 * an embedding app sends its palette. The app's own palettes use the same names.
 */
const THEME_VARIABLES: Readonly<Record<string, string>> = {
  "--bg": "canvas",
  "--fg": "text",
  "--muted-fg": "mutedForeground",
  "--accent": "accentSurface",
  "--border": "border",
  "--input": "input",
  "--field": "surface",
  "--popover": "surfaceOverlay",
  "--ring": "focus",
  "--primary": "messageAction",
  "--primary-fg": "messageActionForeground",
  "--info-fg": "updateForeground",
  "--info-bg": "updateSurface",
  "--destructive": "errorForeground",
};

const LIGHT: EmbedThemeColors = {
  canvas: "#fafafa",
  text: "#18181b",
  mutedForeground: "#6b6b74",
  accentSurface: "#f1f1f3",
  border: "#e4e4e7",
  input: "#d4d4d8",
  surface: "#ffffff",
  surfaceOverlay: "#ffffff",
  focus: "#71717a",
  messageAction: "#18181b",
  messageActionForeground: "#ffffff",
  updateForeground: "#1d4ed8",
  updateSurface: "#e6eefc",
  errorForeground: "#c81e1e",
};

const DARK: EmbedThemeColors = {
  canvas: "#161616",
  text: "#f2f2f2",
  mutedForeground: "#a3a3a3",
  accentSurface: "#242424",
  border: "#2e2e2e",
  input: "#3a3a3a",
  surface: "#1e1e1e",
  surfaceOverlay: "#212121",
  focus: "#8a8a8a",
  messageAction: "#f2f2f2",
  messageActionForeground: "#111111",
  updateForeground: "#7ab0ff",
  updateSurface: "#1b2a44",
  errorForeground: "#ff7b72",
};

const declarations = (colors: EmbedThemeColors) =>
  Object.entries(THEME_VARIABLES)
    .flatMap(([variable, role]) => (colors[role] ? [`${variable}:${colors[role]};`] : []))
    .join("");

const DARK_RULE = `color-scheme:dark;${declarations(DARK)}`;
const BASE_CSS =
  `:root{color-scheme:light;${declarations(LIGHT)}}` +
  `@media (prefers-color-scheme:dark){:root:not([data-theme="light"]){${DARK_RULE}}}` +
  `:root[data-theme="dark"]{${DARK_RULE}}`;

export type Appearance = "system" | "light" | "dark";

const APPEARANCE_KEY = "up-comms-appearance";

/** The saved appearance; "system" when none is saved or storage is blocked. */
export function storedAppearance(): Appearance {
  try {
    const value = localStorage.getItem(APPEARANCE_KEY);
    return value === "light" || value === "dark" ? value : "system";
  } catch {
    return "system";
  }
}

function showAppearance(appearance: Appearance): void {
  if (appearance === "system") delete document.documentElement.dataset.theme;
  else document.documentElement.dataset.theme = appearance;
}

export function setAppearance(appearance: Appearance): void {
  try {
    if (appearance === "system") localStorage.removeItem(APPEARANCE_KEY);
    else localStorage.setItem(APPEARANCE_KEY, appearance);
  } catch {
    // Storage blocked: the choice lasts for this page only.
  }
  showAppearance(appearance);
}

let hostPalette: HTMLStyleElement | null = null;

/** Follows the embedding app's appearance, and its palette when one came with it. */
export function applyHostTheme(theme: EmbedThemeMessage): void {
  document.documentElement.dataset.theme = theme.appearance;
  hostPalette ??= document.head.appendChild(document.createElement("style"));
  // html:root[data-theme] outranks the base rules.
  hostPalette.textContent = theme.colors
    ? `html:root[data-theme]{${declarations(theme.colors)}}`
    : "";
}

/** Installs both palettes. Framed, the host's `theme` message decides instead of the saved choice. */
export function startTheme(options: { readonly embedded: boolean }): void {
  const base = document.createElement("style");
  base.textContent = BASE_CSS;
  document.head.appendChild(base);
  if (!options.embedded) showAppearance(storedAppearance());
}
