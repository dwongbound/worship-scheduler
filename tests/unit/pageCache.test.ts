// Unit tests for what a tab shows while it refreshes (lib/pageCache.ts).
import { beforeEach, describe, expect, it } from "vitest";
import {
  forgetPages,
  hasKeptPage,
  keepPage,
  keptPage,
  pageKey,
  unlessSame,
} from "@/lib/pageCache";

describe("kept pages", () => {
  beforeEach(forgetPages);

  it("gives back what the tab last showed", () => {
    const key = pageKey("/calendar", "ada", "org1");
    expect(keptPage(key)).toBeUndefined();
    keepPage(key, { sets: [1] });
    expect(keptPage(key)).toEqual({ sets: [1] });
  });

  it("never crosses people or orgs", () => {
    keepPage(pageKey("/calendar", "ada", "org1"), "hers");
    expect(keptPage(pageKey("/calendar", "bo", "org1"))).toBeUndefined();
    expect(keptPage(pageKey("/calendar", "ada", "org2"))).toBeUndefined();
    expect(keptPage(pageKey("/calendar", "ada", "all"))).toBeUndefined();
  });

  it("knows which tabs have something to show", () => {
    keepPage(pageKey("/set-manager", "ada", "all"), []);
    expect(hasKeptPage("/set-manager")).toBe(true);
    expect(hasKeptPage("/calendar")).toBe(false);
  });

  it("keeps nothing after a sign-out", () => {
    keepPage(pageKey("/calendar", "ada", "all"), "hers");
    forgetPages();
    expect(hasKeptPage("/calendar")).toBe(false);
  });
});

describe("unlessSame", () => {
  it("holds on to the shown object when nothing changed", () => {
    const shown = [{ id: "a", roles: ["KEYS"] }];
    expect(unlessSame(shown, [{ id: "a", roles: ["KEYS"] }])).toBe(shown);
  });

  it("takes the fresh one when anything did", () => {
    const fresh = [{ id: "a", roles: [] }];
    expect(unlessSame<unknown>([{ id: "a", roles: ["KEYS"] }], fresh)).toBe(fresh);
  });
});
