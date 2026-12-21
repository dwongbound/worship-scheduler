import { describe, expect, it } from "vitest";
import { actingOrgId, orgMarkerFor } from "@/lib/orgBranding";

const orgs = [
  { id: "a", name: "Sunday Church", appIcon: "ink" },
  { id: "b", name: "Youth Ministry" },
];

describe("orgMarkerFor — which org a set shows under All", () => {
  it("marks a set with its org under All", () => {
    expect(orgMarkerFor(orgs, "all", "a")).toEqual({ name: "Sunday Church", icon: "ink" });
  });
  it("falls back to the default icon", () => {
    expect(orgMarkerFor(orgs, "all", "b")?.icon).toBe("classic");
  });
  it("marks nothing once one org is picked", () => {
    expect(orgMarkerFor(orgs, "a", "a")).toBeNull();
  });
  it("marks nothing for someone in one org", () => {
    expect(orgMarkerFor([orgs[0]], "all", "a")).toBeNull();
  });
  it("marks nothing for a set with no org or a foreign one", () => {
    expect(orgMarkerFor(orgs, "all", null)).toBeNull();
    expect(orgMarkerFor(orgs, "all", "z")).toBeNull();
  });
});

describe("actingOrgId — the org Preview Mode and New set act in", () => {
  const adminOf = (id: string) => id === "a" || id === "b";
  it("uses my admin org under All", () => {
    expect(actingOrgId("all", "a", adminOf)).toBe("a");
  });
  it("uses the picked org when I administer it", () => {
    expect(actingOrgId("b", "a", adminOf)).toBe("b");
  });
  it("falls back to my admin org when I only belong to the picked one", () => {
    expect(actingOrgId("c", "a", adminOf)).toBe("a");
  });
});
