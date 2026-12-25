// The AI assistant on the schedule preview (StagedScheduleModal, both the
// Create tab's generated plan and the calendar's Preview Mode). Pure, so the
// snapshot and every action's checks are unit-tested
// (tests/unit/assistantPreview.test.ts).
//
// Everything here edits the STAGED plan only — the same edits the cards make
// by hand — so nothing reaches the database until the admin presses Apply
// schedule / Save Changes, exactly as before. A seat the assistant fills is
// LOCKED, like a hand-picked one, so a later Auto schedule keeps it.
import type { AssistantAction, AssistantActionDef } from "./assistant";
import { shortDateTimeCompact } from "./dates";
import { playsRoleForSet, isActiveForSet } from "./stagedPlan";
import { resolveTeamCapacities, roleLabel, slottedRoles, type TeamRoleDef } from "./teamRoles";
import type { StagedSet } from "./types";

export interface PreviewPerson {
  id: string;
  name: string;
  isMD: boolean;
  teams?: { id: string; roles: string[]; active?: boolean }[];
}

export interface PreviewContext {
  people: PreviewPerson[];
  teamName: (teamId: string | null | undefined) => string;
  catalogFor: (set: StagedSet) => TeamRoleDef[];
  isAvailable: (userId: string, set: StagedSet) => boolean;
  /** Whether this person may direct this set as it stands (lib/md.ts rules). */
  canLead: (set: StagedSet, userId: string) => boolean;
}

/** The refs one snapshot handed out, so its proposals can be read back. */
export interface PreviewRefs {
  setIdx: Map<string, number>;
  personId: Map<string, string>;
  personRef: Map<string, string>;
}

export const PREVIEW_ABOUT =
  "The schedule preview: a staged roster for a run of upcoming sets (services). Edits here are staged and only saved when the admin applies or saves the preview. Each set has role slots (e.g. electric guitar x1) filled by team members who play that role. Locked seats are kept by Auto schedule.";

export const PREVIEW_EXAMPLES = [
  "Who's playing the most in this plan?",
  "Are any sets missing people?",
  "Spread out the electric guitarists more evenly",
];

export const PREVIEW_ACTIONS: AssistantActionDef[] = [
  {
    name: "seat_person",
    description: "Put a person in an open slot of a role on a set. They must play that role on the set's team and not already be on the set.",
    params: {
      set: { type: "string", description: "Set ref, e.g. s3" },
      role: { type: "string", description: "Role key as written in the set's roles" },
      person: { type: "string", description: "Person ref, e.g. p5" },
    },
  },
  {
    name: "remove_person",
    description: "Take a person out of a role on a set, leaving the slot open.",
    params: {
      set: { type: "string", description: "Set ref" },
      role: { type: "string", description: "Role key" },
      person: { type: "string", description: "Person ref" },
    },
  },
  {
    name: "replace_person",
    description: "Swap the person in a role on a set for someone else who plays that role and isn't on the set.",
    params: {
      set: { type: "string", description: "Set ref" },
      role: { type: "string", description: "Role key" },
      person: { type: "string", description: "Ref of the person now in the seat" },
      with: { type: "string", description: "Ref of the person taking the seat" },
    },
  },
  {
    name: "set_locked",
    description: "Lock (keep through Auto schedule) or unlock every seat on a set.",
    params: {
      set: { type: "string", description: "Set ref" },
      locked: { type: "boolean", description: "true to lock, false to unlock" },
    },
  },
  {
    name: "set_md",
    description: "Make a person on a set its musical director (MD). They must be an MD and seated in a role an MD can lead from.",
    params: {
      set: { type: "string", description: "Set ref" },
      person: { type: "string", description: "Person ref" },
    },
  },
];

const when = (s: StagedSet) =>
  `${new Date(s.startsAt).toLocaleDateString("en-US", { weekday: "short" })} ${shortDateTimeCompact(s.startsAt)}`;

const setName = (s: StagedSet) => (s.label ? `${s.label} (${when(s)})` : when(s));

