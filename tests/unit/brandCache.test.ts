import { describe, expect, it } from "vitest";
import { parseRememberedLook, rememberedName } from "@/lib/brandCache";
import { DEFAULT_LOOK, loadingName } from "@/lib/orgBranding";

describe("parseRememberedLook", () => {
  it("is nothing when nothing was remembered (the splash shows the defaults)", () => {
    expect(parseRememberedLook(null)).toBeNull();
    expect(parseRememberedLook("not json")).toBeNull();
  });
  it("reads a remembered look", () => {
    const look = { appName: "Grace", appIcon: "teal", brandColor: "#b3283c" };
    expect(parseRememberedLook(JSON.stringify(look))).toEqual(look);
    // A line remembered by an older version is ignored: there's no subline now.
    expect(parseRememberedLook(JSON.stringify({ ...look, loadingMessage: "Hi" }))).toEqual(look);
  });
  it("falls back per field on anything odd", () => {
    expect(parseRememberedLook(JSON.stringify({ appName: " ", appIcon: "retired" }))).toEqual({
      appName: DEFAULT_LOOK.appName,
      appIcon: DEFAULT_LOOK.appIcon,
      brandColor: DEFAULT_LOOK.brandColor,
    });
    // A look remembered before the colour was stored, or with a bad one.
    expect(parseRememberedLook(JSON.stringify({ appName: "Grace", brandColor: "red" }))?.brandColor).toBe(
      DEFAULT_LOOK.brandColor
    );
  });
});

// The loading screen names the active org, never the product (Dylan 2026-12-21).
describe("the loading screen's name", () => {
  it("is the app name the org chose, else the org's own name", () => {
    expect(loadingName({ name: "Grace Church", appName: "Grace Sundays" })).toBe("Grace Sundays");
    expect(loadingName({ name: "Grace Church", appName: DEFAULT_LOOK.appName })).toBe("Grace Church");
    expect(loadingName({ name: " Grace Church ", appName: " " })).toBe("Grace Church");
    expect(loadingName({ name: "Grace Church" })).toBe("Grace Church");
  });
  it("is nothing without an org", () => {
    expect(loadingName(null)).toBeNull();
  });
  it("shows what was remembered, and no name for nothing or for the product's own", () => {
    const look = (appName: string) => ({ appName, appIcon: "teal", brandColor: "#3e8a9e" });
    expect(rememberedName(look("Grace Church"))).toBe("Grace Church");
    expect(rememberedName(look(DEFAULT_LOOK.appName))).toBeNull();
    expect(rememberedName(null)).toBeNull();
  });
});

describe("forgetLook", () => {
  it("clears the remembered org so the next splash names none", async () => {
    const store = new Map<string, string>();
    const ls = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v), removeItem: (k: string) => void store.delete(k) };
    (globalThis as unknown as { window: unknown }).window = { localStorage: ls };
    const { rememberLook, forgetLook, readRememberedLookRaw } = await import("@/lib/brandCache");
    rememberLook({ appName: "Sunday Church", appIcon: "ink", brandColor: "#b3283c" });
    expect(readRememberedLookRaw()).toContain("Sunday Church");
    forgetLook();
    expect(readRememberedLookRaw()).toBeNull();
  });
});
