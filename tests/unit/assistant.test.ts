// The assistant, minus the AI: what it's told, and what becomes of its answer.
import { describe, expect, it } from "vitest";
import { buildAiAsk, type AiContext, type AiSet } from "@/lib/aiSchedule";
import {
  applyPlanActions,
  buildTeamAsk,
  checkPlanAnswer,
  checkTeamAnswer,
  parseAssistantAnswer,
  parseTurns,
  type PlanAction,
  type TeamFacts,
} from "@/lib/assistant";
import type { TeamRoleDef } from "@/lib/teamRoles";
import type { StagedSet } from "@/lib/types";

const role = (key: string, label: string, order: number, defaultCount = 1): TeamRoleDef => ({
  key,
  label,
  order,
  defaultCount,
  adminOnly: false,
});
const CATALOG = [role("ELECTRIC_GUITAR", "Electric guitar", 0), role("KEYS", "Keys", 1)];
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

const aliasOf = (map: Map<string, string>, id: string) =>
  [...map].find(([, v]) => v === id)?.[0] ?? "?";

/** The model's answer with these changes, checked. Ids are written as real ones. */
function plan(changes: Record<string, string>[], sets = [set()], ctx = context(), reply = "Sure.") {
  const ask = buildAiAsk(sets, ctx, true);
  const raw = changes.map((c) => ({
    ...c,
    set: aliasOf(ask.sets, c.set ?? sets[0].key),
    out: c.out ? aliasOf(ask.people, c.out) : "",
    in: c.in ? aliasOf(ask.people, c.in) : "",
  }));
  const answer = parseAssistantAnswer(JSON.stringify({ reply, changes: raw }))!;
  return checkPlanAnswer(answer, ask, sets, ctx);
}

describe("parseTurns", () => {
  it("needs the last word to be the admin's", () => {
    expect(parseTurns("hi")).toBeNull();
    expect(parseTurns([{ from: "assistant", text: "Hi" }])).toBeNull();
    expect(parseTurns([{ from: "admin", text: "  " }])).toBeNull();
    expect(parseTurns([{ from: "admin", text: " Hi " }])).toEqual([{ from: "admin", text: "Hi" }]);
  });

  it("keeps only the recent turns", () => {
    const many = Array.from({ length: 41 }, (_, i) => ({ from: "admin", text: `m${i}` }));
    const turns = parseTurns(many)!;
    expect(turns).toHaveLength(12);
    expect(turns.at(-1)!.text).toBe("m40");
  });
});

describe("checkPlanAnswer", () => {
  it("describes a change in our own words, and says when the seat was locked", () => {
    const { suggestions } = plan([{ do: "seat", role: "ELECTRIC_GUITAR", out: "amy", in: "bob" }]);
    expect(suggestions).toHaveLength(1);
    expect(suggestions[0].label).toMatch(/Electric guitar: Bob Ray instead of Amy Lee$/);
    expect(suggestions[0].warning).toBe("Amy Lee is locked in");
    expect(suggestions[0].action).toEqual({
      do: "seat",
      key: "s-one",
      role: "ELECTRIC_GUITAR",
      outUserId: "amy",
      inUserId: "bob",
    });
  });

  it("allows someone who isn't free, with a warning", () => {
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
    const ctx = context({ unavailability: [busy] });
    expect(buildAiAsk([set()], ctx, true).prompt).toMatch(/KEYS.*busy: p\d/);
    const { suggestions } = plan([{ do: "seat", role: "KEYS", in: "cat" }], [set()], ctx);
    expect(suggestions[0].warning).toBe("Cat Fox isn't free");
  });

  it("refuses what can't be done, and says why", () => {
    const { suggestions, refused } = plan([
      { do: "seat", role: "ELECTRIC_GUITAR", in: "bob" }, // no open slot
      { do: "seat", role: "KEYS", in: "bob" }, // doesn't play it
      { do: "seat", role: "KEYS", out: "cat" }, // not in that seat
      { do: "lead", in: "cat" }, // not on the set
      { do: "seat", role: "KEYS", set: "nope", in: "cat" }, // no such set
    ]);
    expect(suggestions).toEqual([]);
    expect(refused).toHaveLength(5);
  });

  it("judges each change with the earlier ones already made", () => {
    const { suggestions, refused } = plan([
      { do: "seat", role: "ELECTRIC_GUITAR", out: "amy" },
      { do: "seat", role: "ELECTRIC_GUITAR", in: "bob" },
    ]);
    expect(refused).toEqual([]);
    expect(suggestions).toHaveLength(2);
  });

  it("warns when a required rule would break, without blocking it", () => {
    const together = {
      id: "r",
      tier: "REQUIRED",
      enabled: true,
      params: { kind: "TOGETHER", userIds: ["amy", "cat"], mode: "NEVER" },
    } as unknown as AiContext["rules"][number];
    const ctx = context({ rules: [together] });
    const { suggestions } = plan([{ do: "seat", role: "KEYS", in: "cat" }], [set()], ctx);
    expect(suggestions[0].warning).toBe("breaks a required rule");
  });

  it("puts names back where an id slipped into the reply", () => {
    const ask = buildAiAsk([set()], context(), true);
    const amy = aliasOf(ask.people, "amy");
    expect(plan([], [set()], context(), `${amy} is on it.`).reply).toBe("Amy Lee is on it.");
  });
});

