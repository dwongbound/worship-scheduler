// AI scheduling, the glue: given the plan the generate route has already
// filled the ordinary way, ask Claude for better rosters and return them only
// after they pass the same checks the app holds everyone to. See
// lib/aiSchedule.ts for the trust model; this file is the steps in order.
//
//   1. Describe the plan (sets, slots, each slot's free + eligible people,
//      rules as sentences, AI notes) with short refs instead of ids.
//   2. One Claude call (lib/aiScheduleClient.ts).
//   3. Drop anything in the answer the app wouldn't allow (sanitizeAiRosters).
//   4. Re-run the rotation fill with the AI's seats LOCKED, so a slot it left
//      open is still filled the usual way.
//   5. Any set where that broke a REQUIRED rule goes back to its baseline.
//
// Any failure along the way returns the baseline untouched plus a reason, so
// "Generate with AI" can never leave the admin with less than they'd have had.
import { prisma } from "./prisma";
import {
  ACOUSTIC_GUITAR,
  ACOUSTIC_HOST_ROLES,
  DAY_ABBRS,
  MD_ROLES,
  OVERLAP_ALLOWED_PAIRS,
} from "./constants";
import { shortDateTimeCompact } from "./dates";
import { schedulableRolesByTeam } from "./roster";
import {
  buildSchedule,
  isUserAvailable,
  type ScheduleOptions,
  type SchedulerSet,
  type UnavailabilityRule,
} from "./scheduler";
import {
  canonicalKey,
  defaultRoleRules,
  ruleSentence,
  type RuleNames,
  type SchedulingRule,
} from "./schedulingRules";
import { ruleWarnings, type WarningBooking, type WarningSet } from "./ruleWarnings";
import {
  DEFAULT_TEAM_ROLES,
  resolveTeamCapacities,
  roleLabel,
  slottedRoles,
  type TeamRoleDef,
} from "./teamRoles";
import {
  sanitizeAiRosters,
  setsToRevert,
  type AiConsideration,
  type AiPlanInfo,
  type AiScheduleInput,
  type AiSeat,
} from "./aiSchedule";
import { callAiScheduler } from "./aiScheduleClient";

/** One staged set, as the generate route holds it. */
export interface AiRunSet {
  /** The plan's key for it (ISO start time) — the scheduler id too. */
  key: string;
  startsAt: Date;
  durationMinutes: number;
  label: string | null;
  teamId: string | null;
  templateId: string | null;
  setId: string | null;
  requiresMD: boolean;
  capacities: Record<string, number> | null;
}

export interface AiRunArgs {
  orgId: string;
  sets: AiRunSet[];
  catalogs: Map<string, TeamRoleDef[]>;
  users: {
    id: string;
    isMD: boolean;
    teamMembers: { teamId: string; roles: string[]; active: boolean }[];
  }[];
  unavailability: UnavailabilityRule[];
  existingCounts: Map<string, number>;
  existingTeamCounts: Map<string, number>;
  booked: { userId: string; startsAt: Date; teamId: string | null }[];
  schedulingRules: SchedulingRule[];
  fixedSets: NonNullable<ScheduleOptions["fixedSets"]>;
  periodBookings: NonNullable<ScheduleOptions["periodBookings"]> & WarningBooking[];
  /** set key → the rotation fill's roster. */
  baseline: Map<string, AiSeat[]>;
}

