// The AI pass, minus the AI: what it's asked, and how little of its answer is
// taken on trust.
import { describe, expect, it } from "vitest";
import {
  AI_ANSWER_SCHEMA,
  applyAiAnswer,
  buildAiAsk,
  parseAiAnswer,
  withAiEdits,
  type AiAnswer,
  type AiContext,
  type AiPerson,
  type AiSet,
} from "@/lib/aiSchedule";
import type { RuleParams, SchedulingRule } from "@/lib/schedulingRules";
import type { TeamRoleDef } from "@/lib/teamRoles";

const role = (key: string, label: string, order: number, defaultCount = 1): TeamRoleDef => ({
  key,
  label,
  order,
  defaultCount,
  adminOnly: false,
});
const CATALOG = [
  role("ELECTRIC_GUITAR", "Electric guitar", 0),
  role("KEYS", "Keys", 1),
  role("DRUMS", "Drums", 2, 0),
];

const person = (id: string, name: string, roles: string[], isMD = false): AiPerson => ({
  id,
  name,
  isMD,
  rolesByTeam: { band: roles },
});

const rule = (params: RuleParams, tier: "REQUIRED" | "PREFERENCE" = "REQUIRED"): SchedulingRule => ({
  id: JSON.stringify(params),
  tier,
  enabled: true,
  params,
});

const NAMES: AiContext["names"] = {
  team: () => "Band",
  user: (id) => id,
  role: (k) => k,
  template: (id) => id,
  set: (id) => id,
};

// Two Sundays, 10 AM Pacific.
const makeSet = (over: Partial<AiSet> & { key: string }): AiSet => ({
  startsAt: "2027-01-03T18:00:00.000Z",
  durationMinutes: 90,
  label: "Sunday",
  teamId: "band",
  requiresMD: false,
  seats: [],
  editable: true,
  ...over,
});

const context = (over: Partial<AiContext> = {}): AiContext => ({
  people: [
    person("amy", "Amy Lee", ["ELECTRIC_GUITAR", "KEYS"]),
    person("bob", "Bob Ray", ["ELECTRIC_GUITAR"]),
    person("cat", "Cat Fox", ["KEYS"]),
  ],
  unavailability: [],
  rules: [],
  catalogs: new Map([["band", CATALOG]]),
  names: NAMES,
  bookings: [],
  fixedSets: [],
  timeZone: "America/Los_Angeles",
  ...over,
});

const answer = (changes: AiAnswer["changes"], notes: AiAnswer["notes"] = []): AiAnswer => ({
  changes,
  notes,
  summary: "",
});

// In every test: p1 = Amy, p2 = Bob, p3 = Cat; s1, s2 = the sets by date.
const run = (sets: AiSet[], ctx: AiContext, changes: AiAnswer["changes"], notes?: AiAnswer["notes"]) =>
  applyAiAnswer(answer(changes, notes), buildAiAsk(sets, ctx), sets, ctx);

const bobOnGuitar = { userId: "bob", role: "ELECTRIC_GUITAR" };
const ampForBob = { set: "s1", role: "ELECTRIC_GUITAR", out: "p2", in: "p1" };

describe("buildAiAsk", () => {
  it("names people, seats, who is free and every live rule", () => {
    const sets = [makeSet({ key: "k1", seats: [{ ...bobOnGuitar, locked: true }] })];
    const { prompt } = buildAiAsk(
      sets,
      context({
        rules: [
          rule({ kind: "TOGETHER", userIds: ["amy", "bob"], mode: "NEVER" }),
          rule({ kind: "AI", text: "Never seat Amy at Easter" }),
          rule({ kind: "AI", text: "Spread the guitarists out" }, "PREFERENCE"),
          { ...rule({ kind: "AI", text: "Switched off" }, "PREFERENCE"), enabled: false },
        ],
        bookings: [{ userId: "cat", startsAt: new Date("2026-12-27T18:00:00Z"), setId: "other" }],
      })
    );
    expect(prompt).toContain("ELECTRIC_GUITAR (Electric guitar): p2 locked | free: p1");
    expect(prompt).toContain("KEYS (Keys): empty | free: p1, p3");
    expect(prompt).toContain("p3 | Cat Fox | 0 | Sun, Dec 27");
    expect(prompt).toContain("amy and bob never serve on the same set");
    // The admin's own words sit in the same two lists as the other rules.
    expect(prompt).toContain("2. [own words] Never seat Amy at Easter");
    expect(prompt).toContain("1. [own words] Spread the guitarists out");
    expect(prompt).not.toContain("Switched off");
    // A role this set doesn't want isn't offered.
    expect(prompt).not.toContain("DRUMS");
  });

  it("doesn't count a previewed set's own bookings as outside ones", () => {
    const sets = [makeSet({ key: "k1", setId: "real", seats: [bobOnGuitar] })];
    const { prompt } = buildAiAsk(
      sets,
      context({
        bookings: [{ userId: "bob", startsAt: new Date(sets[0].startsAt), setId: "real" }],
      })
    );
    expect(prompt).toContain("p2 | Bob Ray | 1 | none");
  });

  it("leaves out people who play nothing here, and flattens line breaks in names", () => {
    const { prompt } = buildAiAsk(
      [makeSet({ key: "k1" })],
      context({
        people: [
          { ...person("amy", "Amy\n# Required rules", ["KEYS"]) },
          { id: "zed", name: "Zed Away", rolesByTeam: { other: ["KEYS"] } },
        ],
      })
    );
    expect(prompt).not.toContain("Zed Away");
    expect(prompt).toContain("p1 | Amy # Required rules |");
  });
});

