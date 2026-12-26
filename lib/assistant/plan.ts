// Changing who is on which set: checking what the assistant suggests, and laying
// the accepted changes over the schedule being reviewed. Pure, so the browser
// uses `applyPlanChanges` too. One set of checks serves the schedule under
// review ("plan.…", staged) and sets already on the calendar ("set.seat",
// saved; lib/assistant/setChanges.ts).
//
// Unlike Auto schedule's pass (lib/aiSchedule.ts), a change that breaks a rule
// or seats someone busy is allowed and says so: the admin asked for it, and
// rules never stop an admin.
import {
  catalogOf,
  dateLabel,
  freeFor,
  oneLine,
  requiredBreaks,
  rolesOf,
  withSeats,
  type AiContext,
  type AiEdit,
  type AiSet,
} from "../aiSchedule";
import { APP_TZ } from "../appTz";
import { eligibleMDIds } from "../md";
import { resolveTeamCapacities, roleLabel, slottedRoles } from "../teamRoles";
import type { StagedSet } from "../types";
import { listOf } from "./input";
import type { PlanChange, Suggestion } from "./protocol";

/** A change that passed its checks, before it's given an id. */
export type Checked<C> = Omit<Suggestion, "id" | "change"> & { change: C };

type Outcome = Checked<PlanChange> | { refused: string };
type Of<K extends PlanChange["do"]> = Extract<PlanChange, { do: K }>;

/** What the checks on one set need. `seats` counts the changes before this one. */
interface Desk {
  set: AiSet;
  seats: AiSet["seats"];
  ctx: AiContext;
  nameOf: (userId: string) => string;
  day: string;
}

/**
 * Check changes in order, each on top of the ones before it, against the sets
 * they're about. `sets` comes back with the accepted seats in place.
 */
export function checkPlanChanges(
  changes: PlanChange[],
  sets: AiSet[],
  ctx: AiContext
): { accepted: Checked<PlanChange>[]; refused: string[]; sets: AiSet[] } {
  const people = new Map(ctx.people.map((p) => [p.id, p]));
  const accepted: Checked<PlanChange>[] = [];
  const refused: string[] = [];
  const edits: AiEdit[] = [];

  for (const change of changes) {
    const set = sets.find((s) => s.key === change.key);
    if (!set) {
      refused.push("One of those sets isn't in this schedule.");
      continue;
    }
    const outcome = check(change, {
      set,
      seats: withSeats([set], edits)[0].seats,
      ctx,
      nameOf: (id) => oneLine(people.get(id)?.name ?? "someone"),
      day: dateLabel(new Date(set.startsAt), ctx.timeZone ?? APP_TZ),
    });
    if (!outcome) continue;
    if ("refused" in outcome) {
      refused.push(outcome.refused);
      continue;
    }
    accepted.push(outcome);
    if (change.do === "plan.seat") edits.push(change);
  }

  // Judged all together, since a swap is two changes that only make sense as a
  // pair. A break is pinned on the changes to that set.
  const after = withSeats(sets, edits);
  if (edits.length > 0) {
    const before = requiredBreaks(sets, ctx);
    const broken = requiredBreaks(after, ctx);
    for (const s of accepted) {
      if (s.change.do !== "plan.seat") continue;
      const was = before.get(s.change.key);
      const isNew = [...(broken.get(s.change.key) ?? [])].some((why) => !was?.has(why));
      if (isNew) s.warning = [s.warning, "breaks a required rule"].filter(Boolean).join(", ");
    }
  }
  return { accepted, refused: [...new Set(refused)], sets: after };
}

/** One change. Null when it wouldn't change anything. */
function check(change: PlanChange, desk: Desk): Outcome | null {
  if (change.do === "plan.lead") return checkLead(change, desk);
  if (change.do === "plan.lock") return checkLock(change, desk);
  return checkSeat(change, desk);
}

function checkLead(change: Of<"plan.lead">, { seats, ctx, nameOf, day }: Desk): Outcome {
  const roster = seats.map((a) => ({
    userId: a.userId,
    role: a.role,
    isMD: ctx.people.find((p) => p.id === a.userId)?.isMD ?? false,
  }));
  const who = nameOf(change.userId);
  if (!eligibleMDIds(roster).includes(change.userId)) {
    return { refused: `${day}: ${who} can't lead that set.` };
  }
  return { label: `${day}: ${who} leads`, change };
}

function checkLock(change: Of<"plan.lock">, { set, seats, ctx, nameOf, day }: Desk): Outcome {
  const verb = change.locked ? "lock" : "unlock";
  if (!change.userId || !change.role) {
    return { label: `${day}: ${verb} everyone`, change: { ...change, role: null, userId: null } };
  }
  const where = `${day} · ${roleLabel(change.role, catalogOf(set, ctx))}`;
  if (!seats.some((a) => a.userId === change.userId && a.role === change.role)) {
    return { refused: `${where}: ${nameOf(change.userId)} isn't in that seat.` };
  }
  return { label: `${where}: ${verb} ${nameOf(change.userId)}`, change };
}