/** The preview as the AI sees it, plus the refs to read its answer back. */
export function previewSnapshot(sets: StagedSet[], ctx: PreviewContext) {
  const teamIds = new Set(sets.map((s) => s.teamId ?? null));
  // Only people who could sit on one of these sets: the snapshot stays small.
  const people = ctx.people.filter((p) =>
    [...teamIds].some((t) => (t ? p.teams?.some((m) => m.id === t) : true))
  );
  const refs: PreviewRefs = { setIdx: new Map(), personId: new Map(), personRef: new Map() };
  people.forEach((p, i) => {
    const ref = `p${i + 1}`;
    refs.personId.set(ref, p.id);
    refs.personRef.set(p.id, ref);
  });
  const nameOf = new Map(ctx.people.map((p) => [p.id, p.name]));
  const pref = (id: string) => refs.personRef.get(id) ?? null;
  const seatCount = new Map<string, number>();
  for (const s of sets) for (const a of s.assignments) seatCount.set(a.userId, (seatCount.get(a.userId) ?? 0) + 1);

  const stateSets = sets.map((s, i) => {
    const ref = `s${i + 1}`;
    refs.setIdx.set(ref, i);
    const catalog = ctx.catalogFor(s);
    const caps = resolveTeamCapacities(catalog, s.slotCapacities);
    const roles = slottedRoles(catalog)
      .map((r) => {
        const seated = s.assignments.filter((a) => a.role === r.key);
        return {
          role: r.key,
          label: r.label,
          slots: caps[r.key] ?? 0,
          seated: seated.map((a) => ({
            person: pref(a.userId),
            name: nameOf.get(a.userId) ?? "Unknown",
            ...(a.locked ? { locked: true } : {}),
          })),
        };
      })
      .filter((r) => r.slots > 0 || r.seated.length > 0);
    const unavailable = people
      .filter((p) => (s.teamId ? p.teams?.some((m) => m.id === s.teamId) : true))
      .filter((p) => !ctx.isAvailable(p.id, s))
      .map((p) => refs.personRef.get(p.id));
    return {
      ref,
      when: when(s),
      ...(s.label ? { label: s.label } : {}),
      team: ctx.teamName(s.teamId),
      needsMD: s.requiresMD,
      md: s.mdUserId ? nameOf.get(s.mdUserId) ?? null : null,
      roles,
      ...(unavailable.length ? { unavailable } : {}),
    };
  });

  const statePeople = people.map((p) => {
    const mine = (p.teams ?? []).filter((m) => teamIds.has(m.id));
    return {
      ref: refs.personRef.get(p.id),
      name: p.name,
      ...(p.isMD ? { md: true } : {}),
      plays: Object.fromEntries(mine.map((m) => [ctx.teamName(m.id), m.roles])),
      ...(mine.some((m) => m.active === false)
        ? { inactiveOn: mine.filter((m) => m.active === false).map((m) => ctx.teamName(m.id)) }
        : {}),
      seatsInThisPlan: seatCount.get(p.id) ?? 0,
    };
  });

  return { state: { sets: stateSets, people: statePeople }, refs };
}

/** One proposed action in words, for the confirm card. */
export function describePreviewAction(
  a: AssistantAction,
  sets: StagedSet[],
  refs: PreviewRefs,
  ctx: PreviewContext
): string {
  const set = sets[refs.setIdx.get(String(a.params.set)) ?? -1];
  const name = (ref: unknown) =>
    ctx.people.find((p) => p.id === refs.personId.get(String(ref)))?.name ?? `someone (${String(ref)})`;
  const where = set ? setName(set) : `an unknown set (${String(a.params.set)})`;
  const role = (key: unknown) => roleLabel(String(key), set ? ctx.catalogFor(set) : undefined);
  switch (a.name) {
    case "seat_person":
      return `Seat ${name(a.params.person)} as ${role(a.params.role)} on ${where}`;
    case "remove_person":
      return `Remove ${name(a.params.person)} from ${role(a.params.role)} on ${where}`;
    case "replace_person":
      return `On ${where}, replace ${name(a.params.person)} with ${name(a.params.with)} as ${role(a.params.role)}`;
    case "set_locked":
      return `${a.params.locked ? "Lock" : "Unlock"} every seat on ${where}`;
    case "set_md":
      return `Make ${name(a.params.person)} the MD of ${where}`;
    default:
      return a.name;
  }
}

/**
 * Apply approved actions in order to a copy of the plan. Each is re-checked
 * against the plan as it stands by then (an earlier action may have filled
 * the slot); a failed one changes nothing and says why.
 */
