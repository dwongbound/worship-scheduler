import { existsSync, readFileSync } from "fs";
import path from "path";
import { describe, expect, it } from "vitest";
import {
  APP_ICONS,
  DEFAULT_APP_ICON,
  DEFAULT_BRAND_COLOR,
  orgBranding,
  parseAppIcon,
  parseBrandColor,
  navbarIcon,
} from "@/lib/orgBranding";

const root = path.resolve(__dirname, "../..");

describe("parseAppIcon", () => {
  it("accepts a known key", () => {
    expect(parseAppIcon("teal")).toBe("teal");
  });
  it("stores the default, and null, as null", () => {
    expect(parseAppIcon(DEFAULT_APP_ICON)).toBeNull();
    expect(parseAppIcon(null)).toBeNull();
  });
  it("refuses anything else", () => {
    expect(parseAppIcon("my-logo")).toBeUndefined();
    expect(parseAppIcon(3)).toBeUndefined();
  });
});

describe("parseBrandColor", () => {
  it("normalizes a colour", () => {
    expect(parseBrandColor("#ABC")).toBe("#aabbcc");
    expect(parseBrandColor(" 6b3fa0 ")).toBe("#6b3fa0");
  });
  it("stores the default, null and blank as null", () => {
    expect(parseBrandColor(DEFAULT_BRAND_COLOR.toUpperCase())).toBeNull();
    expect(parseBrandColor(null)).toBeNull();
    expect(parseBrandColor("")).toBeNull();
  });
  it("refuses a non-colour", () => {
    expect(parseBrandColor("teal")).toBeUndefined();
  });
});

describe("orgBranding", () => {
  it("fills in the defaults", () => {
    expect(orgBranding({ appIcon: null, brandColor: null })).toEqual({
      appIcon: DEFAULT_APP_ICON,
      brandColor: DEFAULT_BRAND_COLOR,
    });
  });
  it("ignores an icon the app no longer ships", () => {
    expect(orgBranding({ appIcon: "retired", brandColor: "#112233" })).toEqual({
      appIcon: DEFAULT_APP_ICON,
      brandColor: "#112233",
    });
  });
});

// The catalog is three lists that must agree: this file's keys, the icons the
// iPhone app actually ships, and the web's previews of them. An icon key the
// app doesn't carry would be saved happily and then do nothing on a phone.
describe("the icon catalog matches what ships", () => {
  it("has an app icon set and a web preview for every key", () => {
    for (const { key } of APP_ICONS) {
      const set = key === DEFAULT_APP_ICON ? "AppIcon" : `AppIcon-${key}`;
      expect(existsSync(path.join(root, "ios/App/Assets.xcassets", `${set}.appiconset`)), set).toBe(true);
      expect(existsSync(path.join(root, "public/app-icons", `${key}.png`)), key).toBe(true);
    }
  });

  it("lists every alternate icon in the iOS build settings and in AppIcons.swift", () => {
    const project = readFileSync(path.join(root, "ios/project.yml"), "utf8");
    const swift = readFileSync(path.join(root, "ios/App/AppIcons.swift"), "utf8");
    for (const { key } of APP_ICONS) {
      expect(swift, key).toContain(`"${key}"`);
      if (key !== DEFAULT_APP_ICON) expect(project, key).toContain(`AppIcon-${key}`);
    }
  });
});

// The Rotaly artwork (assets/rotaly) is what ships: the web mark, favicon and
// apple icon read it, and the iPhone app's primary icon is its ink tile.
describe("the Rotaly mark is what ships", () => {
  it("points the web logo and icon routes at assets/rotaly files that exist", () => {
    const logo = readFileSync(path.join(root, "components/Logo.tsx"), "utf8");
    const brand = readFileSync(path.join(root, "lib/brandMark.ts"), "utf8");
    expect(logo).toContain("@/assets/rotaly/");
    expect(logo).not.toContain("tw-logo");
    const files = [...brand.matchAll(/_FILE = "([^"]+)"/g)].map((m) => m[1]);
    expect(files.length).toBe(2);
    for (const file of files) expect(existsSync(path.join(root, "assets/rotaly", file)), file).toBe(true);
  });

  it("keeps Classic tw as the default icon, with the Rotaly ink tile as an option", () => {
    const sets = path.join(root, "ios/App/Assets.xcassets");
    const ink = readFileSync(path.join(sets, "AppIcon-ink.appiconset/AppIcon-ink-1024.png"));
    expect(ink.equals(readFileSync(path.join(root, "assets/rotaly/rotaly-icon-ink-1024.png")))).toBe(true);
    expect(DEFAULT_APP_ICON).toBe("classic");
    expect(APP_ICONS[0].key).toBe("classic");
  });
});

describe("navbarIcon", () => {
  const orgs = [
    { id: "a", appIcon: "teal" },
    { id: "b", appIcon: "classic" },
    { id: "c" },
  ];
  it("shows the viewed org's icon", () => {
    expect(navbarIcon(orgs, "b", "a")).toBe("classic");
  });
  it("falls back to the admin tabs' org, then my first, when viewing all", () => {
    expect(navbarIcon(orgs, "all", "a")).toBe("teal");
    expect(navbarIcon(orgs, "all", "")).toBe("teal");
  });
  it("uses the default for an org with no icon of its own", () => {
    expect(navbarIcon(orgs, "c", "")).toBe(DEFAULT_APP_ICON);
  });
  it("has nothing to show before my orgs load", () => {
    expect(navbarIcon(null, "all", "")).toBeNull();
    expect(navbarIcon([], "all", "")).toBeNull();
  });
});