describe("applyPlanActions", () => {
  const staged = {
    key: "k",
    startsAt: SUNDAY,
    durationMinutes: 90,
    teamId: "band",
    assignments: [{ userId: "amy", role: "KEYS", assignmentId: "row1" }],
  } as unknown as StagedSet;
  const run = (actions: PlanAction[]) => applyPlanActions([staged], actions, () => "k");

  it("reassigns the same row, locked", () => {
    const { sets, skipped } = run([
      { do: "seat", key: "k", role: "KEYS", outUserId: "amy", inUserId: "cat" },
    ]);
    expect(skipped).toBe(0);
    expect(sets[0].assignments).toEqual([
      { userId: "cat", role: "KEYS", assignmentId: "row1", locked: true },
    ]);
    expect(staged.assignments[0].userId).toBe("amy");
  });

  it("skips a change whose seat has moved on since", () => {
    const { sets, skipped } = run([
      { do: "seat", key: "k", role: "KEYS", outUserId: "bob", inUserId: "cat" },
      { do: "seat", key: "gone", role: "KEYS", outUserId: null, inUserId: "cat" },
    ]);
    expect(skipped).toBe(2);
    expect(sets[0].assignments).toEqual(staged.assignments);
  });

  it("locks and unlocks", () => {
    const locked = run([{ do: "lock", key: "k", locked: true, role: null, userId: null }]).sets;
    expect(locked[0].assignments[0].locked).toBe(true);
  });
});

describe("checkTeamAnswer", () => {
  const facts: TeamFacts = {
    me: "amy",
    teams: [
      { id: "band", name: "Band", roles: CATALOG },
      { id: "youth", name: "Youth", roles: CATALOG },
    ],
    people: [
      {
        id: "amy",
        name: "Amy Lee",
        isAdmin: true,
        isMD: false,
        upcoming: 0,
        teams: [{ teamId: "band", roles: ["KEYS"], active: true }],
      },
      {
        id: "bob",
        name: "Bob Ray",
        isAdmin: false,
        isMD: false,
        upcoming: 2,
        teams: [{ teamId: "band", roles: ["ELECTRIC_GUITAR"], active: true }],
      },
    ],
  };
  const team = (changes: Record<string, unknown>[]) => {
    const ask = buildTeamAsk(facts, [{ from: "admin", text: "Hi" }]);
    const raw = changes.map((c) => ({
      ...c,
      person: aliasOf(ask.people, c.person as string),
      team: c.team ? aliasOf(ask.teams, c.team as string) : "",
    }));
    return checkTeamAnswer(
      parseAssistantAnswer(JSON.stringify({ reply: "Sure.", changes: raw }))!,
      ask,
      facts
    );
  };

  it("marks a removal as dangerous and says what it opens up", () => {
    const { suggestions } = team([{ do: "remove", person: "bob" }]);
    expect(suggestions[0]).toMatchObject({
      label: "Remove Bob Ray from the organization",
      danger: true,
      action: { do: "remove", userId: "bob" },
    });
    expect(suggestions[0].warning).toContain("2 upcoming sets");
  });

  it("won't remove the admin who asked", () => {
    const { suggestions, refused } = team([{ do: "remove", person: "amy" }]);
    expect(suggestions).toEqual([]);
    expect(refused).toEqual(["You can't remove yourself."]);
  });

  it("changes only the roles named, on a team they're on", () => {
    const { suggestions, refused } = team([
      { do: "add_roles", person: "bob", team: "band", roles: ["KEYS", "ELECTRIC_GUITAR"] },
      { do: "add_roles", person: "bob", team: "youth", roles: ["KEYS"] },
    ]);
    expect(suggestions.map((s) => s.action)).toEqual([
      { do: "roles", userId: "bob", teamId: "band", add: ["KEYS"], remove: [] },
    ]);
    expect(refused).toEqual(["Bob Ray isn't on Youth."]);
  });

  it("lets a later change build on joining", () => {
    const { suggestions, refused } = team([
      { do: "join", person: "bob", team: "youth", roles: [] },
      { do: "add_roles", person: "bob", team: "youth", roles: ["KEYS"] },
    ]);
    expect(refused).toEqual([]);
    expect(suggestions).toHaveLength(2);
  });

  it("ignores a change it has no name for, such as granting admin", () => {
    expect(team([{ do: "make_admin", person: "bob", team: "band" }]).suggestions).toEqual([]);
  });
});
