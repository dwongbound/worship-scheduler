import { describe, expect, it } from "vitest";
import { dayRuns, undoBlocks, undoSeat, undoTeam } from "@/lib/assistant/undo";
import { applyPlanChanges } from "@/lib/assistant/plan";
import type { ApiAdminUser, ApiSet, ApiUnavailability, StagedSet } from "@/lib/types";

const ada = {
  id: "ada",
  name: "Ada",
  isMD: false,
  teams: [{ id: "t1", name: "Sunday", roles: ["KEYS"], active: false }],
} as unknown as ApiAdminUser;
const teamUndo = (change: Parameters<typeof undoTeam>[0]) =>
  undoTeam(change, ada, "org").map((c) => c.body);

describe("undoTeam", () => {
  it("restores what each edit overwrote", () => {
    expect(teamUndo({ do: "team.rename", userId: "ada", name: "A" })).toEqual([{ name: "Ada" }]);
    expect(teamUndo({ do: "team.director", userId: "ada", on: true })).toEqual([{ isMD: false }]);
    expect(teamUndo({ do: "team.join", userId: "ada", teamId: "t2", roles: ["BASS"] })).toEqual([
      { teamIds: ["t1"] },
    ]);
    expect(teamUndo({ do: "team.leave", userId: "ada", teamId: "t1" })).toEqual([
      { teamRoles: [{ teamId: "t1", roles: ["KEYS"] }], teamActive: [{ teamId: "t1", active: false }] },
    ]);
  });

  it("can't bring back someone removed from the org", () => {
    expect(teamUndo({ do: "team.remove", userId: "ada" })).toEqual([]);
  });
});

describe("undoSeat", () => {
  const seat = (id: string, userId: string, status = "PENDING") => ({
    id,
    role: "KEYS",
    status,
    user: { id: userId, name: userId },
  });
  const set = (seats: unknown[], mdUserId: string | null = null) =>
    ({ id: "s", mdUserId, assignments: seats }) as unknown as ApiSet;
  const swap = { do: "set.seat", setId: "s", role: "KEYS", outUserId: "ada", inUserId: "bo" } as const;

  it("puts the same person back in the same seat", () => {
    const [call] = undoSeat(swap, set([seat("1", "ada")]), set([seat("1", "bo")]));
    expect(call.body).toEqual({ reassigned: [{ id: "1", userId: "ada" }] });
  });

  it("takes an added person off again, and returns a removed one", () => {
    const add = undoSeat({ ...swap, outUserId: null }, set([]), set([seat("2", "bo")]));
    expect(add[0].body).toEqual({ removed: ["2"] });
    const back = undoSeat({ ...swap, inUserId: null }, set([seat("1", "ada")]), set([]));
    expect(back[0].body).toEqual({ added: [{ role: "KEYS", userId: "ada", guestTeamId: null }] });
  });

  it("offers nothing when a yes or the director would be lost", () => {
    const after = set([seat("1", "bo")]);
    expect(undoSeat(swap, set([seat("1", "ada", "CONFIRMED")]), after)).toEqual([]);
    expect(undoSeat(swap, set([seat("1", "ada")], "ada"), after)).toEqual([]);
  });
});

describe("availability", () => {
  const block = (id: string, more = {}) => ({ id, ...more }) as unknown as ApiUnavailability;

  it("deletes exactly the new blocks", () => {
    expect(undoBlocks([block("a")], [block("a"), block("b")])).toEqual([
      { method: "DELETE", url: "/api/availability/b" },
    ]);
  });

  it("offers nothing once an older block was folded in or changed", () => {
    expect(undoBlocks([block("a")], [block("b")])).toEqual([]);
    expect(undoBlocks([block("a")], [block("a", { exceptDates: [] }), block("b")])).toEqual([]);
  });

  it("groups days in a row, over a month's end and a clock change", () => {
    expect(dayRuns(["2027-02-01", "2027-01-31", "2027-01-31", "2027-03-13", "2027-03-15", "2027-03-14"])).toEqual([
      { start: "2027-01-31", end: "2027-02-01" },
      { start: "2027-03-13", end: "2027-03-15" },
    ]);
  });
});

describe("applyPlanChanges", () => {
  const plan = [{ startsAt: "k", assignments: [{ userId: "ada", role: "KEYS" }] }] as unknown as StagedSet[];
  const seat = (outUserId: string, inUserId: string) =>
    ({ do: "plan.seat", key: "k", role: "KEYS", outUserId, inUserId }) as const;

  it("builds each change on the last and says which took", () => {
    const { sets, applied } = applyPlanChanges(plan, [seat("ada", "bo"), seat("ada", "cy"), seat("bo", "cy")], (s) => s.startsAt);
    expect(applied).toEqual([true, false, true]);
    expect(sets[0].assignments[0]).toMatchObject({ userId: "cy", locked: true });
    expect(plan[0].assignments[0].userId).toBe("ada");
  });
});
