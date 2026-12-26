// What becomes of the changes the assistant suggests to a schedule under
// review and to a team: our words, our warnings, and what can't be done.
import { describe, expect, it } from "vitest";
import type { AiContext, AiSet } from "@/lib/aiSchedule";
import { applyPlanChanges, checkPlanChanges } from "@/lib/assistant/plan";
import type { PlanChange } from "@/lib/assistant/protocol";
import { checkTeamChanges, type TeamAsk, type TeamPerson } from "@/lib/assistant/team";
import type { TeamRoleDef } from "@/lib/teamRoles";
import type { StagedSet } from "@/lib/types";

const role = (key: string, label: string, order: number): TeamRoleDef => ({
  key,
  label,
  order,
  defaultCount: 1,
  adminOnly: false,
});
const CATALOG = [
  role("ELECTRIC_GUITAR", "Electric guitar", 0),
  role("KEYS", "Keys", 1),
  role("MD", "MD", 2),
];
const SUNDAY = "2027-01-03T18:00:00.000Z"; // 10 AM Pacific

const set = (over: Partial<AiSet> = {}): AiSet => ({
  key: "s-one",
  startsAt: SUNDAY,
  durationMinutes: 90,
  label: "Sunday",
  teamId: "band",
  requiresMD: false,
  seats: [{ userId: "amy", role: "ELECTRIC_GUITAR", locked: true }],
  editable: true,
  ...over,
});

const context = (over: Partial<AiContext> = {}): AiContext => ({
  people: [
    { id: "amy", name: "Amy Lee", isMD: true, rolesByTeam: { band: ["ELECTRIC_GUITAR", "KEYS"] } },
    { id: "bob", name: "Bob Ray", isMD: false, rolesByTeam: { band: ["ELECTRIC_GUITAR"] } },
    { id: "cat", name: "Cat Fox", isMD: false, rolesByTeam: { band: ["KEYS"] } },
  ],
  unavailability: [],
  rules: [],
  catalogs: new Map([["band", CATALOG]]),
  names: { team: () => "Band", user: (i) => i, role: (k) => k, template: (i) => i, set: (i) => i },
  bookings: [],
  fixedSets: [],
  timeZone: "America/Los_Angeles",
  ...over,
});

const seat = (
  roleKey: string,
  outUserId: string | null,
  inUserId: string | null,
  key = "s-one"
): PlanChange => ({ do: "plan.seat", key, role: roleKey, outUserId, inUserId });
const check = (changes: PlanChange[], ctx = context()) => checkPlanChanges(changes, [set()], ctx);

describe("checkPlanChanges", () => {
  it("describes a change in our own words, and says when the seat was locked", () => {
    const change = seat("ELECTRIC_GUITAR", "amy", "bob");
    const { accepted, sets } = check([change]);
    expect(accepted).toEqual([
      {
        label: "Sun, Jan 3 · Electric guitar: Bob Ray instead of Amy Lee",
        warning: "Amy Lee is locked in",
        change,
      },
    ]);
    expect(sets[0].seats.map((s) => s.userId)).toEqual(["bob"]);
  });

  it("allows someone who isn't free, or already on the set, with a warning", () => {
    const busy = {
      userId: "cat",
      type: "SPECIFIC",
      startDate: new Date("2027-01-03T08:00:00.000Z"),
      endDate: null,
      dayOfWeek: null,
      startMinute: 0,
      endMinute: 1440,
      exceptDates: [],
    } as unknown as AiContext["unavailability"][number];
    const [cat] = check([seat("KEYS", null, "cat")], context({ unavailability: [busy] })).accepted;
    expect(cat.warning).toBe("Cat Fox isn't free");
    const [amy] = check([seat("KEYS", null, "amy")]).accepted;
    // Two roles at once is a rule of its own (MAY_DOUBLE).
    expect(amy.warning).toBe("Amy Lee is also on Electric guitar, breaks a required rule");
  });

  it("refuses what can't be done, and says why", () => {
    const { accepted, refused } = check([
      seat("ELECTRIC_GUITAR", null, "bob"), // no open slot
      seat("KEYS", null, "bob"), // doesn't play it
      seat("KEYS", "cat", null), // not in that seat
      { do: "plan.lead", key: "s-one", userId: "cat" }, // not on the set
      seat("KEYS", null, "cat", "nope"), // no such set
    ]);
    expect(accepted).toEqual([]);
    expect(refused).toHaveLength(5);
  });

  it("judges each change with the earlier ones already made", () => {
    const { accepted, refused } = check([
      seat("ELECTRIC_GUITAR", "amy", null),
      seat("ELECTRIC_GUITAR", null, "bob"),
    ]);
    expect(refused).toEqual([]);
    expect(accepted).toHaveLength(2);
  });

  it("warns when a required rule would break, without blocking it", () => {
    const apart = {
      id: "r",
      tier: "REQUIRED",
      enabled: true,
      params: { kind: "TOGETHER", userIds: ["amy", "cat"], mode: "NEVER" },
    } as unknown as AiContext["rules"][number];
    const { accepted } = check([seat("KEYS", null, "cat")], context({ rules: [apart] }));
    expect(accepted[0].warning).toBe("breaks a required rule");
  });
});

