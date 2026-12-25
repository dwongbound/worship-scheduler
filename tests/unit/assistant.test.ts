// The chat assistant's pure pieces: the answer schema built from a screen's
// actions, the sanitizer that keeps the AI to those actions, the body checks,
// and the two screens' adapters (schedule preview, Team page).
import { describe, expect, it } from "vitest";
import {
  assistantBodyError,
  assistantOutputSchema,
  assistantTurn,
  sanitizeAssistantOutput,
  type AssistantActionDef,
} from "@/lib/assistant";
import { applyPreviewActions, previewSnapshot, type PreviewContext } from "@/lib/assistantPreview";
import { afterTeamRequest, teamRequest, teamSnapshot } from "@/lib/assistantTeam";
import type { TeamRoleDef } from "@/lib/teamRoles";
import type { StagedSet } from "@/lib/types";

const defs: AssistantActionDef[] = [
  {
    name: "seat",
    description: "d",
    params: {
      set: { type: "string", description: "" },
      locked: { type: "boolean", description: "" },
      roles: { type: "string[]", description: "", enum: ["A", "B"] },
    },
  },
  { name: "wipe", description: "d", destructive: true, params: { who: { type: "string", description: "" } } },
];

describe("assistantOutputSchema", () => {
  it("is closed, and offers exactly the screen's actions", () => {
    const s = assistantOutputSchema(defs) as any;
    expect(s.additionalProperties).toBe(false);
    const variants = s.properties.actions.items.anyOf;
    expect(variants.map((v: any) => v.properties.name.enum[0])).toEqual(["seat", "wipe"]);
    expect(variants[0].properties.params.required).toEqual(["set", "locked", "roles"]);
    expect(variants[0].properties.params.additionalProperties).toBe(false);
  });

  it("has no actions at all on a read-only screen", () => {
    expect((assistantOutputSchema([]) as any).properties.actions).toBeUndefined();
  });
});

describe("sanitizeAssistantOutput", () => {
  it("drops unknown actions and ones with missing or mistyped params", () => {
    const out = sanitizeAssistantOutput(
      {
        reply: "  ok  ",
        actions: [
          { name: "seat", params: { set: "s1", locked: true, roles: ["A"] } },
          { name: "seat", params: { set: "s1", locked: "yes", roles: [] } },
          { name: "seat", params: { set: "s1", locked: true, roles: ["Z"] } },
          { name: "drop_tables", params: {} },
          { name: "wipe", params: { who: "" } },
          { name: "wipe", params: { who: "p1", extra: 1 } },
        ],
      },
      defs
    );
    expect(out.reply).toBe("ok");
    expect(out.actions).toEqual([
      { name: "seat", params: { set: "s1", locked: true, roles: ["A"] } },
      { name: "wipe", params: { who: "p1" } },
    ]);
  });

  it("survives garbage", () => {
    expect(sanitizeAssistantOutput("nope", defs)).toEqual({ reply: "", actions: [] });
  });
});

describe("assistantBodyError / assistantTurn", () => {
  const body = {
    view: { name: "Team", about: "about" },
    state: { a: 1 },
    actions: defs,
    messages: [{ role: "user" as const, content: "hi" }],
  };
  it("accepts a good body and refuses bad ones", () => {
    expect(assistantBodyError(body)).toBeNull();
    expect(assistantBodyError({ ...body, messages: [] })).toMatch(/too long/);
    expect(assistantBodyError({ ...body, messages: [{ role: "assistant", content: "x" }] })).toBe("Bad request.");
    expect(assistantBodyError({ ...body, state: "x".repeat(200_000) })).toMatch(/too much/);
  });
  it("puts the screen, its data and its actions ahead of the question", () => {
    const turn = assistantTurn(body, "Who plays keys?");
    expect(turn).toContain('<screen name="Team">about</screen>');
    expect(turn).toContain('<data>{"a":1}</data>');
    expect(turn).toContain("- wipe: d [hard to undo]");
    expect(turn.endsWith("Who plays keys?")).toBe(true);
  });
});

