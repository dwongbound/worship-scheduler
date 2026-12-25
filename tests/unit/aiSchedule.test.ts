// AI scheduling's pure half (lib/aiSchedule.ts) and the AI_NOTE rule kind
// (lib/schedulingRules.ts). The Claude call itself isn't tested here; what is
// pinned is everything that decides what of its answer we TRUST.
import { describe, expect, it } from "vitest";
import {
  AI_OUTPUT_SCHEMA,
  MAX_CONSIDERATIONS,
  aiUserPrompt,
  sanitizeAiRosters,
  sanitizeConsiderations,
  setsToRevert,
  type AiScheduleInput,
} from "@/lib/aiSchedule";
import {
  AI_NOTE_MAX,
  findContradiction,
  parseRuleParams,
  parseStoredRules,
  validateRules,
  type RuleRefs,
} from "@/lib/schedulingRules";
import { ruleWarnings } from "@/lib/ruleWarnings";

const refs: RuleRefs = {
  teamIds: new Set<string>(),
  userIds: new Set(["a"]),
  roleKeys: new Set(["KEYS"]),
  templateIds: new Set<string>(),
  setIds: new Set<string>(),
};

describe("AI_NOTE rules", () => {
  it("parses free text, collapsing whitespace", () => {
    expect(parseRuleParams({ kind: "AI_NOTE", text: "  Keep the Lees\n together  " })).toEqual({
      kind: "AI_NOTE",
      text: "Keep the Lees together",
    });
  });

  it("refuses an empty or over-long note", () => {
    expect(typeof parseRuleParams({ kind: "AI_NOTE", text: "   " })).toBe("string");
    expect(typeof parseRuleParams({ kind: "AI_NOTE", text: "x".repeat(AI_NOTE_MAX + 1) })).toBe("string");
  });

  it("can be Required or a Preference, like any rule", () => {
    const v = validateRules(
      [
        { tier: "REQUIRED", params: { kind: "AI_NOTE", text: "hi" } },
        { tier: "PREFERENCE", params: { kind: "AI_NOTE", text: "there" } },
      ],
      refs
    );
    expect(v.ok && v.rules.map((r) => r.tier)).toEqual(["REQUIRED", "PREFERENCE"]);
    const stored = parseStoredRules([
      { id: "r1", tier: "REQUIRED", enabled: true, params: { kind: "AI_NOTE", text: "hi" }, teamId: null },
    ]);
    expect(stored[0].tier).toBe("REQUIRED");
  });

  it("never contradicts anything and never marks a seat", () => {
    const note = { id: "n", tier: "REQUIRED" as const, enabled: true, params: { kind: "AI_NOTE" as const, text: "never pair a and b" } };
    expect(findContradiction([note, { ...note, id: "m", params: { kind: "AI_NOTE" as const, text: "always pair a and b" } }])).toBeNull();
    const w = ruleWarnings(
      [{ key: "k", startsAt: new Date(), seats: [{ userId: "a", role: "KEYS" }] }],
      [note]
    );
    expect(w.total).toBe(0);
  });
});

// Two people, one set with Keys ×1 and Bass ×1. Only p1 is a Keys candidate.
const input: AiScheduleInput = {
  people: [
    { ref: "p1", userId: "user-1", name: "Priya", isMD: true, alreadyBooked: 2 },
    { ref: "p2", userId: "user-2", name: "Hannah", isMD: false, alreadyBooked: 0 },
  ],
  rules: { required: [], preferences: ["Note: Keep Priya fresh"] },
  sets: [
    {
      ref: "s1",
      key: "2027-01-03T18:00:00.000Z",
      when: "Sun 1/3/27 10AM",
      label: "Sunday",
      team: "Main",
      requiresMD: true,
      slots: [
        { role: "KEYS", label: "Keys", count: 1, candidates: ["p1"] },
        { role: "BASS", label: "Bass", count: 1, candidates: ["p1", "p2"] },
      ],
      baseline: [{ person: "p1", role: "KEYS" }],
    },
  ],
};
const KEY = input.sets[0].key;

describe("sanitizeAiRosters", () => {
  it("keeps valid seats and maps refs back to user ids", () => {
    const r = sanitizeAiRosters(
      { sets: [{ ref: "s1", seats: [{ person: "p1", role: "KEYS" }, { person: "p2", role: "BASS" }] }], considerations: [] },
      input
    );
    expect(r.rosters.get(KEY)).toEqual([
      { userId: "user-1", role: "KEYS" },
      { userId: "user-2", role: "BASS" },
    ]);
    expect(r.dropped).toBe(0);
  });

  it("drops non-candidates, unknown people/roles, duplicates and overfill", () => {
    const r = sanitizeAiRosters(
      {
        sets: [
          {
            ref: "s1",
            seats: [
              { person: "p2", role: "KEYS" }, // not a Keys candidate
              { person: "p9", role: "BASS" }, // nobody
              { person: "p1", role: "DRUMS" }, // no such slot
              { person: "p1", role: "BASS" },
              { person: "p1", role: "BASS" }, // duplicate
              { person: "p2", role: "BASS" }, // Bass is full
            ],
          },
        ],
        considerations: [],
      },
      input
    );
    expect(r.rosters.get(KEY)).toEqual([{ userId: "user-1", role: "BASS" }]);
    expect(r.dropped).toBe(5);
  });

  it("keeps the baseline for a set the answer left out or garbled", () => {
    expect(sanitizeAiRosters({ sets: [] }, input).rosters.get(KEY)).toEqual([
      { userId: "user-1", role: "KEYS" },
    ]);
    expect(sanitizeAiRosters("not json", input).rosters.get(KEY)).toEqual([
      { userId: "user-1", role: "KEYS" },
    ]);
  });
});

describe("sanitizeConsiderations", () => {
  it("keeps well-formed items, defaults an odd kind to note, and caps the list", () => {
    const many = Array.from({ length: 20 }, (_, i) => ({ kind: "weird", title: `t${i}`, detail: "d" }));
    const out = sanitizeConsiderations([{ kind: "compromise", title: "", detail: "x" }, ...many]);
    expect(out).toHaveLength(MAX_CONSIDERATIONS);
    expect(out[0]).toEqual({ kind: "note", title: "t0", detail: "d" });
    expect(sanitizeConsiderations(null)).toEqual([]);
  });
});

describe("setsToRevert", () => {
  it("reverts only sets the AI made WORSE than the baseline", () => {
    const ai = new Map([["a", 2], ["b", 1], ["c", 1]]);
    const base = new Map([["b", 1], ["c", 3]]);
    expect(setsToRevert(ai, base)).toEqual(["a"]);
  });
});

describe("aiUserPrompt", () => {
  it("names people by ref and name, never by user id", () => {
    const text = aiUserPrompt(input);
    expect(text).toContain('"ref":"p1"');
    expect(text).toContain("Priya");
    expect(text).toContain("Keep Priya fresh");
    expect(text).not.toContain("user-1");
  });
});

describe("AI_OUTPUT_SCHEMA", () => {
  it("is closed at every object, as strict structured outputs require", () => {
    const walk = (node: unknown): void => {
      if (!node || typeof node !== "object") return;
      const n = node as Record<string, unknown>;
      if (n.type === "object") {
        expect(n.additionalProperties).toBe(false);
        expect(Object.keys(n.properties as object).sort()).toEqual([...(n.required as string[])].sort());
      }
      Object.values(n).forEach(walk);
    };
    walk(AI_OUTPUT_SCHEMA);
  });
});
