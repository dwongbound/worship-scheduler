// iPhone push notifications: the DM → push shaping, the register body, the
// APNs request and its verdicts, and the sender that fans one DM out to the
// chat AND the phone. prisma is mocked; nothing reaches Apple.
import { generateKeyPairSync, verify } from "node:crypto";
import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/prisma", () => ({
  prisma: {
    user: { findUnique: vi.fn() },
    pushDevice: { delete: vi.fn() },
    org: { findUnique: vi.fn() },
  },
}));

import { parseDeviceRegistration, plainText, pushFromChatText } from "@/lib/push/message";
import {
  apnsBody,
  apnsConfig,
  isGone,
  providerToken,
  sendApns,
  type ApnsConfig,
} from "@/lib/push/apns";
import { dmSender } from "@/lib/orgIntegration";
import { SLACK_FORMAT } from "@/lib/integrations/slack";

describe("pushFromChatText", () => {
  it("makes the bold lead the title and the rest a plain body", () => {
    const m = pushFromChatText(
      "\u{1F648} *Cover Requested:* Sam requesting <https://tapworship.com/set-manager?set=s1|cover> for `Sunday` at 8/20/26 10AM."
    );
    expect(m.title).toBe("\u{1F648} Cover Requested");
    expect(m.body).toBe("Sam requesting cover for Sunday at 8/20/26 10AM.");
    expect(m.path).toBe("/set-manager?set=s1");
  });

  it("takes a bare link as the destination and leaves it off the body", () => {
    const m = pushFromChatText(
      "\u{1F4C5} *Availability request:* Enter your availability for *Fall* for *Sunday Church*. https://tapworship.com/schedule"
    );
    expect(m.body).toBe("Enter your availability for Fall for Sunday Church.");
    expect(m.path).toBe("/schedule");
  });

  it("keeps the lines of a multi-set message", () => {
    const m = pushFromChatText(
      "\u{1F44D} *New Sets 2:*\n\u2022 Keys for `A` on 1/1/27 10AM.\n\u2022 Keys for `B` on 1/8/27 10AM.\nConfirm in <https://x.com/set-manager|My Schedule>."
    );
    expect(m.title).toBe("\u{1F44D} New Sets 2");
    expect(m.body.split("\n")).toHaveLength(3);
    expect(m.path).toBe("/set-manager");
  });

  it("falls back to the app's name and no link", () => {
    expect(pushFromChatText("hello")).toEqual({ title: "TapWorship", body: "hello", path: null });
  });

  it("strips markup without eating snake_case words", () => {
    expect(plainText("*a* `b` _c_ my_var")).toBe("a b c my_var");
  });
});

describe("parseDeviceRegistration", () => {
  const token = "ab".repeat(32);
  it("accepts a hex token and normalises it", () => {
    expect(
      parseDeviceRegistration({ token: token.toUpperCase(), environment: "sandbox", bundleId: "com.tapworship.app" })
    ).toEqual({ token, environment: "sandbox", bundleId: "com.tapworship.app" });
  });
  it("refuses junk", () => {
    expect(parseDeviceRegistration({ token: "nothex", environment: "production" })).toBeNull();
    expect(parseDeviceRegistration({ token, environment: "staging" })).toBeNull();
    expect(parseDeviceRegistration(null)).toBeNull();
  });
});