export function applyPreviewActions(
  sets: StagedSet[],
  actions: AssistantAction[],
  refs: PreviewRefs,
  ctx: PreviewContext
): { sets: StagedSet[]; results: string[] } {
  let next = sets;
  const results: string[] = [];
  const byId = new Map(ctx.people.map((p) => [p.id, p]));

  for (const a of actions) {
    const idx = refs.setIdx.get(String(a.params.set));
    const set = idx === undefined ? undefined : next[idx];
    const label = describePreviewAction(a, next, refs, ctx);
    const fail = (why: string) => results.push(`Couldn't ${lowerFirst(label)}: ${why}.`);
    if (!set || idx === undefined) {
      fail("that set isn't in this plan");
      continue;
    }
    const catalog = ctx.catalogFor(set);
    const caps = resolveTeamCapacities(catalog, set.slotCapacities);
    const role = String(a.params.role ?? "");
    const personId = refs.personId.get(String(a.params.person));
    const person = personId ? byId.get(personId) : undefined;
    const onSet = (id: string) =>
      set.assignments.some((x) => x.userId === id) || (set.guestSeats ?? []).some((g) => g.userId === id);
    const flags = (id: string) => {
      const u = byId.get(id);
      const out: string[] = [];
      if (!ctx.isAvailable(id, set)) out.push("they're marked unavailable then");
      if (u && !isActiveForSet(u, set.teamId)) out.push("they're inactive on this team");
      return out.length ? ` (note: ${out.join(", ")})` : "";
    };
    const put = (s: StagedSet) => {
      next = next.map((x, i) => (i === idx ? s : x));
    };

    if (a.name === "set_locked") {
      const locked = a.params.locked === true;
      put({
        ...set,
        assignments: set.assignments.map(({ locked: _was, ...x }) => (locked ? { ...x, locked: true } : x)),
      });
      results.push(`${label}.`);
      continue;
    }
    if (!person) {
      fail("I don't know that person");
      continue;
    }

    if (a.name === "set_md") {
      if (!set.requiresMD) fail("this set doesn't have an MD");
      else if (!ctx.canLead(set, person.id)) fail("they aren't an MD seated in a role an MD leads from");
      else {
        put({ ...set, mdUserId: person.id });
        results.push(`${label}.`);
      }
      continue;
    }

    if (!(role in caps) && !set.assignments.some((x) => x.role === role)) {
      fail("that set has no such role");
      continue;
    }

    if (a.name === "seat_person") {
      const seated = set.assignments.filter((x) => x.role === role).length;
      if (seated >= (caps[role] ?? 0)) fail("that role is already full (replace someone instead)");
      else if (!playsRoleForSet(person, role, set.teamId)) fail(`they don't play that role on this team`);
      else if (onSet(person.id)) fail("they're already on that set");
      else {
        put({ ...set, assignments: [...set.assignments, { userId: person.id, role, locked: true }] });
        results.push(`${label}${flags(person.id)}.`);
      }
      continue;
    }

    if (a.name === "remove_person") {
      if (!set.assignments.some((x) => x.userId === person.id && x.role === role)) {
        fail("they aren't in that role there");
        continue;
      }
      put({
        ...set,
        assignments: set.assignments.filter((x) => !(x.userId === person.id && x.role === role)),
        // A director who leaves the roster can't keep directing it.
        mdUserId: set.mdUserId === person.id ? null : set.mdUserId,
      });
      results.push(`${label}.`);
      continue;
    }

    if (a.name === "replace_person") {
      const withId = refs.personId.get(String(a.params.with));
      const incoming = withId ? byId.get(withId) : undefined;
      if (!set.assignments.some((x) => x.userId === person.id && x.role === role)) fail("the first person isn't in that role there");
      else if (!incoming) fail("I don't know the person taking the seat");
      else if (!playsRoleForSet(incoming, role, set.teamId)) fail("the new person doesn't play that role on this team");
      else if (onSet(incoming.id)) fail("the new person is already on that set");
      else {
        put({
          ...set,
          assignments: set.assignments.map((x) =>
            x.userId === person.id && x.role === role
              ? // Same seat, new person: keeping assignmentId makes a preview
                // save an update rather than a delete + insert (see reassign).
                { assignmentId: x.assignmentId, userId: incoming.id, role, locked: true }
              : x
          ),
          mdUserId: set.mdUserId === person.id ? null : set.mdUserId,
        });
        results.push(`${label}${flags(incoming.id)}.`);
      }
      continue;
    }
    fail("that isn't something I can do here");
  }
  return { sets: next, results };
}

const lowerFirst = (s: string) => s.charAt(0).toLowerCase() + s.slice(1);
