"use client";
// Full-screen loading splash shown while the app boots or a route loads.
// The app name breathes (pulses) above a set of animated "worship" equalizer
// bars, framed by radiating rings of light. Wired into app/loading.tsx so
// Next.js shows it during route-level Suspense.
//
// The name, the line under it and (if it chose one) the icon are the org's
// own, from Org settings → Customize, as this device last saw them
// (lib/brandCache.ts) — the splash shows before anything has loaded. Nothing
// remembered, or an org that changed nothing = "Rotaly", the default line and
// no icon: exactly the splash as it always was.

import { useMemo, useSyncExternalStore } from "react";
import { parseRememberedLook, readRememberedLookRaw } from "@/lib/brandCache";
import { DEFAULT_APP_ICON, DEFAULT_LOOK } from "@/lib/orgBranding";

// The store never changes while a splash is up, so there's nothing to listen to.
const noSubscribe = () => () => {};

// Equalizer bar heights + per-bar timing, tuned so it reads like music
// rather than a mechanical loop.
//
// The colours are left over from an older favicon (a woven grid of orange,
// crimson, teal, yellow and green) that the "tw" mark replaced. They're kept
// deliberately for now — the splash is the one place with any colour in it,
// and a monochrome equalizer reads as broken rather than restrained. Worth
// revisiting as a palette, not as a find-and-replace.
const BARS = [
  { h: "h-6", delay: "0s", dur: "0.9s", color: "#E0913C" },
  { h: "h-10", delay: "0.15s", dur: "1.1s", color: "#C13454" },
  { h: "h-14", delay: "0.3s", dur: "0.8s", color: "#3E8A9E" },
  { h: "h-10", delay: "0.05s", dur: "1.2s", color: "#E8D06A" },
  { h: "h-8", delay: "0.25s", dur: "1s", color: "#2E6E5E" },
];

export default function LoadingScreen() {
  // The server (and hydration) render the defaults; the browser reads what it
  // remembered. Raw string as the snapshot, so it's stable between renders.
  const raw = useSyncExternalStore(noSubscribe, readRememberedLookRaw, () => null);
  const look = useMemo(() => parseRememberedLook(raw) ?? DEFAULT_LOOK, [raw]);
  const customIcon = look.appIcon !== DEFAULT_APP_ICON ? look.appIcon : null;

  // An org with its own icon gets a calm splash: the icon breathing, the
  // name, the line. Nothing else (Dylan, 2026-12-20: "too much going on" with
  // the icon stacked on the equalizer). No icon of its own = the splash below,
  // exactly as it always was.
  if (customIcon) {
    return (
      <div
        role="status"
        aria-label="Loading"
        className="fixed inset-0 z-20 flex flex-col items-center justify-center gap-5
          bg-gray-50 dark:bg-gray-900"
      >
        {/* eslint-disable-next-line @next/next/no-img-element -- a tiny static preview */}
        <img
          src={`/app-icons/${customIcon}.png`}
          alt=""
          width={88}
          height={88}
          className="h-22 w-22 animate-pulse-name rounded-[22%] shadow-lg"
        />
        <h1 className="mt-2 text-2xl font-semibold tracking-tight text-gray-900 dark:text-gray-100">
          {look.appName}
        </h1>
        <p className="max-w-sm px-6 text-center text-sm text-gray-500 dark:text-gray-400">
          {look.loadingMessage}
        </p>
        <span className="sr-only">Loading…</span>
      </div>
    );
  }

  return (
    // z-20 sits below the sticky navbar (z-30) so the nav stays visible while
    // a page loads.
    <div
      role="status"
      aria-label="Loading"
      className="fixed inset-0 z-20 flex flex-col items-center justify-center gap-8
        bg-gray-50 dark:bg-gray-900"
    >
      {/* Mark: radiating rings behind the animated worship equalizer. */}
      <div className="relative flex h-40 w-40 items-center justify-center">
        <span
          className="absolute h-24 w-24 rounded-full animate-radiate"
          style={{ backgroundColor: "rgba(193,52,84,0.18)" }}
        />
        <span
          className="absolute h-24 w-24 rounded-full animate-radiate"
          style={{ backgroundColor: "rgba(62,138,158,0.18)", animationDelay: "1s" }}
        />
        <div className="flex items-end gap-1.5" aria-hidden="true">
          {BARS.map((bar, i) => (
            <span
              key={i}
              className={`${bar.h} w-2.5 origin-bottom rounded-full animate-equalize`}
              style={{
                backgroundColor: bar.color,
                animationDelay: bar.delay,
                animationDuration: bar.dur,
              }}
            />
          ))}
        </div>
      </div>

      {/* Pulsing app name (favicon crimson). */}
      <h1
        className="animate-pulse-name text-2xl font-bold tracking-tight"
        style={{ color: "#C13454" }}
      >
        {look.appName}
      </h1>

      <p className="max-w-sm px-6 text-center text-sm text-gray-500 dark:text-gray-400">
        {look.loadingMessage}
      </p>
      <span className="sr-only">Loading…</span>
    </div>
  );
}
