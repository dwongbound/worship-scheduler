import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import RotalySpinner, { AMBER_QUARTER, WHEEL_QUARTERS } from "@/components/common/RotalySpinner";
import config from "@/tailwind.config";
import LoadingScreen, { splashIcon } from "@/components/common/LoadingScreen";
import { DEFAULT_LOOK } from "@/lib/orgBranding";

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
    expect(classes[AMBER_QUARTER]).toBe("fill-[#F2A93B]");
    expect(classes.filter((c) => c === "fill-[#12181F] dark:fill-white")).toHaveLength(3);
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

  it("the splash keeps an org's own icon, and shows the wheel only for the default look", () => {
    expect(splashIcon({ ...DEFAULT_LOOK, appIcon: "sunrise" })).toBe("sunrise");
    expect(splashIcon(DEFAULT_LOOK)).toBeNull();
    expect(splashIcon({ ...DEFAULT_LOOK, appIcon: "ink" })).toBeNull();
    expect(splashIcon({ ...DEFAULT_LOOK, appIcon: "teal" })).toBeNull();
    // The default look (the server render, a first visit) draws the wheel.
    expect(renderToStaticMarkup(createElement(LoadingScreen))).toContain("animate-wheel");
  });

  it("is what the full-screen loader and the pull-to-refresh mark show", () => {
    expect(read("components", "common", "LoadingScreen.tsx")).toContain('<RotalySpinner look="brand"');
    expect(read("components", "PullToRefresh.tsx")).toContain("<RotalySpinner");
    expect(read("components", "PullToRefresh.tsx")).not.toContain("animate-spin");
  });
});