describe("applyPlanChanges", () => {
  const staged = {
    key: "k",
    startsAt: SUNDAY,
    durationMinutes: 90,
    teamId: "band",
    assignments: [{ userId: "amy", role: "KEYS", assignmentId: "row1" }],
  } as unknown as StagedSet;
  const run = (changes: PlanChange[]) => applyPlanChanges([staged], changes, () => "k");

  it("reassigns the same row, locked", () => {
    const { sets, applied } = run([seat("KEYS", "amy", "cat", "k")]);
    expect(applied).toEqual([true]);
    expect(sets[0].assignments).toEqual([
      { userId: "cat", role: "KEYS", assignmentId: "row1", locked: true },
    ]);
    expect(staged.assignments[0].userId).toBe("amy");
  });

  it("skips a change whose seat has moved on since, and says which", () => {
    const { sets, applied } = run([
      seat("KEYS", "bob", "cat", "k"),
      seat("KEYS", null, "cat", "gone"),
      seat("KEYS", "amy", null, "k"),
    ]);
    expect(applied).toEqual([false, false, true]);
    expect(sets[0].assignments).toEqual([]);
  });

  it("locks and unlocks", () => {
    const lock: PlanChange = { do: "plan.lock", key: "k", locked: true, role: null, userId: null };
    expect(run([lock]).sets[0].assignments[0].locked).toBe(true);
    const { sets } = run([lock, { ...lock, locked: false }]);
    expect(sets[0].assignments[0]).not.toHaveProperty("locked");
  });
});

describe("checkTeamChanges", () => {
  const person = (over: Partial<TeamPerson>): TeamPerson => ({
    id: "bob",
    name: "Bob Ray",
    isAdmin: false,
    isMD: false,
    upcoming: 2,
    teams: [{ teamId: "band", roles: ["ELECTRIC_GUITAR"], active: true }],
    ...over,
  });
  const band = { id: "band", name: "Band", roles: CATALOG };
  const youth = { id: "youth", name: "Youth", roles: CATALOG };
  const run = (...asks: Partial<TeamAsk>[]) =>
    checkTeamChanges(
      asks.map((a) => ({ do: "", person: person({}), team: undefined, roles: [], name: "", ...a })),
      "amy"
    );

  it("marks a removal as dangerous and says what it opens up", () => {
    expect(run({ do: "remove" }).accepted).toEqual([
      {
        label: "Remove Bob Ray from the organization",
        warning: "on 2 upcoming sets, which will open up",
        danger: true,
        change: { do: "team.remove", userId: "bob" },
      },
    ]);
  });

  it("won't remove the admin who asked", () => {
    const { accepted, refused } = run({ do: "remove", person: person({ id: "amy" }) });
    expect(accepted).toEqual([]);
    expect(refused).toEqual(["You can't remove yourself."]);
  });

  it("changes only the roles named, on a team they're on", () => {
    const { accepted, refused } = run(
      { do: "add_roles", team: band, roles: ["Keys", "ELECTRIC_GUITAR"] },
      { do: "add_roles", team: youth, roles: ["KEYS"] }
    );
    expect(accepted.map((s) => s.change)).toEqual([
      { do: "team.roles", userId: "bob", teamId: "band", add: ["KEYS"], remove: [] },
    ]);
    expect(refused).toEqual(["Bob Ray isn't on Youth."]);
  });

  it("lets a later change build on joining", () => {
    const { accepted, refused } = run(
      { do: "join", team: youth },
      { do: "add_roles", team: youth, roles: ["KEYS"] }
    );
    expect(refused).toEqual([]);
    expect(accepted).toHaveLength(2);
  });

  it("reads the MD role as being able to lead", () => {
    expect(run({ do: "add_roles", team: band, roles: ["MD"] }).accepted).toEqual([
      {
        label: "Bob Ray can be musical director",
        change: { do: "team.director", userId: "bob", on: true },
      },
    ]);
  });

  it("ignores a change it has no name for, such as granting admin", () => {
    expect(run({ do: "make_admin", team: band }).accepted).toEqual([]);
  });
});
