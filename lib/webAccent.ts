// The org's accent colour on the website (Org settings → Customize).
//
// The site's one accent is Tailwind's indigo (remapped to the brand teal in
// tailwind.config.ts): active tabs, primary buttons, today on the calendar,
// selected chips, links. Every indigo shade there reads `--brand-<shade>`
// first, falling back to the teal, so setting those eleven variables on
// <html> retints the whole site with no component knowing. Each shade is mixed from the one
// colour toward white (the light end, which dark mode's `dark:*-indigo-400`
// classes use, so dark mode gets a lighter variant as the iPhone does) or
// toward black (the dark end).
//
// An org that set no colour gets NO variables at all: the site keeps
// teal, exactly as before. That includes picking the first
// swatch, which saves as "nothing set" (lib/orgBranding.ts parseBrandColor).

import { normalizeHex } from "./colors";
import { DEFAULT_BRAND_COLOR } from "./orgBranding";

/** Shade → how much of the org's colour, and what it's mixed with. */
const SHADES: readonly [shade: number, percent: number, toward: "white" | "black"][] = [
  [50, 8, "white"],
  [100, 16, "white"],
  [200, 30, "white"],
  [300, 50, "white"],
  [400, 72, "white"],
  [500, 88, "white"],
  [600, 100, "white"],
  [700, 84, "black"],
  [800, 68, "black"],
  [900, 52, "black"],
  [950, 36, "black"],
];

export const ACCENT_VARIABLES = SHADES.map(([shade]) => `--brand-${shade}`);

/**
 * The CSS variables for an org's accent, or null for "leave the site as it
 * is" (no colour, an invalid one, or the default).
 */
export function accentVariables(color: string | null | undefined): Record<string, string> | null {
  const hex = normalizeHex(color);
  if (!hex || hex === DEFAULT_BRAND_COLOR) return null;
  return Object.fromEntries(
    SHADES.map(([shade, percent, toward]) => [
      `--brand-${shade}`,
      percent === 100 ? hex : `color-mix(in oklab, ${hex} ${percent}%, ${toward})`,
    ])
  );
}

/**
 * The loading wheel's coloured quarter in an org's accent (RotalySpinner;
 * Dylan 2026-12-21: "their emphasis color"): the colour itself on a light
 * page and the lighter 400 shade on a dark one, the same pair the site's
 * accent uses, so a navy or plum still shows on a dark page. Unlike
 * `accentVariables` the default teal counts: it IS the accent of an org
 * that picked nothing. Null = not a colour (the wheel keeps the logo's amber).
 */
export function wheelAccent(color: string | null | undefined): { light: string; dark: string } | null {
  const hex = normalizeHex(color);
  if (!hex) return null;
  return { light: hex, dark: `color-mix(in oklab, ${hex} 72%, white)` };
}

/** Put the accent on the page, or take it off again (null). */
export function applyAccent(color: string | null | undefined): void {
  const root = document.documentElement.style;
  const vars = accentVariables(color);
  for (const name of ACCENT_VARIABLES) {
    if (vars) root.setProperty(name, vars[name]);
    else root.removeProperty(name);
  }
}
