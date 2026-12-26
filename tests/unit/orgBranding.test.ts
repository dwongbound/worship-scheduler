import { existsSync, readdirSync, readFileSync } from "fs";
import path from "path";
import { describe, expect, it } from "vitest";
import { APP_NAME } from "@/lib/brand";
import { BRAND_MARK_PATH } from "@/lib/brandMark";
import {
  APP_ICONS,
  DEFAULT_APP_ICON,
  BRAND_COLOR_PRESETS,
  DEFAULT_APP_NAME,
  DEFAULT_BRAND_COLOR,
  DEFAULT_LOADING_MESSAGE,
  APP_NAME_MAX,
  orgBranding,
  parseBrandText,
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
      appName: DEFAULT_APP_NAME,
      loadingMessage: DEFAULT_LOADING_MESSAGE,
    });
  });
  it("ignores an icon the app no longer ships", () => {
    expect(orgBranding({ appIcon: "retired", brandColor: "#112233" })).toEqual({
      appIcon: DEFAULT_APP_ICON,
      brandColor: "#112233",
      appName: DEFAULT_APP_NAME,
      loadingMessage: DEFAULT_LOADING_MESSAGE,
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

// One name and one mark, everywhere on the web (lib/brand.ts).
describe("the product's name and mark", () => {
  it("draws the logo and the icon routes from the same master", () => {
    const logo = readFileSync(path.join(root, "components/Logo.tsx"), "utf8");
    expect(existsSync(path.join(root, BRAND_MARK_PATH))).toBe(true);
    expect(logo).toContain(`from "@/${BRAND_MARK_PATH}"`);
  });

  // A name typed by hand is one a rename misses. Comments may say what they like.
  it("is spelled only in lib/brand.ts", () => {
    const typed: string[] = [];
    for (const dir of ["app", "components", "lib"]) {
      for (const file of readdirSync(path.join(root, dir), { recursive: true, encoding: "utf8" })) {
        const name = path.join(dir, file);
        if (!/\.tsx?$/.test(file) || name.startsWith("lib/generated") || name === "lib/brand.ts") continue;
        readFileSync(path.join(root, name), "utf8").split("\n").forEach((line, i) => {
          if (/^\s*(\/\/|\*|\/\*|\{\/\*)/.test(line)) return;
          if (/\b(Rotaly|TapWorship)\b/.test(line)) typed.push(`${name}:${i + 1}`);
        });
      }
    }
    expect(typed).toEqual([]);
  });

  it("keeps Classic tw as the default icon, with the ink wheel as an option", () => {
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

// Dylan 2026-12-20: "nothing changes by default". An org nobody has customised
// must look exactly as before: the tw disc in the navbar, the app's own
// accent colour, and no icon switch (which would show iOS's change alert).
describe("an uncustomised org looks as it always did", () => {
  it("draws the navbar's default logo from the original tw master", () => {
    const logo = readFileSync(path.join(root, "components/Logo.tsx"), "utf8");
    const navbar = readFileSync(path.join(root, "components/Navbar.tsx"), "utf8");
    expect(logo).toContain('from "@/assets/tw-logo-master.png"');
    expect(logo).toMatch(/icon !== DEFAULT_APP_ICON[\s\S]*src=\{classic\}/);
    expect(navbar).toContain("icon={logoIcon ?? DEFAULT_APP_ICON}");
  });

  it("keeps the app's accent colour as the default, stored as nothing", () => {
    const accent = JSON.parse(
      readFileSync(path.join(root, "ios/App/Assets.xcassets/AccentColor.colorset/Contents.json"), "utf8")
    );
    const c = accent.colors[0].color.components;
    const hex = `#${[c.red, c.green, c.blue].map((v: string) => v.slice(2).toLowerCase()).join("")}`;
    expect(hex).toBe(DEFAULT_BRAND_COLOR);
    expect(BRAND_COLOR_PRESETS[0]).toBe(DEFAULT_BRAND_COLOR);
    expect(parseBrandColor(DEFAULT_BRAND_COLOR)).toBeNull();
  });

  it("makes Classic tw the default, stored as nothing", () => {
    expect(DEFAULT_APP_ICON).toBe("classic");
    expect(parseAppIcon("classic")).toBeNull();
    expect(orgBranding({ appIcon: null, brandColor: null })).toEqual({
      appIcon: "classic",
      brandColor: DEFAULT_BRAND_COLOR,
      appName: APP_NAME,
      loadingMessage: "\"Let's give a clap offering!\" — Joe Lee",
    });
  });
});

describe("the loading screen's name and message", () => {
  it("stores blank, the default or whitespace as nothing", () => {
    expect(parseBrandText("", APP_NAME_MAX, DEFAULT_APP_NAME)).toBeNull();
    expect(parseBrandText("   ", APP_NAME_MAX, DEFAULT_APP_NAME)).toBeNull();
    expect(parseBrandText(null, APP_NAME_MAX, DEFAULT_APP_NAME)).toBeNull();
    expect(parseBrandText(` ${APP_NAME} `, APP_NAME_MAX, DEFAULT_APP_NAME)).toBeNull();
  });
  it("tidies a real name and refuses one too long or not text", () => {
    expect(parseBrandText("  Grace   Worship ", APP_NAME_MAX, DEFAULT_APP_NAME)).toBe("Grace Worship");
    expect(parseBrandText("x".repeat(APP_NAME_MAX + 1), APP_NAME_MAX, DEFAULT_APP_NAME)).toBeUndefined();
    expect(parseBrandText(42, APP_NAME_MAX, DEFAULT_APP_NAME)).toBeUndefined();
  });
});