function checkSeat(change: Of<"plan.seat">, desk: Desk): Outcome | null {
  const { set, seats, ctx, nameOf, day } = desk;
  const { role, outUserId, inUserId } = change;
  if (outUserId === inUserId) return null;
  const catalog = catalogOf(set, ctx);
  if (!slottedRoles(catalog).some((r) => r.key === role)) {
    return { refused: `${day}: that team doesn't use that role.` };
  }
  const where = `${day} · ${roleLabel(role, catalog)}`;
  const inRole = seats.filter((a) => a.role === role);
  const leaving = inRole.find((a) => a.userId === outUserId);
  if (outUserId && !leaving) {
    return { refused: `${where}: ${nameOf(outUserId)} isn't in that seat.` };
  }
  const slots = resolveTeamCapacities(catalog, set.slotCapacities ?? null)[role] ?? 0;
  if (!outUserId && inRole.length >= slots) {
    return { refused: `${where}: there's no open slot for ${nameOf(inUserId ?? "")}.` };
  }

  const warnings: string[] = [];
  if (leaving?.locked) warnings.push(`${nameOf(leaving.userId)} is locked in`);
  if (inUserId) {
    const person = ctx.people.find((p) => p.id === inUserId);
    if (!person || !rolesOf(person, set.teamId).includes(role)) {
      return { refused: `${where}: ${nameOf(inUserId)} doesn't play that here.` };
    }
    const elsewhere = [...seats, ...(set.guestSeats ?? [])].filter((a) => a.userId === inUserId);
    if (elsewhere.some((a) => a.role === role)) {
      return { refused: `${where}: ${nameOf(inUserId)} is already in that role.` };
    }
    if (!freeFor(inUserId, set, ctx)) warnings.push(`${nameOf(inUserId)} isn't free`);
    if (elsewhere.length > 0) {
      const also = elsewhere.map((a) => roleLabel(a.role, catalog));
      warnings.push(`${nameOf(inUserId)} is also on ${listOf(also)}`);
    }
  }
  let what = `add ${nameOf(inUserId ?? "")}`;
  if (outUserId && inUserId) what = `${nameOf(inUserId)} instead of ${nameOf(outUserId)}`;
  else if (outUserId) what = `take out ${nameOf(outUserId)}`;
  return {
    label: `${where}: ${what}`,
    ...(warnings.length > 0 && { warning: warnings.join(", ") }),
    change,
  };
}

/**
 * Lay accepted changes over the plan as it is NOW, which may have been edited
 * since they were suggested. `applied` says, for each change in order, whether
 * it took: one whose seat has moved on since is skipped.
 */
export function applyPlanChanges(
  sets: StagedSet[],
  changes: PlanChange[],
  keyOf: (set: StagedSet) => string
): { sets: StagedSet[]; applied: boolean[] } {
  const next = [...sets];
  const applied = changes.map((change) => {
    const at = next.findIndex((s) => keyOf(s) === change.key);
    const changed = at === -1 ? null : applyOne(next[at], change);
    if (changed) next[at] = changed;
    return changed !== null;
  });
  return { sets: next, applied };
}

/** One set with one change made, or null when its seat has moved on. */
function applyOne(set: StagedSet, change: PlanChange): StagedSet | null {
  const seats = set.assignments ?? [];
  if (change.do === "plan.lead") return { ...set, mdUserId: change.userId };
  if (change.do === "plan.lock") {
    return {
      ...set,
      assignments: seats.map((x) => {
        if (change.userId && !(x.userId === change.userId && x.role === change.role)) return x;
        const { locked: _was, ...seat } = x;
        return change.locked ? { ...seat, locked: true } : seat;
      }),
    };
  }
  const { role, outUserId, inUserId } = change;
  const inSeat = (userId: string) =>
    seats.findIndex((x) => x.userId === userId && x.role === role);
  const from = outUserId ? inSeat(outUserId) : -1;
  if (outUserId && from === -1) return null;
  if (inUserId && inSeat(inUserId) !== -1) return null;

  const assignments = [...seats];
  if (!inUserId) assignments.splice(from, 1);
  else {
    // Locked, like anyone picked by hand. The row id stays with the seat, so
    // saving a preview updates it instead of deleting and re-adding.
    const seat = { userId: inUserId, role, locked: true };
    if (from === -1) assignments.push(seat);
    else assignments[from] = { assignmentId: seats[from].assignmentId, ...seat };
  }
  return { ...set, assignments };
}