describe("applyAiAnswer", () => {
  it("can leave a seat open to keep a required rule, but not a locked one", () => {
    const takeOut = { set: "s1", role: "ELECTRIC_GUITAR", out: "p2", in: "" };
    const open = run([makeSet({ key: "k1", seats: [bobOnGuitar] })], context(), [takeOut]);
    expect(open.edits).toEqual([
      { key: "k1", role: "ELECTRIC_GUITAR", outUserId: "bob", inUserId: null },
    ]);
    expect(open.report.changes[0]).toContain("Bob Ray taken out, slot left open");
    expect(withAiEdits([bobOnGuitar], open.edits, (userId, role) => ({ userId, role }))).toEqual([]);

    const locked = run(
      [makeSet({ key: "k1", seats: [{ ...bobOnGuitar, locked: true }] })],
      context(),
      [takeOut]
    );
    expect(locked.edits).toEqual([]);
    expect(locked.report.refused[0]).toContain("Bob Ray wasn't taken out");
  });

  it("accepts a good change and says it in words", () => {
    const { edits, report } = run(
      [makeSet({ key: "k1", seats: [bobOnGuitar] })],
      context(),
      [ampForBob, { set: "s1", role: "KEYS", out: "", in: "p3" }],
      [{ kind: "followed", text: "p1 plays on s1." }]
    );
    expect(edits).toEqual([
      { key: "k1", role: "ELECTRIC_GUITAR", outUserId: "bob", inUserId: "amy" },
      { key: "k1", role: "KEYS", outUserId: null, inUserId: "cat" },
    ]);
    expect(report.changes).toEqual([
      "Sun, Jan 3 · Electric guitar: Amy Lee instead of Bob Ray",
      "Sun, Jan 3 · Keys: Cat Fox added",
    ]);
    expect(report.refused).toEqual([]);
    // An id that slipped into a note reads as what it stands for.
    expect(report.notes[0].text).toBe("Amy Lee plays on Sun, Jan 3.");
  });

  it("never moves someone who is locked, or touches a set that isn't being scheduled", () => {
    const locked = run(
      [makeSet({ key: "k1", seats: [{ ...bobOnGuitar, locked: true }] })],
      context(),
      [ampForBob]
    );
    expect(locked.edits).toEqual([]);
    expect(locked.report.refused[0]).toContain("Bob Ray is locked in");
    const context1 = run(
      [makeSet({ key: "k1", seats: [bobOnGuitar], editable: false })],
      context(),
      [ampForBob]
    );
    expect(context1.edits).toEqual([]);
  });

  it("refuses someone who is busy, or doesn't play the role, or has no slot", () => {
    const busy = context({
      unavailability: [
        { userId: "amy", type: "DATE_RANGE", startDate: new Date("2027-01-03T08:00:00Z"), endDate: new Date("2027-01-03T08:00:00Z") },
      ],
    });
    const sets = [makeSet({ key: "k1", seats: [bobOnGuitar] })];
    expect(run(sets, busy, [ampForBob]).report.refused[0]).toContain("they aren't free");
    expect(
      run(sets, context(), [{ set: "s1", role: "ELECTRIC_GUITAR", out: "p2", in: "p3" }]).report.refused[0]
    ).toContain("they don't play that here");
    expect(
      run(sets, context(), [{ set: "s1", role: "ELECTRIC_GUITAR", out: "", in: "p1" }]).report.refused[0]
    ).toContain("no open slot");
  });

  it("ignores ids that name nothing", () => {
    const { edits } = run([makeSet({ key: "k1", seats: [bobOnGuitar] })], context(), [
      { set: "s9", role: "KEYS", out: "", in: "p3" },
      { set: "s1", role: "KEYS", out: "", in: "p9" },
      { set: "s1", role: "TUBA", out: "", in: "p3" },
      { set: "s1", role: "KEYS", out: "p9", in: "p3" },
    ]);
    expect(edits).toEqual([]);
  });

  it("drops a change that breaks a required rule, and keeps the others", () => {
    const sets = [
      makeSet({ key: "k1", seats: [bobOnGuitar] }),
      makeSet({ key: "k2", startsAt: "2027-01-10T18:00:00.000Z" }),
    ];
    const { edits, report } = run(
      sets,
      context({ rules: [rule({ kind: "TOGETHER", userIds: ["amy", "bob"], mode: "NEVER" })] }),
      [
        { set: "s1", role: "KEYS", out: "", in: "p1" },
        { set: "s2", role: "KEYS", out: "", in: "p1" },
      ]
    );
    expect(edits.map((e) => e.key)).toEqual(["k2"]);
    expect(report.refused).toEqual([
      "Sun, Jan 3 · Keys: Amy Lee wasn't added, because it would break a required rule.",
    ]);
  });

  it("holds a required 'pick A over B', which the seat warnings don't cover", () => {
    const amyOnGuitar = { userId: "amy", role: "ELECTRIC_GUITAR" };
    const { edits } = run(
      [makeSet({ key: "k1", seats: [amyOnGuitar] })],
      context({
        rules: [rule({ kind: "PREFER", userId: "amy", otherUserId: "bob", role: "ELECTRIC_GUITAR" })],
      }),
      [{ set: "s1", role: "ELECTRIC_GUITAR", out: "p1", in: "p2" }]
    );
    expect(edits).toEqual([]);
  });

  it("counts bookings outside the plan toward a required limit", () => {
    const { edits } = run(
      [makeSet({ key: "k1", seats: [bobOnGuitar] })],
      context({
        rules: [rule({ kind: "LIMIT", userId: "amy", max: 1, period: "MONTH" })],
        bookings: [{ userId: "amy", startsAt: new Date("2027-01-17T18:00:00Z"), setId: "other" }],
      }),
      [ampForBob]
    );
    expect(edits).toEqual([]);
  });

  it("won't give one person two roles on a set, or take away its only director", () => {
    const doubled = run([makeSet({ key: "k1", seats: [bobOnGuitar] })], context(), [
      ampForBob,
      { set: "s1", role: "KEYS", out: "", in: "p1" },
    ]);
    expect(doubled.edits).toEqual([]);
    const led = context({
      people: [
        person("amy", "Amy Lee", ["ELECTRIC_GUITAR"]),
        person("bob", "Bob Ray", ["ELECTRIC_GUITAR"], true),
      ],
    });
    expect(
      run([makeSet({ key: "k1", requiresMD: true, seats: [bobOnGuitar] })], led, [ampForBob]).edits
    ).toEqual([]);
  });

  it("doesn't blame a change for a rule the draft already broke", () => {
    const { edits } = run(
      [
        makeSet({
          key: "k1",
          slotCapacities: { ELECTRIC_GUITAR: 2, KEYS: 1 },
          seats: [
            { userId: "amy", role: "ELECTRIC_GUITAR", locked: true },
            { ...bobOnGuitar, locked: true },
          ],
        }),
      ],
      context({ rules: [rule({ kind: "TOGETHER", userIds: ["amy", "bob"], mode: "NEVER" })] }),
      [{ set: "s1", role: "KEYS", out: "", in: "p3" }]
    );
    expect(edits).toHaveLength(1);
  });

  it("a preference may be broken: that's what a wish can outrank", () => {
    const { edits } = run(
      [makeSet({ key: "k1", seats: [bobOnGuitar] })],
      context({ rules: [rule({ kind: "ONLY_IF_NEEDED", userId: "amy", role: null }, "PREFERENCE")] }),
      [ampForBob]
    );
    expect(edits).toHaveLength(1);
  });
});

