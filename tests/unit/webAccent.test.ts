import { describe, expect, it } from "vitest";
import { ACCENT_VARIABLES, accentVariables } from "@/lib/webAccent";
import { DEFAULT_BRAND_COLOR } from "@/lib/orgBranding";

describe("accentVariables", () => {
  // "Nothing changes by default" (Dylan 2026-12-20): no colour, the default
  // colour or junk all leave the site on today's teal.
  it("sets nothing for an org with no colour of its own", () => {
    expect(accentVariables(null)).toBeNull();
    expect(accentVariables(undefined)).toBeNull();
    expect(accentVariables(DEFAULT_BRAND_COLOR)).toBeNull();
    expect(accentVariables("not a colour")).toBeNull();
  });

  it("retints every indigo shade from the org's colour", () => {
    const vars = accentVariables("#b3283c")!;
    expect(Object.keys(vars)).toEqual(ACCENT_VARIABLES);
    expect(vars["--brand-600"]).toBe("#b3283c");
    // Lighter toward 50 (what dark mode's -400 classes read), darker toward 950.
    expect(vars["--brand-400"]).toContain("white");
    expect(vars["--brand-800"]).toContain("black");
  });
});

// Every indigo shade must fall back to today's exact teal when no org colour
// is set, or "nothing changes by default" breaks for every org.
describe("tailwind indigo palette", () => {
  it("reads --brand-<shade> with today's teal as the fallback", async () => {
    const { readFileSync } = await import("fs");
    const cfg = readFileSync("tailwind.config.ts", "utf8");
    for (const v of ACCENT_VARIABLES) {
      expect(cfg).toMatch(new RegExp(`"var\\(${v}, #[0-9a-f]{6}\\)"`));
    }
    expect(cfg).toContain('600: "var(--brand-600, #3e8a9e)"');
  });
});
