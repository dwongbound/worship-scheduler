// AI scheduling, the pure half: what we tell Claude about a plan, the shape
// we make it answer in, and the checks its answer has to pass before any of
// it reaches the preview. The network call lives in lib/aiScheduleClient.ts;
// the generate route (app/api/admin/generate) wires the two together.
//
// How the pieces fit, so the trust boundary is obvious:
//   1. The ordinary rotation fill (lib/scheduler.ts) runs first, exactly as it
//      always has. Its rosters are the BASELINE.
//   2. Claude gets the plan's sets, each role's slot count, and — per set and
//      role — the people who are on that team, play that role AND are free.
//      It never sees anyone else, so it can't pick someone who's away.
//   3. Its answer is checked here (`sanitizeAiRosters`): unknown people,
//      roles the set doesn't have, people outside a role's candidate list and
//      seats over a role's capacity are all dropped, not trusted.
//   4. The route then re-runs the rotation fill with the AI's seats LOCKED, so
//      any slot the AI left empty is still filled the normal way, and checks
//      the result against the REQUIRED rules (lib/ruleWarnings.ts). A set the
//      AI made break a required rule goes back to its baseline roster.
// So the AI can only ever choose AMONG options the app already allows; the
// rules marked Required stay the floor whatever it says.

/** One role on one set, as the prompt shows it. */
export interface AiSlot {
  role: string;
  label: string;
  count: number;
  /** Person refs who could take it: on the team, play the role, and free. */
  candidates: string[];
}

export interface AiSetInput {
  /** Short ref ("s1"), so the model never has to copy a 25-char id. */
  ref: string;
  /** The plan's own key for this set (its ISO start time). */
  key: string;
  /** Human time in the app's zone: "Sun 1/4/27 10AM". */
  when: string;
  label: string | null;
  team: string | null;
  requiresMD: boolean;
  slots: AiSlot[];
  /** What the rotation fill proposed — the starting point the AI may improve. */
  baseline: { person: string; role: string }[];
}

export interface AiPersonInput {
  /** Short ref ("p1"). */
  ref: string;
  userId: string;
  name: string;
  isMD: boolean;
  /** Sets already on the books from today on (any org), before this plan. */
  alreadyBooked: number;
}

export interface AiRulesInput {
  /** Every required rule as a sentence; admins' own notes are prefixed "Note:". */
  required: string[];
  /** In rank order — the first wins a disagreement. Notes prefixed the same. */
  preferences: string[];
}

export interface AiScheduleInput {
  sets: AiSetInput[];
  people: AiPersonInput[];
  rules: AiRulesInput;
}

/** One thing the AI weighed, for the preview's "What the AI weighed" list. */
export interface AiConsideration {
  kind: "compromise" | "followed" | "note";
  title: string;
  detail: string;
}

/** What the plan carries back to the preview. */
export interface AiPlanInfo {
  /** "used" = the AI's rosters are in the plan; "skipped" = it fell back. */
  status: "used" | "skipped";
  /** Why it fell back, in words for the admin (only when skipped). */
  reason?: string;
  considerations: AiConsideration[];
  model?: string;
  usage?: { inputTokens: number; outputTokens: number };
}

// The most considerations we keep. The model is asked for a handful; this is
// only a backstop so a runaway answer can't flood the dropdown.
export const MAX_CONSIDERATIONS = 12;

/** Every line of a roster, as the route stores it. */
export interface AiSeat {
  userId: string;
  role: string;
}

/**
 * The answer's JSON Schema, enforced by structured outputs. Everything is
 * required and closed (`additionalProperties: false`), which is what strict
 * structured outputs ask for; a seat with nothing to say is just omitted.
 */