describe("APNs", () => {
  const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
  const config: ApnsConfig = {
    keyId: "KEY123",
    teamId: "TEAM123",
    privateKey: privateKey.export({ type: "pkcs8", format: "pem" }).toString(),
    bundleId: "com.tapworship.app",
  };

  it("is a dry run until all three secrets are set", () => {
    expect(apnsConfig({})).toBeNull();
    expect(apnsConfig({ APNS_KEY_ID: "k", APNS_TEAM_ID: "t" })).toBeNull();
    expect(
      apnsConfig({ APNS_KEY_ID: "k", APNS_TEAM_ID: "t", APNS_PRIVATE_KEY: "a\\nb" })
    ).toEqual({ keyId: "k", teamId: "t", privateKey: "a\nb", bundleId: "com.tapworship.app" });
  });

  it("signs an ES256 provider token Apple can verify", () => {
    const jwt = providerToken(config, 1_700_000_000_000);
    const [h, c, s] = jwt.split(".");
    expect(JSON.parse(Buffer.from(h, "base64url").toString())).toEqual({ alg: "ES256", kid: "KEY123" });
    expect(JSON.parse(Buffer.from(c, "base64url").toString())).toEqual({ iss: "TEAM123", iat: 1_700_000_000 });
    const ok = verify("sha256", Buffer.from(`${h}.${c}`), { key: publicKey, dsaEncoding: "ieee-p1363" }, Buffer.from(s, "base64url"));
    expect(ok).toBe(true);
  });

  it("carries the tap's destination beside the banner", () => {
    expect(JSON.parse(apnsBody({ title: "T", body: "B", path: "/schedule" }))).toEqual({
      aps: { alert: { title: "T", body: "B" }, sound: "default" },
      path: "/schedule",
    });
  });

  it("knows a dead token", () => {
    expect(isGone(410, "Unregistered")).toBe(true);
    expect(isGone(400, "BadDeviceToken")).toBe(true);
    expect(isGone(400, "PayloadTooLarge")).toBe(false);
    expect(isGone(429, undefined)).toBe(false);
  });

  it("sends to the host the token belongs to, and reports Apple's verdict", async () => {
    const transport = vi.fn().mockResolvedValue({ status: 200 });
    const device = { token: "abc", environment: "sandbox" };
    expect(await sendApns(device, { title: "T", body: "B" }, { config, transport })).toBe("sent");
    const [host, path, headers] = transport.mock.calls[0];
    expect(host).toBe("https://api.sandbox.push.apple.com");
    expect(path).toBe("/3/device/abc");
    expect(headers["apns-topic"]).toBe("com.tapworship.app");
    expect(headers.authorization).toMatch(/^bearer /);

    transport.mockResolvedValueOnce({ status: 410, reason: "Unregistered" });
    expect(await sendApns({ ...device, environment: "production" }, { title: "T", body: "B" }, { config, transport })).toBe("gone");
    expect(transport.mock.calls[1][0]).toBe("https://api.push.apple.com");

    transport.mockRejectedValueOnce(new Error("socket"));
    expect(await sendApns(device, { title: "T", body: "B" }, { config, transport })).toBe("failed");
    expect(await sendApns(device, { title: "T", body: "B" }, { config: null, transport })).toBe("skipped");
  });
});

describe("dmSender", () => {
  const member = { id: "m1", slackUserId: null, slackDmChannelId: null, userId: "u1" };

  it("pushes to someone with no Slack", async () => {
    const push = vi.fn().mockResolvedValue(1);
    const sender = dmSender(null, "COVER_TAKEN", push);
    expect(sender.fmt).toBe(SLACK_FORMAT);
    expect(await sender.postDm(member, "hi")).toBe(true);
    expect(push).toHaveBeenCalledWith("u1", "COVER_TAKEN", "hi");
  });

  it("sends both when they have Slack too", async () => {
    const slack = { fmt: SLACK_FORMAT, postDm: vi.fn().mockResolvedValue(true) };
    const push = vi.fn().mockResolvedValue(0);
    const sender = dmSender(slack as never, "ROSTER_CHANGE", push);
    expect(await sender.postDm({ ...member, slackUserId: "U1" }, "hi")).toBe(true);
    expect(slack.postDm).toHaveBeenCalled();
    expect(push).toHaveBeenCalled();
  });

  it("skips the chat for someone unlinked, and push when it's off", async () => {
    const slack = { fmt: SLACK_FORMAT, postDm: vi.fn() };
    const push = vi.fn();
    expect(await dmSender(slack as never, null, push).postDm(member, "hi")).toBe(false);
    expect(slack.postDm).not.toHaveBeenCalled();
    expect(push).not.toHaveBeenCalled();
  });
});

describe("home-screen badge", () => {
  it("adds the three tab badges, ignoring junk", async () => {
    const { appBadgeCount } = await import("@/lib/appBadge");
    expect(appBadgeCount({ swapCount: 2, availabilityOwed: 1, approvalCount: 3 })).toBe(6);
    expect(appBadgeCount({ swapCount: 0, availabilityOwed: 0, approvalCount: 0 })).toBe(0);
    expect(appBadgeCount({ swapCount: -1, availabilityOwed: NaN, approvalCount: 1.7 })).toBe(1);
  });

  it("rides on the push as aps.badge, and only when given", async () => {
    const { apnsBody } = await import("@/lib/push/apns");
    expect(JSON.parse(apnsBody({ title: "t", body: "b", badge: 4 })).aps.badge).toBe(4);
    expect(JSON.parse(apnsBody({ title: "t", body: "b", badge: 0 })).aps.badge).toBe(0);
    expect("badge" in JSON.parse(apnsBody({ title: "t", body: "b" })).aps).toBe(false);
    expect("badge" in JSON.parse(apnsBody({ title: "t", body: "b", badge: null })).aps).toBe(false);
  });
});
