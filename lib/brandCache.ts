// The org look this device last saw, remembered so the loading screen can
// wear it BEFORE anything has loaded (the splash shows while the session and
// the org list are still on their way). Written by the navbar whenever my
// orgs load; read by LoadingScreen. A device that has never signed in, or
// whose org changed nothing, has the defaults, so it looks exactly as before.
//
// localStorage can throw (private mode, a blocked store), so every access is
// wrapped and a failure just means "nothing remembered".

import { DEFAULT_LOOK, isAppIcon, type OrgLook } from "./orgBranding";

export const LOOK_STORAGE_KEY = "rotaly.look";

export type RememberedLook = Pick<OrgLook, "appName" | "appIcon" | "loadingMessage">;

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
    };
  } catch {
    return null;
  }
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
    });
    if (window.localStorage.getItem(LOOK_STORAGE_KEY) !== raw) {
      window.localStorage.setItem(LOOK_STORAGE_KEY, raw);
    }
  } catch {
    // Nothing remembered: the next splash shows the defaults.
  }
}
