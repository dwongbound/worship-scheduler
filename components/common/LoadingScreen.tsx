"use client";
// Full-screen loading splash shown while the app boots or a route loads.
// Wired into app/loading.tsx so Next.js shows it during route-level Suspense.
//
// One calm screen for everyone (Dylan, 2026-12-20: the old equalizer, rings
// and red pulsing name were "too much going on"): the Rotaly wheel turning
// (RotalySpinner; Dylan 2026-12-21, in place of the org's icon breathing;
// its one coloured quarter is the org's accent, "their emphasis color"),
// the active org's name, and its loading message. The name is the app name
// the org chose in Org settings → Customize, else the org's own name, never
// "Rotaly" (Dylan 2026-12-21); both are as this device last saw them
// (lib/brandCache.ts), because the splash shows before anything has loaded.
// Nothing remembered (a first visit) = no name and the default line.

import { useMemo, useSyncExternalStore } from "react";
import { parseRememberedLook, readRememberedLookRaw, rememberedName } from "@/lib/brandCache";
import { DEFAULT_LOOK } from "@/lib/orgBranding";
import RotalySpinner from "./RotalySpinner";

// The store never changes while a splash is up, so there's nothing to listen to.
const noSubscribe = () => () => {};

export default function LoadingScreen() {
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
        bg-gray-50 px-6 dark:bg-gray-900"
    >
      {/* The one moving thing; still when the person asked for less motion. */}
      {/* Its coloured quarter is the org's accent; amber when no org is known. */}
      <RotalySpinner look="brand" className="mb-2 h-16 w-16" accent={remembered?.brandColor} />
      {name && (
        <h1 className="text-2xl font-semibold tracking-tight text-gray-900 dark:text-gray-100">
          {name}
        </h1>
      )}
      <p className="max-w-sm text-center text-sm text-gray-500 dark:text-gray-400">
        {look.loadingMessage}
      </p>
      <span className="sr-only">Loading…</span>
    </div>
  );
}