export const AI_OUTPUT_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["sets", "considerations"],
  properties: {
    sets: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["ref", "seats"],
        properties: {
          ref: { type: "string" },
          seats: {
            type: "array",
            items: {
              type: "object",
              additionalProperties: false,
              required: ["person", "role"],
              properties: {
                person: { type: "string" },
                role: { type: "string" },
              },
            },
          },
        },
      },
    },
    considerations: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["kind", "title", "detail"],
        properties: {
          kind: { type: "string", enum: ["compromise", "followed", "note"] },
          title: { type: "string" },
          detail: { type: "string" },
        },
      },
    },
  },
} as const;

/**
 * The stable instructions. Identical on every call (the plan itself goes in
 * the user turn), so it caches.
 */
export const AI_SYSTEM_PROMPT = `You schedule volunteers for a church worship team. You are given a plan: a list of upcoming sets (services), each with role slots to fill, and for each slot the ONLY people who may take it (they are on that team, play that role, and have said they are free). You also get the team's scheduling rules. Some rules are free-text notes the admins wrote in their own words; they start with "Note:" and count exactly like any other rule of their tier.

Your job: choose who sits in every slot, then explain the trade-offs you made.

Hard limits — an answer that breaks these is thrown away:
- Pick people only from that slot's candidates. Never invent a person or a role.
- Never put more people in a role than its count.
- Never put the same person in the same role twice on one set. Avoid giving one person two roles on a set unless a required rule says those roles may be doubled.
- Obey every REQUIRED rule, notes included. If a required rule makes a slot impossible to fill, leave it empty rather than break the rule. If a required note can't be met at all, say so in a "compromise" consideration.

Then, in this order of importance:
1. Fill every slot that has candidates.
2. Follow the PREFERENCES (notes included), earlier ones winning over later ones.
3. Share the load fairly: count each person's sets in this plan plus "alreadyBooked", and spread each person's sets out over the plan rather than bunching them in consecutive weeks.
4. A set marked requiresMD needs at least one person marked isMD on it when any candidate is one.

A baseline roster made by a simple fair-rotation algorithm is included for each set. It already satisfies the hard limits except the notes, which it cannot read; start from it and change what the rules, notes or fairness call for. Keeping a baseline seat is fine.

Return every set in the plan, with its full roster (not just the changes).

Considerations: list 3 to 8 short items an admin would want to know, most important first. Use kind "compromise" when you had to give something up (a note or preference you could not fully honour, someone booked more than you'd like, a slot left empty and why), "followed" when you honoured a note or preference in a way worth pointing out, and "note" for anything else useful. Title: a few words. Detail: one or two plain sentences naming the people and dates involved. Refer to people by name and sets by their "when", never by ref.`;

/** The plan, as the user turn. Compact JSON: refs, not ids. */
export function aiUserPrompt(input: AiScheduleInput): string {
  const payload = {
    rules: {
      required: input.rules.required,
      preferences: input.rules.preferences,
    },
    people: input.people.map((p) => ({
      ref: p.ref,
      name: p.name,
      ...(p.isMD ? { isMD: true } : {}),
      alreadyBooked: p.alreadyBooked,
    })),
    sets: input.sets.map((s) => ({
      ref: s.ref,
      when: s.when,
      ...(s.label ? { label: s.label } : {}),
      ...(s.team ? { team: s.team } : {}),
      ...(s.requiresMD ? { requiresMD: true } : {}),
      slots: s.slots.map((slot) => ({
        role: slot.role,
        label: slot.label,
        count: slot.count,
        candidates: slot.candidates,
      })),
      baseline: s.baseline,
    })),
  };
  return `Here is the plan to schedule.\n\n${JSON.stringify(payload)}`;
}

/**
 * The model's answer, checked against the input. Returns a roster per set KEY
 * (sets the answer left out keep their baseline) and how many suggested seats
 * were thrown away. Never throws: anything malformed is just dropped.
 */