export async function runAiSchedule(
  args: AiRunArgs
): Promise<{ rosters: Map<string, AiSeat[]>; info: AiPlanInfo }> {
  const skip = (reason: string) => ({
    rosters: args.baseline,
    info: { status: "skipped" as const, reason, considerations: [] },
  });
  if (args.sets.length === 0) return skip("There were no sets to schedule.");

  const catalogOf = (s: AiRunSet) =>
    (s.teamId ? args.catalogs.get(s.teamId) : null) ?? DEFAULT_TEAM_ROLES;
  const schedulerSet = (s: AiRunSet): SchedulerSet => ({
    id: s.key,
    startsAt: s.startsAt,
    durationMinutes: s.durationMinutes,
    roles: s.teamId ? args.catalogs.get(s.teamId) : null,
    capacities: s.capacities,
    requiresMD: s.requiresMD,
    teamId: s.teamId,
    templateId: s.templateId,
    setId: s.setId,
  });
  const schedulerUsers = args.users.map((u) => ({
    id: u.id,
    isMD: u.isMD,
    rolesByTeam: schedulableRolesByTeam(u.teamMembers),
  }));

  // ── Names, for the prompt and the rule sentences ───────────────────────
  const [people, teams, templates, namedSets] = await Promise.all([
    prisma.user.findMany({
      where: { id: { in: args.users.map((u) => u.id) } },
      select: { id: true, name: true },
    }),
    prisma.team.findMany({ where: { orgId: args.orgId }, select: { id: true, name: true } }),
    prisma.setTemplate.findMany({
      where: { orgId: args.orgId },
      select: { id: true, label: true, dayOfWeek: true },
    }),
    prisma.set.findMany({
      where: {
        orgId: args.orgId,
        id: {
          in: args.schedulingRules.flatMap((r) =>
            r.params.kind === "SAME_PLAYER" && r.params.scope === "ONCE" ? r.params.setIds : []
          ),
        },
      },
      select: { id: true, label: true, startsAt: true },
    }),
  ]);
  const nameOf = new Map(people.map((p) => [p.id, p.name]));
  const teamName = new Map(teams.map((t) => [t.id, t.name]));
  const allRoles = [...args.catalogs.values()].flat();
  const names: RuleNames = {
    team: (id) => teamName.get(id) ?? "a team",
    user: (id) => nameOf.get(id) ?? "someone",
    role: (key) => roleLabel(key, allRoles),
    template: (id) => {
      const t = templates.find((x) => x.id === id);
      return t ? `${t.label ?? "Set"} (${DAY_ABBRS[t.dayOfWeek]})` : "a recurring set";
    },
    set: (id) => {
      const s = namedSets.find((x) => x.id === id);
      return s ? `${s.label ?? "Set"} ${shortDateTimeCompact(s.startsAt)}` : "a set";
    },
  };

  // ── 1. The plan, with refs ──────────────────────────────────────────────
  const refOf = new Map<string, string>();
  const ref = (userId: string) => {
    let r = refOf.get(userId);
    if (!r) {
      r = `p${refOf.size + 1}`;
      refOf.set(userId, r);
    }
    return r;
  };
  const isMD = new Map(args.users.map((u) => [u.id, u.isMD]));
  const input: AiScheduleInput = {
    people: [],
    rules: { required: [], preferences: [], notes: [] },
    sets: args.sets.map((s, i) => {
      const catalog = catalogOf(s);
      const shape = resolveTeamCapacities(catalog, s.capacities);
      const sched = schedulerSet(s);
      const free = schedulerUsers.filter((u) =>
        isUserAvailable(u.id, sched, args.unavailability)
      );
      const slots = slottedRoles(catalog)
        .filter((r) => (shape[r.key] ?? 0) > 0)
        .map((r) => ({
          role: r.key,
          label: r.label,
          count: shape[r.key],
          candidates: free
            .filter((u) =>
              (s.teamId ? u.rolesByTeam[s.teamId] ?? [] : Object.values(u.rolesByTeam).flat()).includes(r.key)
            )
            .map((u) => ref(u.id)),
        }));
      return {
        ref: `s${i + 1}`,
        key: s.key,
        when: `${DAY_ABBRS[s.startsAt.getDay()]} ${shortDateTimeCompact(s.startsAt)}`,
        label: s.label,
        team: s.teamId ? teamName.get(s.teamId) ?? null : null,
        requiresMD: s.requiresMD,
        slots,
        baseline: (args.baseline.get(s.key) ?? []).map((b) => ({ person: ref(b.userId), role: b.role })),
      };
    }),
  };
  input.people = [...refOf].map(([userId, r]) => ({
    ref: r,
    userId,
    name: nameOf.get(userId) ?? "Unknown",
    isMD: isMD.get(userId) ?? false,
    alreadyBooked: args.existingCounts.get(userId) ?? 0,
  }));
  if (input.people.length === 0) return skip("Nobody on these teams is free for these sets.");

  // Rules as sentences, scoped ones saying so. Disabled rules aren't sent.
  // An org that never opened the rules editor has no role rules stored, yet
  // the app still enforces the built-in ones (who can lead, acoustic only
  // alongside vocals, which roles one person may double) — so those are
  // written out too wherever no stored rule governs the same thing, or the
  // AI would happily break a rule it was never told about.
  const scoped = (r: Pick<SchedulingRule, "params" | "teamId">) =>
    `${ruleSentence(r.params, names)}${r.teamId ? ` (${teamName.get(r.teamId) ?? "one team"} only)` : ""}`;
  const governed = new Set(args.schedulingRules.map((r) => canonicalKey(r.params)));
  const builtIns = defaultRoleRules({
    mdRoles: MD_ROLES,
    hostRoles: { [ACOUSTIC_GUITAR]: ACOUSTIC_HOST_ROLES },
    doublePairs: OVERLAP_ALLOWED_PAIRS,
  }).filter((r) => !governed.has(canonicalKey(r.params)));
  for (const r of builtIns) input.rules.required.push(scoped({ params: r.params, teamId: null }));
  for (const r of args.schedulingRules) {
    if (!r.enabled) continue;
    if (r.tier === "REQUIRED") input.rules.required.push(scoped(r));
    else if (r.tier === "PREFERENCE") input.rules.preferences.push(scoped(r));
    else if (r.tier === "AI") input.rules.notes.push(scoped(r));
  }

  // ── 2. Ask ──────────────────────────────────────────────────────────────
  const call = await callAiScheduler(input);
  if (!call.ok) return skip(call.reason);

  // ── 3. Keep only what the app allows ────────────────────────────────────
  const { rosters: aiRosters, dropped, considerations } = sanitizeAiRosters(call.output, input);

  // ── 4. Fill what the AI left open, the ordinary way ─────────────────────
  const backfill = buildSchedule(
    args.sets.map((s) => ({
      ...schedulerSet(s),
      preAssigned: (aiRosters.get(s.key) ?? []).map((a) => ({ userId: a.userId, role: a.role })),
    })),
    schedulerUsers,
    args.unavailability,
    args.existingCounts,
    args.booked,
    args.existingTeamCounts,
    {
      schedulingRules: args.schedulingRules,
      fixedSets: args.fixedSets,
      periodBookings: args.periodBookings,
    }
  );
  const final = new Map<string, AiSeat[]>();
  for (const s of args.sets) final.set(s.key, [...(aiRosters.get(s.key) ?? [])]);
  let backfilled = 0;
  for (const p of backfill) {
    final.get(p.setId)?.push({ userId: p.userId, role: p.role });
    backfilled++;
  }

  // ── 5. Required rules are the floor ─────────────────────────────────────
  const requiredBySet = (rosters: Map<string, AiSeat[]>) => {
    const warningSets: WarningSet[] = args.sets.map((s) => ({
      key: s.key,
      setId: s.setId,
      startsAt: s.startsAt,
      teamId: s.teamId,
      templateId: s.templateId,
      seats: rosters.get(s.key) ?? [],
    }));
    const { bySeat } = ruleWarnings(warningSets, args.schedulingRules, {
      bookings: args.periodBookings,
    });
    const out = new Map<string, number>();
    for (const [seat, list] of bySeat) {
      if (!list.some((w) => w.tier === "REQUIRED")) continue;
      // seatKey is "setKey|userId|role"; an ISO set key holds no "|".
      const setKey = seat.split("|")[0];
      out.set(setKey, (out.get(setKey) ?? 0) + 1);
    }
    return out;
  };
  const baselineRequired = requiredBySet(args.baseline);
  const reverted = new Set<string>();
  // A revert can move a cross-set rule (a weekly limit, a shared player), so
  // check again after each round; three rounds settles any real plan.
  for (let round = 0; round < 3; round++) {
    const back = setsToRevert(requiredBySet(final), baselineRequired);
    if (back.length === 0) break;
    for (const key of back) {
      final.set(key, [...(args.baseline.get(key) ?? [])]);
      reverted.add(key);
    }
  }

  // ── The plan's own notes, ahead of the AI's ─────────────────────────────
  const notes: AiConsideration[] = [];
  const whenOf = (key: string) => input.sets.find((s) => s.key === key)?.when ?? key;
  if (reverted.size > 0) {
    notes.push({
      kind: "compromise",
      title: "Kept the usual roster on some sets",
      detail: `The AI's picks for ${
        reverted.size <= 4 ? [...reverted].map(whenOf).join(", ") : `${reverted.size} sets`
      } would have broken a required rule, so ${
        reverted.size === 1 ? "that set keeps" : "those sets keep"
      } the ordinary rotation roster instead.`,
    });
  }
  if (dropped > 0) {
    notes.push({
      kind: "note",
      title: "Ignored some suggestions",
      detail: `${dropped} of the AI's picks named someone who isn't free, doesn't play that role, or would overfill it. They were left out.`,
    });
  }
  if (backfilled > 0) {
    notes.push({
      kind: "note",
      title: "Filled the gaps by rotation",
      detail: `${backfilled} slot${backfilled === 1 ? "" : "s"} the AI left open ${
        backfilled === 1 ? "was" : "were"
      } filled by the usual fair rotation.`,
    });
  }

  return {
    rosters: final,
    info: {
      status: "used",
      considerations: [...considerations, ...notes],
      model: call.model,
      usage: call.usage,
    },
  };
}
