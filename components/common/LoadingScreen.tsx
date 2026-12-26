"use client";
// Full-screen loading splash shown while the app boots or a route loads.
// Wired into app/loading.tsx so Next.js shows it during route-level Suspense.
//
// TWO looks, and LOADER below picks the one that shows. "tapestry" is the
// splash from before the wheel (TapestryLoadingScreen), back "for now" (Dylan
// 2026-12-26). To return to the wheel, set LOADER to "wheel".
//
// The wheel: one calm screen for everyone (Dylan, 2026-12-20: the old equalizer, rings
// and red pulsing name were "too much going on"): the org's own icon
// breathing gently if it picked one, otherwise the wheel turning
// (RotalySpinner; its one coloured quarter is the org's accent, "their
// emphasis color"), then the active org's name, with no line under it
// (Dylan 2026-12-22: "Dont add a subline anymore"). The
// name is the app name the org chose in Org settings → Customize, else the
// org's own name, never the product's (Dylan 2026-12-21); all are as this device
// last saw them (lib/brandCache.ts), because the splash shows before anything
// has loaded. Nothing remembered (a first visit) = the wheel in the logo's
// amber and no name.

import { useMemo, useSyncExternalStore } from "react";
import { parseRememberedLook, readRememberedLookRaw, rememberedName } from "@/lib/brandCache";
import { DEFAULT_LOOK, ROTALY_ICONS } from "@/lib/orgBranding";
import RotalySpinner from "./RotalySpinner";
import TapestryLoadingScreen from "./TapestryLoadingScreen";

const LOADER = "tapestry" as "tapestry" | "wheel";

// The store never changes while a splash is up, so there's nothing to listen to.
const noSubscribe = () => () => {};

/** The org's own splash icon, or null for the wheel: the default look and
 *  the wheel icons get the wheel. */
export function splashIcon(look: { appIcon: string }): string | null {
  if (look.appIcon === DEFAULT_LOOK.appIcon || ROTALY_ICONS.includes(look.appIcon)) return null;
  return look.appIcon;
}

export default LOADER === "wheel" ? WheelLoadingScreen : TapestryLoadingScreen;

export function WheelLoadingScreen() {
  // The server (and hydration) render the defaults; the browser reads what it
  // remembered. Raw string as the snapshot, so it's stable between renders.
  const raw = useSyncExternalStore(noSubscribe, readRememberedLookRaw, () => null);
  const remembered = useMemo(() => parseRememberedLook(raw), [raw]);
  const look = remembered ?? DEFAULT_LOOK;
  const name = rememberedName(remembered);

  return (
    // z-20 sits below the sticky navbar (z-30) so the nav stays visible while
    // a page loads.
    <div
      role="status"
      aria-label="Loading"
      className="fixed inset-0 z-20 flex flex-col items-center justify-center gap-4
        bg-white px-6 dark:bg-gray-900"
    >
      {/* The one moving thing; still when the person asked for less motion.
          An org's own icon stays its own; the default look gets the wheel,
          its coloured quarter the org's accent (amber when no org is known). */}
      {splashIcon(look) ? (
        // eslint-disable-next-line @next/next/no-img-element -- a tiny static preview
        <img
          src={`/app-icons/${look.appIcon}.png`}
          alt=""
          width={80}
          height={80}
          className="mb-2 h-20 w-20 rounded-[22%] shadow-lg motion-safe:animate-breathe"
        />
      ) : (
        <RotalySpinner look="brand" className="mb-2 h-20 w-20" accent={remembered?.brandColor} />
      )}
      {name && (
        <h1 className="text-2xl font-semibold tracking-tight text-gray-900 dark:text-gray-100">
          {name}
        </h1>
      )}
      <span className="sr-only">Loading…</span>
    </div>
  );
}