// ── Schedule preview ───────────────────────────────────────────────────────
const catalog: TeamRoleDef[] = [
  { key: "KEYS", label: "Keys", defaultCount: 1, adminOnly: false, order: 0 },
  { key: "BASS", label: "Bass", defaultCount: 1, adminOnly: false, order: 1 },
];
const people = [
  { id: "ann", name: "Ann", isMD: true, teams: [{ id: "t", roles: ["KEYS"] }] },
  { id: "bob", name: "Bob", isMD: false, teams: [{ id: "t", roles: ["KEYS", "BASS"] }] },
  { id: "cat", name: "Cat", isMD: false, teams: [{ id: "t", roles: ["BASS"], active: false }] },
  { id: "out", name: "Outsider", isMD: false, teams: [{ id: "other", roles: ["KEYS"] }] },
];
const set = (over: Partial<StagedSet> = {}): StagedSet => ({
  startsAt: "2027-01-03T18:00:00.000Z",
  label: null,
  durationMinutes: 90,
  requiresMD: true,
  mdUserId: null,
  slotCapacities: null,
  teamId: "t",
  existing: false,
  assignments: [],
  ...over,
});
const ctx: PreviewContext = {
  people,
  teamName: () => "Sunday",
  catalogFor: () => catalog,
  isAvailable: (id) => id !== "cat",
  canLead: (s, id) => id === "ann" && s.assignments.some((a) => a.userId === "ann"),
};

describe("previewSnapshot", () => {
  it("shows the plan by refs, only with people who could sit on it", () => {
    const { state, refs } = previewSnapshot([set({ assignments: [{ userId: "ann", role: "KEYS" }] })], ctx);
    expect(state.people.map((p) => p.name)).toEqual(["Ann", "Bob", "Cat"]);
    expect(state.sets[0].roles[0]).toMatchObject({ role: "KEYS", slots: 1, seated: [{ person: "p1", name: "Ann" }] });
    expect(state.sets[0].unavailable).toEqual(["p3"]);
    expect(JSON.stringify(state)).not.toContain('"ann"');
    expect(refs.personId.get("p2")).toBe("bob");
  });
});

