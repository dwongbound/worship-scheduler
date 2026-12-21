// An org's look in the iPhone app: which built-in home-screen icon it uses and
// its accent colour. Set by an org admin (the app's Account tab, or Org
// settings on the web); read by every member's app through GET /api/me.
//
// Why a fixed catalog of icons and not an upload: iOS only lets an app switch
// to icons that were built into that version of the app (alternate app icons).
// A picture can't be downloaded and put on the home screen at runtime. So the
// keys below are the icons the app ships, and adding one means a new app build
// — the iOS asset catalog (ios/App/Assets.xcassets/AppIcon-<key>) and
// ios/App/AppIcons.swift carry the same list.
//
// The accent colour has no such limit: it's any "#rrggbb", applied live.

import { normalizeHex } from "./colors";

export interface AppIconDef {
  key: string;
  label: string;
}

/**
 * The icons the iPhone app ships, in picker order: the original "tw" (the
 * default, and the app's own primary icon, so also what null means) and the
 * Rotaly wheel in its four colourways (assets/rotaly).
 */
export const APP_ICONS: readonly AppIconDef[] = [
  { key: "classic", label: "Classic tw" },
  { key: "ink", label: "Rotaly" },
  { key: "paper", label: "Rotaly paper" },
  { key: "teal", label: "Rotaly teal" },
  { key: "amber", label: "Rotaly amber" },
];

export const DEFAULT_APP_ICON = "classic";

/** The brand teal: what an org with no colour of its own looks like. */
export const DEFAULT_BRAND_COLOR = "#3e8a9e";

/** Colours offered as one tap in the pickers (any hex is accepted). */
export const BRAND_COLOR_PRESETS: readonly string[] = [
  "#3e8a9e", // teal (the default)
  "#1e3a5f", // navy
  "#6b3fa0", // plum
  "#b3283c", // crimson
  "#2f6b45", // forest
  "#e0762b", // sunset
  "#4f46e5", // indigo
  "#db2777", // pink
];

export function isAppIcon(key: unknown): key is string {
  return typeof key === "string" && APP_ICONS.some((i) => i.key === key);
}

/**
 * A PATCH body's `appIcon`: a known key, or null to go back to the default.
 * `undefined` = not a valid value (the route answers 400).
 */
export function parseAppIcon(raw: unknown): string | null | undefined {
  if (raw === null || raw === DEFAULT_APP_ICON) return null;
  return isAppIcon(raw) ? raw : undefined;
}

/**
 * A PATCH body's `brandColor`: "#rrggbb", or null to go back to the default.
 * `undefined` = not a colour (the route answers 400).
 */
export function parseBrandColor(raw: unknown): string | null | undefined {
  if (raw === null || raw === "") return null;
  const hex = normalizeHex(raw);
  if (!hex) return undefined;
  return hex === DEFAULT_BRAND_COLOR ? null : hex;
}

/** What GET /api/me sends per membership: the stored look, defaults filled. */
export function orgBranding(org: { appIcon: string | null; brandColor: string | null }): {
  appIcon: string;
  brandColor: string;
} {
  return {
    appIcon: isAppIcon(org.appIcon) ? org.appIcon : DEFAULT_APP_ICON,
    brandColor: normalizeHex(org.brandColor) ?? DEFAULT_BRAND_COLOR,
  };
}

/**
 * Which org's icon the navbar shows as its logo: the org I'm viewing, else
 * the org the admin tabs are on, else my first org. "All orgs" has no one
 * org, so it falls through the same way. Null until my orgs have loaded (the
 * navbar keeps the Rotaly mark meanwhile, rather than flashing a default).
 */
export function navbarIcon(
  orgs: readonly { id: string; appIcon?: string }[] | null,
  viewOrgId: string,
  adminOrgId: string
): string | null {
  if (!orgs || orgs.length === 0) return null;
  const org =
    orgs.find((o) => o.id === viewOrgId) ?? orgs.find((o) => o.id === adminOrgId) ?? orgs[0];
  return isAppIcon(org.appIcon) ? org.appIcon : DEFAULT_APP_ICON;
}
