// The org look this device last saw, remembered so the loading screen can
// wear it BEFORE anything has loaded (the splash shows while the session and
// the org list are still on their way). Written by the navbar whenever my
// orgs load; read by LoadingScreen. The name remembered is the active org's
// (its chosen app name, else the org's own name: `loadingName`), and its
// accent colours the wheel's one coloured quarter. A device that has never
// signed in has the default line, no name and the logo's own amber.
//
// localStorage can throw (private mode, a blocked store), so every access is
// wrapped and a failure just means "nothing remembered".

import { normalizeHex } from "./colors";
import { DEFAULT_LOOK, isAppIcon, type OrgLook } from "./orgBranding";

export const LOOK_STORAGE_KEY = "rotaly.look";

export type RememberedLook = Pick<OrgLook, "appName" | "appIcon" | "loadingMessage" | "brandColor">;

/** Parse what was stored; anything missing or malformed falls back per field. */
export function parseRememberedLook(raw: string | null): RememberedLook | null {
  if (!raw) return null;
  try {
    const v = JSON.parse(raw) as Partial<RememberedLook>;
    const text = (s: unknown, fallback: string) =>
      typeof s === "string" && s.trim() ? s.trim() : fallback;
    return {
      appName: text(v.appName, DEFAULT_LOOK.appName),
      appIcon: isAppIcon(v.appIcon) ? v.appIcon : DEFAULT_LOOK.appIcon,
      loadingMessage: text(v.loadingMessage, DEFAULT_LOOK.loadingMessage),
      // The wheel's coloured quarter. A look remembered before the colour
      // was stored reads as the default teal, which is what such an org has.
      brandColor: normalizeHex(v.brandColor) ?? DEFAULT_LOOK.brandColor,
    };
  } catch {
    return null;
  }
}

/**
 * The name the loading screen shows: the one remembered, unless that is the
 * product's own name. A device that has never signed in, or one that
 * remembered "Rotaly" before org names were stored, shows no name at all.
 */
export function rememberedName(look: RememberedLook | null): string | null {
  if (!look || look.appName === DEFAULT_LOOK.appName) return null;
  return look.appName;
}

export function readRememberedLookRaw(): string | null {
  try {
    return window.localStorage.getItem(LOOK_STORAGE_KEY);
  } catch {
    return null;
  }
}

export function rememberLook(look: RememberedLook): void {
  try {
    const raw = JSON.stringify({
      appName: look.appName,
      appIcon: look.appIcon,
      loadingMessage: look.loadingMessage,
      brandColor: look.brandColor,
    });
    if (window.localStorage.getItem(LOOK_STORAGE_KEY) !== raw) {
      window.localStorage.setItem(LOOK_STORAGE_KEY, raw);
    }
  } catch {
    // Nothing remembered: the next splash shows the defaults.
  }
}

/** Signing out: the next splash names no org (it shows the defaults). */
export function forgetLook(): void {
  try {
    window.localStorage.removeItem(LOOK_STORAGE_KEY);
  } catch {
    // Nothing to forget.
  }
}
