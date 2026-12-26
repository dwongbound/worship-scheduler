// The full-screen splash as it was up to the Dec 19, 2026 release: the app's
// name breathing under five "worship" equalizer bars, framed by radiating
// rings. The bars' colours come from an older favicon, a woven grid of orange,
// crimson, teal, yellow and green. Brought back "for now" (Dylan 2026-12-26);
// LoadingScreen's LOADER decides whether it or the wheel shows.
import { APP_NAME } from "@/lib/brand";

// Fixed subtext, the same on every full-screen loader, by design.
const SUBTEXT = "\"Let's give a clap offering!\" — Joe Lee";

// Bar heights + per-bar timing, tuned so it reads like music rather than a
// mechanical loop.
const BARS = [
  { h: "h-6", delay: "0s", dur: "0.9s", color: "#E0913C" },
  { h: "h-10", delay: "0.15s", dur: "1.1s", color: "#C13454" },
  { h: "h-14", delay: "0.3s", dur: "0.8s", color: "#3E8A9E" },
  { h: "h-10", delay: "0.05s", dur: "1.2s", color: "#E8D06A" },
  { h: "h-8", delay: "0.25s", dur: "1s", color: "#2E6E5E" },
];

export default function TapestryLoadingScreen() {
  return (
    // z-20 sits below the sticky navbar (z-30) so the nav stays visible while
    // a page loads.
    <div
      role="status"
      aria-label="Loading"
      className="fixed inset-0 z-20 flex flex-col items-center justify-center gap-8
        bg-gray-50 dark:bg-gray-900"
    >
      {/* Mark: radiating rings behind the equalizer. */}
      <div className="relative flex h-40 w-40 items-center justify-center">
        <span
          className="absolute h-24 w-24 rounded-full motion-safe:animate-radiate"
          style={{ backgroundColor: "rgba(193,52,84,0.18)" }}
        />
        <span
          className="absolute h-24 w-24 rounded-full motion-safe:animate-radiate"
          style={{ backgroundColor: "rgba(62,138,158,0.18)", animationDelay: "1s" }}
        />
        <div className="flex items-end gap-1.5" aria-hidden="true">
          {BARS.map((bar) => (
            <span
              key={bar.color}
              className={`${bar.h} w-2.5 origin-bottom rounded-full motion-safe:animate-equalize`}
              style={{
                backgroundColor: bar.color,
                animationDelay: bar.delay,
                animationDuration: bar.dur,
              }}
            />
          ))}
        </div>
      </div>

      <h1
        className="text-2xl font-bold tracking-tight motion-safe:animate-pulse-name"
        style={{ color: "#C13454" }}
      >
        {APP_NAME}
      </h1>

      <p className="text-sm text-gray-500 dark:text-gray-400">{SUBTEXT}</p>
      <span className="sr-only">Loading…</span>
    </div>
  );
}