describe("applyPreviewActions", () => {
  const run = (sets: StagedSet[], actions: { name: string; params: Record<string, string | boolean> }[]) => {
    const { refs } = previewSnapshot(sets, ctx);
    return applyPreviewActions(sets, actions, refs, ctx);
  };

  it("seats someone, locked, and re-checks each action against the last", () => {
    const out = run([set()], [
      { name: "seat_person", params: { set: "s1", role: "KEYS", person: "p1" } },
      { name: "seat_person", params: { set: "s1", role: "KEYS", person: "p2" } },
    ]);
    expect(out.sets[0].assignments).toEqual([{ userId: "ann", role: "KEYS", locked: true }]);
    expect(out.results[1]).toMatch(/already full/);
  });

  it("refuses a role they don't play and someone already on the set", () => {
    const sets = [set({ slotCapacities: { KEYS: 1, BASS: 2 }, assignments: [{ userId: "bob", role: "BASS" }] })];
    const out = run(sets, [
      { name: "seat_person", params: { set: "s1", role: "BASS", person: "p1" } },
      { name: "seat_person", params: { set: "s1", role: "KEYS", person: "p2" } },
    ]);
    expect(out.sets).toBe(sets);
    expect(out.results[0]).toMatch(/don't play/);
    expect(out.results[1]).toMatch(/already on that set/);
  });

  it("replaces in the same seat and flags an unavailable, inactive pick", () => {
    const sets = [set({ assignments: [{ assignmentId: "row1", userId: "bob", role: "BASS" }], mdUserId: "bob" })];
    const out = run(sets, [{ name: "replace_person", params: { set: "s1", role: "BASS", person: "p2", with: "p3" } }]);
    expect(out.sets[0].assignments).toEqual([{ assignmentId: "row1", userId: "cat", role: "BASS", locked: true }]);
    expect(out.sets[0].mdUserId).toBeNull();
    expect(out.results[0]).toMatch(/unavailable.*inactive/);
  });

  it("removes, locks, and sets an MD only when they can lead", () => {
    const sets = [set({ assignments: [{ userId: "ann", role: "KEYS" }, { userId: "bob", role: "BASS" }] })];
    const out = run(sets, [
      { name: "set_md", params: { set: "s1", person: "p2" } },
      { name: "set_md", params: { set: "s1", person: "p1" } },
      { name: "set_locked", params: { set: "s1", locked: true } },
      { name: "remove_person", params: { set: "s1", role: "BASS", person: "p2" } },
      { name: "remove_person", params: { set: "s9", role: "BASS", person: "p2" } },
    ]);
    expect(out.results[0]).toMatch(/aren't an MD/);
    expect(out.sets[0].mdUserId).toBe("ann");
    expect(out.sets[0].assignments).toEqual([{ userId: "ann", role: "KEYS", locked: true }]);
    expect(out.results[4]).toMatch(/isn't in this plan/);
  });
});

// ── Team page ──────────────────────────────────────────────────────────────
describe("teamRequest", () => {
  const members = [
    { id: "me", name: "Me", isAdmin: true, isMD: false, teams: [] },
    { id: "bob", name: "Bob", isAdmin: false, isMD: false, teams: [{ id: "t", roles: ["KEYS"] }] },
  ];
  const teams = [{ id: "t", name: "Sunday", roles: catalog }, { id: "u", name: "Youth", roles: catalog }];
  const { state, refs } = teamSnapshot(members, teams, "me");

  it("snapshots by refs and marks who you are", () => {
    expect(state.people[0]).toMatchObject({ ref: "p1", isYou: true, admin: true });
    expect(state.people[1].teams).toEqual([{ team: "t1", roles: ["KEYS"] }]);
  });

  it("turns actions into the admin route's own requests", () => {
    const add = teamRequest({ name: "add_to_team", params: { person: "p2", team: "t2", roles: ["BASS"] } }, members, teams, refs);
    expect(add).toEqual({ ok: true, userId: "bob", method: "PATCH", body: { teamRoles: [{ teamId: "u", roles: ["BASS"] }] } });
    expect(teamRequest({ name: "remove_from_team", params: { person: "p2", team: "t1" } }, members, teams, refs)).toMatchObject({
      body: { teamIds: [] },
    });
    expect(teamRequest({ name: "remove_from_org", params: { person: "p2" } }, members, teams, refs)).toMatchObject({ method: "DELETE" });
  });

  it("refuses what doesn't fit", () => {
    const r = (name: string, params: Record<string, string | boolean | string[]>) =>
      teamRequest({ name, params }, members, teams, refs, "me");
    expect(r("remove_from_org", { person: "p1" })).toMatchObject({ ok: false, error: expect.stringMatching(/yourself/) });
    expect(r("add_to_team", { person: "p2", team: "t1", roles: [] })).toMatchObject({ ok: false });
    expect(r("set_roles", { person: "p2", team: "t1", roles: ["DRUMS"] })).toMatchObject({ error: expect.stringMatching(/no "DRUMS"/) });
    expect(r("set_active", { person: "p2", team: "t2", active: false })).toMatchObject({ error: expect.stringMatching(/aren't on/) });
    expect(r("set_md", { person: "p9", isMD: true })).toMatchObject({ ok: false });
  });

  it("keeps a working copy in step so later actions see earlier ones", () => {
    const add = teamRequest({ name: "add_to_team", params: { person: "p2", team: "t2", roles: [] } }, members, teams, refs);
    if (!add.ok) throw new Error("expected ok");
    const after = afterTeamRequest(members, add);
    expect(after[1].teams.map((t) => t.id)).toEqual(["t", "u"]);
    const again = teamRequest({ name: "set_active", params: { person: "p2", team: "t2", active: false } }, after, teams, refs);
    expect(again.ok).toBe(true);
  });
});
