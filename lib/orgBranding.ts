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

/**
 * The name the browser tab carries once an org is known, and the iPhone
 * app's name for itself. Null = this default. The web loading screen never
 * shows the default: it shows the org's name instead (`loadingName`).
 */
export const DEFAULT_APP_NAME = "Rotaly";
export const APP_NAME_MAX = 24;

/** The line under the name on the web splash. Null = this default. */
export const DEFAULT_LOADING_MESSAGE = "\"Let's give a clap offering!\" — Joe Lee";
export const LOADING_MESSAGE_MAX = 120;

/**
 * A PATCH body's free text (`appName`, `loadingMessage`): trimmed, inner runs
 * of whitespace collapsed. Blank or the default itself = null (back to the
 * default); too long or not a string = undefined (the route answers 400).
 */
export function parseBrandText(raw: unknown, max: number, fallback: string): string | null | undefined {
  if (raw === null) return null;
  if (typeof raw !== "string") return undefined;
  const text = raw.trim().replace(/\s+/g, " ");
  if (text === "" || text === fallback) return null;
  return text.length > max ? undefined : text;
}

/** The icons that ARE the Rotaly mark, in other colours: the loading screen
 *  shows the Rotaly wheel for these, as for the default (Branding.rotalyIcons). */
export const ROTALY_ICONS: readonly string[] = ["ink", "paper", "teal", "amber"];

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

export interface OrgLook {
  appIcon: string;
  brandColor: string;
  appName: string;
  loadingMessage: string;
}

/** What the APIs send per org: the stored look, defaults filled in. */
export function orgBranding(org: {
  appIcon: string | null;
  brandColor: string | null;
  appName?: string | null;
  loadingMessage?: string | null;
}): OrgLook {
  return {
    appIcon: isAppIcon(org.appIcon) ? org.appIcon : DEFAULT_APP_ICON,
    brandColor: normalizeHex(org.brandColor) ?? DEFAULT_BRAND_COLOR,
    appName: org.appName?.trim() || DEFAULT_APP_NAME,
    loadingMessage: org.loadingMessage?.trim() || DEFAULT_LOADING_MESSAGE,
  };
}

/**
 * The name the loading screen shows for an org: the app name it chose in
 * Customize, else the org's own name (Dylan 2026-12-21: never "Rotaly"
 * there, the active org's name instead). Null when there is no org.
 */
export function loadingName(org: { name: string; appName?: string | null } | null): string | null {
  if (!org) return null;
  const chosen = org.appName?.trim();
  if (chosen && chosen !== DEFAULT_APP_NAME) return chosen;
  return org.name.trim() || null;
}

/** The defaults, as one look (what a device with nothing remembered shows). */
export const DEFAULT_LOOK: OrgLook = orgBranding({ appIcon: null, brandColor: null });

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
  const org = lookOrg(orgs, viewOrgId, adminOrgId);
  if (!org) return null;
  return isAppIcon(org.appIcon) ? org.appIcon : DEFAULT_APP_ICON;
}

/** The org whose look the signed-in screens wear (same pick as the logo). */
export function lookOrg<T extends { id: string }>(
  orgs: readonly T[] | null,
  viewOrgId: string,
  adminOrgId: string
): T | null {
  if (!orgs || orgs.length === 0) return null;
  return orgs.find((o) => o.id === viewOrgId) ?? orgs.find((o) => o.id === adminOrgId) ?? orgs[0];
}

/**
 * Under "All" on Calendar and My Schedule, which org a set belongs to, so
 * mixed sets tell apart (components/OrgMarker.tsx). null when one org is
 * picked, when I'm in only one, or when the set's org isn't one of mine.
 */
export function orgMarkerFor<T extends { id: string; name: string; appIcon?: string }>(
  orgs: readonly T[] | null,
  viewOrgId: string,
  orgId: string | null | undefined
): { name: string; icon: string } | null {
  if (viewOrgId !== "all" || !orgs || orgs.length < 2 || !orgId) return null;
  const org = orgs.find((o) => o.id === orgId);
  return org ? { name: org.name, icon: org.appIcon ?? DEFAULT_APP_ICON } : null;
}

/**
 * Which org an admin action on the calendar acts in (Preview Mode, New set):
 * the org picked in the chip row when I administer it, else my admin org.
 */
export function actingOrgId(
  viewOrgId: string,
  adminOrgId: string,
  isAdminOf: (orgId: string) => boolean
): string {
  return viewOrgId !== "all" && isAdminOf(viewOrgId) ? viewOrgId : adminOrgId;
}
