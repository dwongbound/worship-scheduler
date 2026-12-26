// The signed-in checks (lib/auth.ts, lib/org.ts): a token outlives its account,
// so every one of them has to notice the account is gone, including the ones
// that ask that question alongside, or as part of, another read.
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("next-auth", () => ({ default: vi.fn(), getServerSession: vi.fn() }));
vi.mock("next/headers", () => ({
  cookies: vi.fn(),
  headers: vi.fn(async () => new Headers()),
}));
vi.mock("@/lib/slack", () => ({ linkSlackIdForUser: vi.fn() }));
vi.mock("@/lib/prisma", () => ({
  prisma: {
    user: { findUnique: vi.fn() },
    org: { findMany: vi.fn() },
    orgMembership: { findUnique: vi.fn(), findMany: vi.fn() },
  },
}));

import { getServerSession } from "next-auth";
import { getSessionUser, loadForSessionUser } from "@/lib/auth";
import { getScopedUser, requireOrgAdminFor, requireOrgMemberFor } from "@/lib/org";
import { prisma } from "@/lib/prisma";

const m = (f: unknown) => f as ReturnType<typeof vi.fn>;

/** Who the token names, and whether that account still exists. */
function signedIn(email: string, accountExists = true) {
  m(getServerSession).mockResolvedValue({ user: { id: "u1", email } });
  m(prisma.user.findUnique).mockResolvedValue(accountExists ? { id: "u1" } : null);
}

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubEnv("SUPERADMIN_EMAILS", "boss@example.com");
  m(prisma.org.findMany).mockResolvedValue([{ id: "o1" }, { id: "o2" }, { id: "o3" }]);
  m(prisma.orgMembership.findMany).mockResolvedValue([{ orgId: "o1" }, { orgId: "o2" }]);
});

describe("loadForSessionUser", () => {
  it("answers with what was loaded for that person", async () => {
    signedIn("me@example.com");
    const found = await loadForSessionUser(async (user) => `for ${user.id}`);
    expect(found).toMatchObject({ user: { id: "u1" }, data: "for u1" });
  });

  it("is signed out when the account is gone, whatever was loaded", async () => {
    signedIn("me@example.com", false);
    expect(await loadForSessionUser(async () => "secret")).toBeNull();
    expect(await getSessionUser()).toBeNull();
  });

  it("loads nothing for a request with no session", async () => {
    m(getServerSession).mockResolvedValue(null);
    const load = vi.fn();
    expect(await loadForSessionUser(load)).toBeNull();
    expect(load).not.toHaveBeenCalled();
  });
});

describe("getScopedUser", () => {
  it("clamps the asked-for org to mine", async () => {
    signedIn("me@example.com");
    expect((await getScopedUser(null))?.scope).toEqual(["o1", "o2"]);
    expect((await getScopedUser("o2"))?.scope).toEqual(["o2"]);
    expect((await getScopedUser("o3"))?.scope).toEqual([]);
  });

  it("lets a super-admin see any org", async () => {
    signedIn("boss@example.com");
    expect((await getScopedUser(null))?.scope).toEqual(["o1", "o2", "o3"]);
    expect((await getScopedUser("o3"))?.scope).toEqual(["o3"]);
  });
});

describe("requireOrgAdminFor / requireOrgMemberFor", () => {
  it("goes by the membership row in the db", async () => {
    signedIn("me@example.com");
    m(prisma.orgMembership.findUnique).mockResolvedValue({ isAdmin: false, userId: "u1" });
    expect(await requireOrgAdminFor("o1")).toBeNull();
    expect(await requireOrgMemberFor("o1")).toEqual({ user: { id: "u1" } });
    m(prisma.orgMembership.findUnique).mockResolvedValue({ isAdmin: true, userId: "u1" });
    expect(await requireOrgAdminFor("o1")).toEqual({ user: { id: "u1" } });
  });

  it("refuses someone with no membership, which a deleted account never has", async () => {
    signedIn("me@example.com", false);
    m(prisma.orgMembership.findUnique).mockResolvedValue(null);
    expect(await requireOrgAdminFor("o1")).toBeNull();
    expect(await requireOrgMemberFor("o1")).toBeNull();
  });

  it("lets a super-admin in only while their account exists", async () => {
    signedIn("boss@example.com");
    expect(await requireOrgAdminFor("o1")).toEqual({ user: { id: "u1" } });
    signedIn("boss@example.com", false);
    expect(await requireOrgAdminFor("o1")).toBeNull();
    expect(await requireOrgMemberFor("o1")).toBeNull();
  });
});
