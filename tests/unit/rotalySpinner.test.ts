import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import RotalySpinner, { AMBER_QUARTER, WHEEL_QUARTERS } from "@/components/common/RotalySpinner";
import { wheelAccent } from "@/lib/webAccent";
import config from "@/tailwind.config";
import { APP_NAME } from "@/lib/brand";
import LoadingScreen, { WheelLoadingScreen, splashIcon } from "@/components/common/LoadingScreen";
import { DEFAULT_LOOK } from "@/lib/orgBranding";

/** The lit quarter's class in the brand look: the org's colour, else amber. */
const LIT = "fill-[var(--wheel-accent,#F2A93B)] dark:fill-[var(--wheel-accent-dark,#F2A93B)]";

// The loading spinner is the wordmark's wheel, drawn from a copy of the
// artwork's path data. These pin the copy to the artwork, the two looks, and
// the turn the keyframes describe.

const root = join(__dirname, "..", "..");
const read = (...parts: string[]) => readFileSync(join(root, ...parts), "utf8");

/** The `class` of each quarter, in drawing order. */
function quarterClasses(markup: string): string[] {
  return [...markup.matchAll(/<path[^>]*class="([^"]*)"/g)].map((m) => m[1]);
}

describe("RotalySpinner", () => {
  it("draws exactly the artwork's four quarters, the amber one second", () => {
    const artwork = read("assets", "rotaly", "rotaly-mark.svg");
    const drawn = [...artwork.matchAll(/<path d="([^"]+)" fill="([^"]+)"/g)];
    expect(drawn.map((m) => m[1].trim())).toEqual(WHEEL_QUARTERS);
    expect(drawn.map((m) => m[2]).indexOf("#F2A93B")).toBe(AMBER_QUARTER);
  });

  it("brand look: three ink quarters (white on dark) and one amber", () => {
    const classes = quarterClasses(renderToStaticMarkup(createElement(RotalySpinner, { look: "brand" })));
    expect(classes).toHaveLength(4);
    expect(classes[AMBER_QUARTER]).toBe(LIT);
    // No org colour given: no variables, so the class falls back to amber.
    expect(renderToStaticMarkup(createElement(RotalySpinner, { look: "brand" }))).not.toContain("--wheel-accent:");
    expect(classes.filter((c) => c === "fill-[#12181F] dark:fill-white")).toHaveLength(3);
  });

  it("brand look with an org's colour: the amber quarter wears it, lighter on dark", () => {
    const markup = renderToStaticMarkup(createElement(RotalySpinner, { look: "brand", accent: "#1E3A5F" }));
    expect(quarterClasses(markup)[AMBER_QUARTER]).toBe(LIT);
    expect(markup).toContain("--wheel-accent:#1e3a5f");
    expect(markup).toContain("--wheel-accent-dark:color-mix(in oklab, #1e3a5f 72%, white)");
    expect(wheelAccent("#3e8a9e")).toEqual({ light: "#3e8a9e", dark: "color-mix(in oklab, #3e8a9e 72%, white)" });
    expect(wheelAccent("teal-ish")).toBeNull();
    expect(wheelAccent(null)).toBeNull();
    // The small tint spinner follows the text colour, never an org colour.
    expect(renderToStaticMarkup(createElement(RotalySpinner, { accent: "#1e3a5f" }))).not.toContain("--wheel-accent:");
  });

  it("tint look: the text colour, one quarter solid and three faint", () => {
    const classes = quarterClasses(renderToStaticMarkup(createElement(RotalySpinner, {})));
    expect(classes[AMBER_QUARTER]).toBe("fill-current");
    expect(classes.filter((c) => c === "fill-current opacity-30")).toHaveLength(3);
  });

  it("turns only when motion is allowed, and not at all when told to hold still", () => {
    const turning = renderToStaticMarkup(createElement(RotalySpinner, {}));
    const still = renderToStaticMarkup(createElement(RotalySpinner, { spinning: false }));
    expect(turning).toContain("motion-safe:animate-wheel");
    expect(turning).not.toMatch(/[" ]animate-wheel/);
    expect(still).not.toContain("animate-wheel");
  });

  it("the wheel keyframes are four quarter turns ending on a full one", () => {
    const theme = config.theme?.extend as {
      keyframes: Record<string, Record<string, { transform: string }>>;
      animation: Record<string, string>;
    };
    const turns = Object.values(theme.keyframes.wheel).map((step) => step.transform);
    expect(turns).toEqual([0, 90, 180, 270, 360].map((d) => `rotate(${d}deg)`));
    expect(theme.animation.wheel).toBe("wheel 2.4s infinite");
  });

  it("the full-screen wheel is drawn oversized and scaled back in every step", () => {
    const markup = renderToStaticMarkup(createElement(RotalySpinner, { look: "brand", className: "h-20 w-20" }));
    // The box has the size asked for; the drawing inside it turns.
    expect(markup).toMatch(/^<span class="relative block h-20 w-20"><svg/);
    expect(markup).toContain("wheel-sharp motion-safe:animate-wheel-click");
    expect(renderToStaticMarkup(createElement(RotalySpinner, { look: "brand", spinning: false }))).not.toContain("animate-");
    const theme = config.theme?.extend as { keyframes: Record<string, Record<string, { transform: string }>> };
    // A step without the scale would flash the wheel at its drawn size.
    expect(Object.values(theme.keyframes["wheel-click"]).map((step) => step.transform)).toEqual(
      [0, 90, 180, 270, 360].map((d) => `rotate(${d}deg) scale(calc(1 / var(--wheel-oversize)))`)
    );
    // Standing still (reduced motion) it needs the same scale from the sheet.
    expect(read("app", "globals.css")).toMatch(
      /\.wheel-sharp \{[^}]*--wheel-oversize: 2;[^}]*transform: scale\(calc\(1 \/ var\(--wheel-oversize\)\)\)/
    );
  });

  it("the splash keeps an org's own icon, and shows the wheel only for the default look", () => {
    expect(splashIcon({ ...DEFAULT_LOOK, appIcon: "sunrise" })).toBe("sunrise");
    expect(splashIcon(DEFAULT_LOOK)).toBeNull();
    expect(splashIcon({ ...DEFAULT_LOOK, appIcon: "ink" })).toBeNull();
    expect(splashIcon({ ...DEFAULT_LOOK, appIcon: "teal" })).toBeNull();
    // The default look (the server render, a first visit) draws the wheel.
    expect(renderToStaticMarkup(createElement(WheelLoadingScreen))).toContain("animate-wheel");
    // No line under the name (Dylan 2026-12-22).
    expect(renderToStaticMarkup(createElement(WheelLoadingScreen))).not.toMatch(/<p[ >]/);
  });

  // Dylan 2026-12-26: the old loader is back "for now". Switching LOADER to
  // "wheel" in LoadingScreen.tsx means dropping this test.
  it("steps aside for the tapestry splash, whose every animation is defined", () => {
    const html = renderToStaticMarkup(createElement(LoadingScreen));
    expect(html).toContain(APP_NAME);
    expect(html).not.toContain("animate-wheel");
    const theme = config.theme?.extend as { keyframes: object; animation: object };
    for (const name of ["equalize", "pulse-name", "radiate"]) {
      expect(html).toContain(`motion-safe:animate-${name}`);
      expect(theme.keyframes).toHaveProperty([name]);
      expect(theme.animation).toHaveProperty([name]);
    }
  });

  it("is what the wheel's full-screen loader and the pull-to-refresh mark show", () => {
    expect(read("components", "common", "LoadingScreen.tsx")).toContain('<RotalySpinner look="brand"');
    expect(read("components", "common", "LoadingScreen.tsx")).toContain("accent={remembered?.brandColor}");
    expect(read("components", "PullToRefresh.tsx")).toContain("<RotalySpinner");
    expect(read("components", "PullToRefresh.tsx")).not.toContain("animate-spin");
  });
});
