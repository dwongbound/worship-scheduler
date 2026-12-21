import { describe, expect, it } from "vitest";
import { parseRememberedLook } from "@/lib/brandCache";
import { DEFAULT_LOOK } from "@/lib/orgBranding";

describe("parseRememberedLook", () => {
  it("is nothing when nothing was remembered (the splash shows the defaults)", () => {
    expect(parseRememberedLook(null)).toBeNull();
    expect(parseRememberedLook("not json")).toBeNull();
  });
  it("reads a remembered look", () => {
    const raw = JSON.stringify({ appName: "Grace", appIcon: "teal", loadingMessage: "Hi" });
    expect(parseRememberedLook(raw)).toEqual({ appName: "Grace", appIcon: "teal", loadingMessage: "Hi" });
  });
  it("falls back per field on anything odd", () => {
    expect(parseRememberedLook(JSON.stringify({ appName: " ", appIcon: "retired" }))).toEqual({
      appName: DEFAULT_LOOK.appName,
      appIcon: DEFAULT_LOOK.appIcon,
      loadingMessage: DEFAULT_LOOK.loadingMessage,
    });
  });
});