export function sanitizeAiRosters(
  raw: unknown,
  input: AiScheduleInput
): { rosters: Map<string, AiSeat[]>; dropped: number; considerations: AiConsideration[] } {
  const personByRef = new Map(input.people.map((p) => [p.ref, p]));
  const setByRef = new Map(input.sets.map((s) => [s.ref, s]));
  const answer = (raw && typeof raw === "object" ? raw : {}) as {
    sets?: unknown;
    considerations?: unknown;
  };

  // Baselines first, so a set the answer skipped (or garbled) keeps one.
  const rosters = new Map<string, AiSeat[]>();
  for (const s of input.sets) {
    rosters.set(
      s.key,
      s.baseline.flatMap((b) => {
        const p = personByRef.get(b.person);
        return p ? [{ userId: p.userId, role: b.role }] : [];
      })
    );
  }

  let dropped = 0;
  const seen = new Set<string>();
  for (const entry of Array.isArray(answer.sets) ? answer.sets : []) {
    const e = entry as { ref?: unknown; seats?: unknown };
    const set = typeof e.ref === "string" ? setByRef.get(e.ref) : undefined;
    // An unknown set, or the same set twice: the first answer stands.
    if (!set || seen.has(set.ref) || !Array.isArray(e.seats)) continue;
    seen.add(set.ref);

    const slotByRole = new Map(set.slots.map((s) => [s.role, s]));
    const taken = new Map<string, number>();
    const held = new Set<string>();
    const roster: AiSeat[] = [];
    for (const seatRaw of e.seats) {
      const seat = seatRaw as { person?: unknown; role?: unknown };
      const person = typeof seat.person === "string" ? personByRef.get(seat.person) : undefined;
      const slot = typeof seat.role === "string" ? slotByRole.get(seat.role) : undefined;
      const key = person && slot ? `${person.ref}|${slot.role}` : "";
      const ok =
        person &&
        slot &&
        slot.candidates.includes(person.ref) &&
        !held.has(key) &&
        (taken.get(slot.role) ?? 0) < slot.count;
      if (!ok) {
        dropped++;
        continue;
      }
      held.add(key);
      taken.set(slot!.role, (taken.get(slot!.role) ?? 0) + 1);
      roster.push({ userId: person!.userId, role: slot!.role });
    }
    rosters.set(set.key, roster);
  }

  return { rosters, dropped, considerations: sanitizeConsiderations(answer.considerations) };
}

const KINDS = new Set<AiConsideration["kind"]>(["compromise", "followed", "note"]);
const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1).trimEnd()}…` : s);

/** Keep only well-formed items, trimmed, capped at MAX_CONSIDERATIONS. */
export function sanitizeConsiderations(raw: unknown): AiConsideration[] {
  if (!Array.isArray(raw)) return [];
  const out: AiConsideration[] = [];
  for (const item of raw) {
    const c = item as { kind?: unknown; title?: unknown; detail?: unknown };
    if (typeof c.title !== "string" || !c.title.trim()) continue;
    const kind = KINDS.has(c.kind as AiConsideration["kind"])
      ? (c.kind as AiConsideration["kind"])
      : "note";
    out.push({
      kind,
      title: clip(c.title.trim(), 80),
      detail: clip(typeof c.detail === "string" ? c.detail.trim() : "", 400),
    });
    if (out.length >= MAX_CONSIDERATIONS) break;
  }
  return out;
}

/**
 * Which sets to put back on their baseline: those where the AI's roster has
 * MORE required-rule problems than the baseline had. Counts come from
 * lib/ruleWarnings.ts (keyed by set key); the baseline's own problems — a
 * required rule that genuinely holds a seat — are not the AI's doing.
 */
export function setsToRevert(
  aiRequiredBySet: Map<string, number>,
  baselineRequiredBySet: Map<string, number>
): string[] {
  const out: string[] = [];
  for (const [key, n] of aiRequiredBySet) {
    if (n > (baselineRequiredBySet.get(key) ?? 0)) out.push(key);
  }
  return out;
}