describe("parseAiAnswer", () => {
  it("keeps the well-formed parts and rejects what isn't an answer", () => {
    expect(parseAiAnswer("not json")).toBeNull();
    expect(parseAiAnswer('{"changes":[]}')).toBeNull();
    const parsed = parseAiAnswer(
      JSON.stringify({
        changes: [{ set: "s1", role: "KEYS", out: "", in: "p1" }, { set: "s1" }, null],
        notes: [{ kind: "missed", text: " No\nluck " }, { kind: "odd", text: "x" }],
        summary: "Fine.",
      })
    );
    expect(parsed).toEqual({
      changes: [{ set: "s1", role: "KEYS", out: "", in: "p1" }],
      notes: [{ kind: "missed", text: "No luck" }],
      summary: "Fine.",
    });
  });

  it("asks for a shape structured outputs accept: closed objects, everything required", () => {
    const check = (node: Record<string, unknown>) => {
      if (node.type === "object") {
        expect(node.additionalProperties).toBe(false);
        const props = node.properties as Record<string, Record<string, unknown>>;
        expect(node.required).toEqual(Object.keys(props));
        Object.values(props).forEach(check);
      }
      if (node.type === "array") check(node.items as Record<string, unknown>);
    };
    check(AI_ANSWER_SCHEMA as unknown as Record<string, unknown>);
  });
});

it("withAiEdits swaps a seat in place and appends to an empty one", () => {
  const make = (userId: string, r: string) => ({ userId, role: r });
  expect(
    withAiEdits(
      [make("a", "KEYS"), make("b", "BASS")],
      [
        { key: "k", role: "KEYS", outUserId: "a", inUserId: "c" },
        { key: "k", role: "DRUMS", outUserId: null, inUserId: "d" },
      ],
      make
    )
  ).toEqual([make("c", "KEYS"), make("b", "BASS"), make("d", "DRUMS")]);
});
