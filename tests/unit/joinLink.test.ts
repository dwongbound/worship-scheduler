import { describe, expect, it } from "vitest";
import { afterJoinDestination, joinLink, prefillJoinKey } from "@/lib/joinLink";

describe("joinLink", () => {
  it("builds the link a QR code carries", () => {
    expect(joinLink("https://tapworship.com/", "abc 12")).toBe("https://tapworship.com/join?key=abc%2012");
  });
});

describe("prefillJoinKey", () => {
  it("reads the page's own ?key=", () => {
    expect(prefillJoinKey("?key=tap-college", null)).toBe("tap-college");
  });
  it("falls back to a key in the stashed post-login trip to /join", () => {
    expect(prefillJoinKey("", "/join?key=k1")).toBe("k1");
  });
  it("ignores a stash that wasn't headed to /join", () => {
    expect(prefillJoinKey("", "/calendar?key=k1")).toBe("");
  });
  it("is empty with nothing to go on", () => {
    expect(prefillJoinKey(null, null)).toBe("");
    expect(prefillJoinKey("?key=%20", "/join")).toBe("");
  });
});

describe("afterJoinDestination", () => {
  it("drops a stashed trip to /join, keeps anything else", () => {
    expect(afterJoinDestination("/join?key=x")).toBeNull();
    expect(afterJoinDestination("/calendar?set=1")).toBe("/calendar?set=1");
    expect(afterJoinDestination(null)).toBeNull();
  });
});
