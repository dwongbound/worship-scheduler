// loadSets (lib/setPayload.ts): the sets, their teams and their people are three
// reads side by side, so what's covered here is putting them back together. And
// playableBy (lib/openCovers.ts), the filter for covers I could take.
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/prisma", () => ({
  prisma: {
    set: { findMany: vi.fn() },
    team: { findMany: vi.fn() },
    user: { findMany: vi.fn() },
    swapProposal: { findMany: vi.fn(async () => []) },
  },
}));

import { playableBy } from "@/lib/openCovers";
import { prisma } from "@/lib/prisma";
import { loadSets } from "@/lib/setPayload";

const m = (f: unknown) => f as ReturnType<typeof vi.fn>;
const seat = (id: string, userId: string) => ({
  id,
  userId,
  role: "KEYS",
  status: "PENDING",
  pendingCoverFromUserId: null,
});
const band = { id: "t1", name: "Band", roles: [{ key: "KEYS" }] };
const choir = { id: "t2", name: "Choir", roles: [{ key: "CHOIR" }] };
const ann = { id: "u1", name: "Ann", isMD: true };

describe("loadSets", () => {
  beforeEach(() => {
    m(prisma.team.findMany).mockResolvedValue([choir, band]);
    m(prisma.user.findMany).mockResolvedValue([ann]);
  });

  it("gives every set its team, people and guest teams", async () => {
    m(prisma.set.findMany).mockResolvedValue([
      {
        id: "s1",
        teamId: "t1",
        assignments: [seat("a1", "u1")],
        guestTeams: [{ id: "g1", teamId: "t2", roles: [] }],
      },
      { id: "s2", teamId: null, assignments: [], guestTeams: [] },
    ]);
    const [first, second] = await loadSets({ orgId: "o1" });
    expect(first.team).toEqual(band);
    expect(first.assignments[0]).toMatchObject({ id: "a1", user: ann, pendingFromUser: null });
    expect(first.guestTeams).toEqual([{ id: "g1", teamId: "t2", roles: [], team: choir }]);
    // A set open to the whole org has no team.
    expect(second.team).toBeNull();
  });

  it("leaves out a seat added while the people were being read", async () => {
    m(prisma.set.findMany).mockResolvedValue([
      {
        id: "s1",
        teamId: "t1",
        assignments: [seat("a1", "u1"), seat("a2", "just-added")],
        guestTeams: [],
      },
    ]);
    const [set] = await loadSets({ orgId: "o1" });
    expect(set.assignments.map((a) => a.id)).toEqual(["a1"]);
  });
});

describe("playableBy", () => {
  it("needs the role on the set's own team, or any team for a team-less set", () => {
    expect(
      playableBy([
        { teamId: "t1", roles: ["KEYS"] },
        { teamId: "t2", roles: ["VOCALS"] },
      ])
    ).toEqual({
      OR: [
        { role: { in: ["KEYS"] }, set: { teamId: "t1" } },
        { role: { in: ["VOCALS"] }, set: { teamId: "t2" } },
        { role: { in: ["KEYS", "VOCALS"] }, set: { teamId: null } },
      ],
    });
  });

  it("matches nothing for someone on no team", () => {
    expect(playableBy([])).toEqual({ OR: [{ role: { in: [] }, set: { teamId: null } }] });
  });
});
