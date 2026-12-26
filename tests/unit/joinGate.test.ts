import { describe, expect, it } from "vitest";
import { shouldSendToJoin } from "@/lib/joinGate";

// Regression (Dylan 2026-12-20): saving Org settings → Customize bounced an
// admin to the join-key page, because a failed /api/me read as "no orgs".
describe("shouldSendToJoin", () => {
  it("sends someone /api/me says is in no org", () => {
    expect(shouldSendToJoin(200, { memberships: [] }, "/calendar")).toBe(true);
  });

  it("leaves members alone", () => {
    expect(shouldSendToJoin(200, { memberships: [{ orgId: "o1" }] }, "/orgs")).toBe(false);
  });

  it("never treats a failed /api/me as 'no orgs'", () => {
    expect(shouldSendToJoin(500, null, "/orgs")).toBe(false);
    expect(shouldSendToJoin(502, null, "/calendar")).toBe(false);
    expect(shouldSendToJoin(0, null, "/orgs")).toBe(false);
    expect(shouldSendToJoin(200, null, "/orgs")).toBe(false);
    expect(shouldSendToJoin(200, {}, "/orgs")).toBe(false);
  });

  it("doesn't redirect /join to itself", () => {
    expect(shouldSendToJoin(200, { memberships: [] }, "/join")).toBe(false);
  });
});
