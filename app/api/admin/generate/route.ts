// POST /api/admin/generate — the "Generate New Schedule" button (admin only).
// Body: either { weeks?: number } (default 12 ≈ 3 months) OR
//       { startDate: "YYYY-MM-DD", endDate: "YYYY-MM-DD" } for an explicit
//       window. The date range wins when both dates are supplied.
//       { templateIds?: string[] } narrows which recurring sets are expanded
//       (omitted/empty = all of them), so an admin can schedule just the
//       Sunday services without touching midweek prayer.
//       { ai?: true } lets Claude improve on the rotation fill afterwards
//       (lib/aiScheduleRun.ts); the plan then carries `ai` — what it weighed,
//       or why it fell back to the ordinary fill.
//
// This is a DRY RUN: it computes a proposed schedule and returns it as a
// StagedPlan WITHOUT writing anything. The admin reviews/tweaks the plan in
// the UI, then commits it via POST /api/admin/generate/apply (the only step
// that persists — and, later, sends emails/Slack). Keeping generate side-
// effect-free means bailing out of the review leaves the DB untouched.
//
// It mirrors what apply will do:
//   1. Expand every SetTemplate into concrete occurrences for the next N
//      weeks (deduped by start time; the first template wins a shared slot).
//   2. Skip occurrences whose Set already exists AND already has a team —
//      never restage or clobber a staffed set. Existing-but-empty sets are
//      staged for filling; brand-new occurrences are staged for creation.
//   3. Run the pure scheduling algorithm (lib/scheduler.ts) over the staged
//      sets and attach its proposals as each set's roster.
import { NextRequest, NextResponse } from "next/server";
import { requireOrgAdmin } from "@/lib/org";
import { prisma } from "@/lib/prisma";
import { schedulableRolesByTeam } from "@/lib/roster";
import { buildSchedule, teamKey } from "@/lib/scheduler";
import { getTeamCatalogs } from "@/lib/teamRoleStore";
import { loadOrgRules, ruleContext } from "@/lib/schedulingRuleStore";
import { defaultMDId } from "@/lib/md";
import { runAiSchedule } from "@/lib/aiScheduleRun";
import type { AiPlanInfo } from "@/lib/aiSchedule";
import type { SlotCapacityMap } from "@/lib/constants";
import { occurrencesInRange, parseLocalDate, upcomingOccurrences } from "@/lib/dates";
import type { StagedPlan, StagedSet } from "@/lib/types";

const MS_PER_DAY = 24 * 60 * 60 * 1000;

// "Generate with AI" waits on a Claude call, which for a three-month plan can
// take a minute or two — well past the default function limit.
export const maxDuration = 300;

export async function POST(req: NextRequest) {
  const admin = await requireOrgAdmin(req);
  if (!admin) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  const body = await req.json().catch(() => ({}));

  // Three modes: N weeks ahead, an explicit [startDate, endDate] window, or the
  // range of a named availability request (so you can schedule exactly the span
  // you asked the team about). A requestId resolves to its stored dates.
  let rangeStart = parseLocalDate(body.startDate);
  let rangeEnd = parseLocalDate(body.endDate);

  if (!rangeStart && !rangeEnd && typeof body.requestId === "string") {
    const request = await prisma.availabilityRequest.findUnique({
      where: { id: body.requestId },
    });
    if (request && request.orgId !== admin.orgId) {
      return NextResponse.json(
        { error: "Availability request not found" },
        { status: 404 }
      );
    }
    if (!request) {
      return NextResponse.json(
        { error: "Availability request not found" },
        { status: 404 }
      );
    }
    // Stored at local midnight — use directly (same convention as the range).
    rangeStart = request.startDate;
    rangeEnd = request.endDate;
  }

  const useRange = !!rangeStart && !!rangeEnd;

  if ((body.startDate || body.endDate) && !useRange) {
    return NextResponse.json({ error: "Invalid date range" }, { status: 400 });
  }
  if (rangeStart && rangeEnd && rangeStart > rangeEnd) {
    return NextResponse.json(
      { error: "Start date must be on or before end date" },
      { status: 400 }
    );
  }

  const weeks = Math.min(Math.max(Number(body.weeks) || 12, 1), 26);

  // Which recurring sets to expand. An absent or empty list means all of them
  // — the long-standing behaviour, and what the modal sends when every box is
  // ticked. Ids are matched against this org's templates, so a foreign id
  // simply selects nothing rather than reaching across orgs.
  const templateIds: string[] | null = Array.isArray(body.templateIds)
    ? body.templateIds.filter((id: unknown) => typeof id === "string")
    : null;
  const templateFilter =
    templateIds && templateIds.length > 0 ? { id: { in: templateIds } } : {};

  // The scheduling window. Range mode covers whole days (start-of-day →
  // end-of-day); weeks mode runs from now for N weeks.
  const now = new Date();
  const windowStart = useRange ? rangeStart! : now;
  const windowEnd = useRange
    ? new Date(rangeEnd!.getTime() + MS_PER_DAY - 1) // inclusive end-of-day
    : new Date(now.getTime() + weeks * 7 * MS_PER_DAY);

  // ── Gather everything the scheduler needs (all reads, no writes) ──────
  // Bookings within a week of the window feed the spacing rule, so staged
  // sets also steer away from people already serving just before/after it.
  const spacingStart = new Date(windowStart.getTime() - 8 * MS_PER_DAY);
  const spacingEnd = new Date(windowEnd.getTime() + 8 * MS_PER_DAY);
  const [templates, users, rules, existingSets, lastLedSets, existing, booked] =
    await Promise.all([
    prisma.setTemplate.findMany({
      where: { orgId: admin.orgId, ...templateFilter },
    }),
    // The candidate pool = this org's members. A null-teamId set draws from
    // this whole pool, which is exactly "open to everyone in the org".
    prisma.user.findMany({
      where: { memberships: { some: { orgId: admin.orgId } } },
      select: {
        id: true,
        isMD: true,
        // Per-team roles drive eligibility now (a person may play different
        // roles on different teams). Only this org's teams matter here;
        // schedulableRolesByTeam then drops the memberships they're marked
        // inactive on, so the fill never proposes them for those teams.
        teamMembers: {
          where: { team: { orgId: admin.orgId } },
          select: { teamId: true, roles: true, active: true },
        },
      },
    }),
    // Deliberately unscoped: busy blocks are global to the person, so a block
    // entered for another org's request still applies here.
    prisma.unavailability.findMany(),
    // Sets already in the window + how many people are on each, so we know
    // which occurrences to skip (staffed) vs. fill (empty). We match on BOTH
    // start time AND label, so a "block that already exists with the same name
    // at that time" is recognized (and never recreated); a differently-named
    // set at the same time is treated as a separate event.
    prisma.set.findMany({
      where: { orgId: admin.orgId, startsAt: { gte: windowStart, lte: windowEnd } },
      select: {
        id: true,
        startsAt: true,
        label: true,
        _count: { select: { assignments: true } },
      },
    }),
    // The most recent LED set before this window, per team — the seed for the
    // "don't lead two running" rotation below. Without it the first set of a
    // plan can hand the job straight back to whoever led the week before it,
    // which is the one boundary the in-plan chaining can't see. Ordered
    // ascending so a later row overwrites an earlier one and the map ends up
    // holding each team's LAST set.
    prisma.set.findMany({
      where: {
        orgId: admin.orgId,
        startsAt: { lt: windowStart },
        mdUserId: { not: null },
      },
      orderBy: { startsAt: "asc" },
      select: { teamId: true, mdUserId: true },
    }),
    // Existing upcoming load per user, so the proposal stays balanced — and
    // the same rows split by team, which feeds the per-team tiebreak. One
    // findMany rather than two groupBys: prisma can't group by a field on the
    // related Set, so the team split has to be tallied here anyway.
    // Deliberately cross-org: someone slammed in another org shouldn't also
    // be first pick here (mirrors how busy blocks span orgs).
    prisma.assignment.findMany({
      where: { set: { startsAt: { gte: now } } },
      select: { userId: true, set: { select: { teamId: true } } },
    }),
    // Who's already booked near the window (see spacingStart/End above) —
    // also cross-org, so the spacing rule sees ALL of a person's bookings.
    prisma.assignment.findMany({
      where: { set: { startsAt: { gte: spacingStart, lte: spacingEnd } } },
      select: {
        userId: true,
        setId: true,
        set: { select: { startsAt: true, teamId: true } },
      },
    }),
  ]);

  // Key existing sets by "startTime|label" so the match is name-and-time exact.
  // The value is the set's current team size (0 = exists but empty).
  const existingKey = (startsAt: Date, label: string | null) =>
    `${startsAt.getTime()}|${label ?? ""}`;
  const existingByKey = new Map(
    existingSets.map((s) => [existingKey(s.startsAt, s.label), s._count.assignments])
  );
  // The same match → the row's id, for rules that name a specific set.
  const existingIdByKey = new Map(
    existingSets.map((s) => [existingKey(s.startsAt, s.label), s.id])
  );
  const existingCounts = new Map<string, number>();
  const existingTeamCounts = new Map<string, number>();
  for (const a of existing) {
    existingCounts.set(a.userId, (existingCounts.get(a.userId) ?? 0) + 1);
    const key = teamKey(a.userId, a.set.teamId);
    existingTeamCounts.set(key, (existingTeamCounts.get(key) ?? 0) + 1);
  }

  // ── 1–2. Templates → the set occurrences worth staging ────────────────
  // Keyed by start time so two templates can't stage the same slot twice.
  const staged = new Map<
    number,
    {
      startsAt: Date;
      label: string | null;
      durationMinutes: number;
      capacities: SlotCapacityMap | null;
      requiresMD: boolean;
      groupChatLeadDays: number | null;
      teamId: string | null;
      templateId: string;
      existing: boolean;
      setId: string | null;
    }
  >();
  let skipped = 0;

  for (const template of templates) {
    const occurrences = useRange
      ? occurrencesInRange(
          template.dayOfWeek,
          template.startMinute,
          windowStart,
          windowEnd
        )
      : upcomingOccurrences(
          template.dayOfWeek,
          template.startMinute,
          weeks,
          now
        );
    for (const startsAt of occurrences) {
      const key = startsAt.getTime();
      if (staged.has(key)) continue; // first template wins this time slot

      // Does a set with THIS name already exist at THIS time?
      const matchKey = existingKey(startsAt, template.label);
      const teamSize = existingByKey.get(matchKey);
      if (teamSize !== undefined && teamSize > 0) {
        skipped++; // already exists AND staffed — leave it alone
        continue;
      }

      staged.set(key, {
        startsAt,
        label: template.label,
        durationMinutes: template.durationMinutes,
        capacities: template.slotCapacities as SlotCapacityMap | null,
        requiresMD: template.requiresMD,
        groupChatLeadDays: template.groupChatLeadDays,
        teamId: template.teamId,
        // Which recurring set this came from, so the review modal can tint the
        // occurrences of one set type together.
        templateId: template.id,
        existing: existingByKey.has(matchKey),
        setId: existingIdByKey.get(matchKey) ?? null,
      });
    }
  }

  // ── 3. Run the scheduler over the staged sets ─────────────────────────
  // Use each set's ISO start time as its scheduler id so we can map the flat
  // list of proposals back onto the right set.
  const stagedList = [...staged.values()];
  // Each staged set is filled against ITS team's role catalog — one plan can
  // span teams whose rosters look nothing alike.
  const catalogs = await getTeamCatalogs(stagedList.map((s) => s.teamId));
  // The org's scheduling rules, and what they need from outside the plan: the
  // real sets around it (a Saturday already staffed is Sunday's SAME_PLAYER
  // partner) and a month either side of bookings for the LIMIT counts.
  const schedulingRules = await loadOrgRules(admin.orgId);
  const { fixedSets, periodBookings } = schedulingRules.some((r) => r.enabled)
    ? await ruleContext(admin.orgId, schedulingRules, windowStart, windowEnd)
    : { fixedSets: [], periodBookings: [] };
  const proposals = buildSchedule(
    stagedList.map((s) => ({
      id: s.startsAt.toISOString(),
      startsAt: s.startsAt,
      durationMinutes: s.durationMinutes,
      roles: s.teamId ? catalogs.get(s.teamId) : null,
      capacities: s.capacities,
      requiresMD: s.requiresMD,
      teamId: s.teamId,
      templateId: s.templateId,
      setId: s.setId,
    })),
    users.map((u) => ({
      id: u.id,
      isMD: u.isMD,
      rolesByTeam: schedulableRolesByTeam(u.teamMembers),
    })),
    rules,
    existingCounts,
    booked.map((b) => ({
      userId: b.userId,
      startsAt: b.set.startsAt,
      teamId: b.set.teamId,
    })),
    existingTeamCounts,
    { schedulingRules, fixedSets, periodBookings }
  );

  let rosters = new Map<string, StagedSet["assignments"]>();
  for (const p of proposals) {
    const roster = rosters.get(p.setId) ?? [];
    roster.push({ userId: p.userId, role: p.role });
    rosters.set(p.setId, roster);
  }

  // ── 3b. Optionally, let the AI improve on that (lib/aiScheduleRun.ts) ──
  // The rotation fill above is the baseline: the AI chooses among the same
  // free, eligible people, anything it breaks a required rule with goes back
  // to the baseline, and any failure leaves the baseline as it was. So the
  // MD pass below runs on whichever rosters won, exactly as before.
  let ai: AiPlanInfo | undefined;
  if (body.ai === true) {
    const result = await runAiSchedule({
      orgId: admin.orgId,
      sets: stagedList.map((s) => ({
        key: s.startsAt.toISOString(),
        startsAt: s.startsAt,
        durationMinutes: s.durationMinutes,
        label: s.label,
        teamId: s.teamId,
        templateId: s.templateId,
        setId: s.setId,
        requiresMD: s.requiresMD,
        capacities: s.capacities,
      })),
      catalogs,
      users,
      unavailability: rules,
      existingCounts,
      existingTeamCounts,
      booked: booked.map((b) => ({
        userId: b.userId,
        startsAt: b.set.startsAt,
        teamId: b.set.teamId,
      })),
      schedulingRules,
      fixedSets,
      periodBookings,
      baseline: rosters,
    });
    rosters = result.rosters;
    ai = result.info;
  }

  // Who's an MD, for deriving each set's designated MD from its roster.
  const isMDById = new Map<string, boolean>(
    users.map((u: { id: string; isMD: boolean }) => [u.id, u.isMD])
  );

  const sets: StagedSet[] = stagedList
    .map((s) => {
      const assignments = rosters.get(s.startsAt.toISOString()) ?? [];
      return {
        startsAt: s.startsAt.toISOString(),
        label: s.label,
        durationMinutes: s.durationMinutes,
        requiresMD: s.requiresMD,
        // Filled in by the chained pass below — it needs the sets in date
        // order, which only happens after the .sort() at the end of this map.
        mdUserId: null,
        slotCapacities: s.capacities,
        groupChatLeadDays: s.groupChatLeadDays,
        teamId: s.teamId,
        templateId: s.templateId,
        existing: s.existing,
        setId: s.setId,
        assignments,
      };
    })
    .sort((a, b) => a.startsAt.localeCompare(b.startsAt));

  // Designate each set's MD in date order, remembering who led the previous set
  // on that TEAM — so nobody leads two in a row. Per team because a different
  // team's director is irrelevant: two teams meeting the same week each rotate
  // on their own. Seeded from the last led set before this window, so the plan's
  // first set doesn't hand the job straight back to whoever led last week.
  //
  // It's a preference, not a rule: the pick stays instrument-first, so a lone
  // electric guitarist simply leads again (see lib/md.ts eligibleMDIds).
  const previousMDSeed = new Map<string, string | null>(
    lastLedSets.map((s: { teamId: string | null; mdUserId: string | null }) => [
      s.teamId ?? "",
      s.mdUserId,
    ])
  );
  // The loop below advances as it goes, so copy the seed rather than mutating
  // it — the plan ships the STARTING state, which is what lets the modal
  // reproduce this run instead of continuing from its end.
  const previousMDByTeam = new Map(previousMDSeed);
  for (const set of sets) {
    if (!set.requiresMD) continue;
    const teamKey = set.teamId ?? "";
    set.mdUserId = defaultMDId(
      set.assignments.map((a) => ({
        userId: a.userId,
        role: a.role,
        isMD: isMDById.get(a.userId) ?? false,
      })),
      previousMDByTeam.get(teamKey) ?? null
    );
    // Only a set that actually got a director advances the rotation; one that
    // couldn't find anyone leaves the previous name standing, so the set after
    // it still avoids them.
    if (set.mdUserId) previousMDByTeam.set(teamKey, set.mdUserId);
  }

  const plan: StagedPlan = {
    sets,
    skipped,
    ...(ai ? { ai } : {}),
    // Hand the review modal the same starting tallies this fill used, so its
    // "Auto schedule all" reproduces this run rather than a from-zero one.
    baseline: {
      counts: Object.fromEntries(existingCounts),
      teamCounts: Object.fromEntries(existingTeamCounts),
      booked: booked.map((b) => ({
        userId: b.userId,
        startsAt: b.set.startsAt.toISOString(),
        teamId: b.set.teamId,
        setId: b.setId,
      })),
      // Seed for the MD rotation, so the modal's re-run starts where this did.
      previousMDByTeam: Object.fromEntries(previousMDSeed),
      // What the scheduling rules read from outside the plan, so the modal's
      // re-run obeys them the same way.
      fixedSets: fixedSets.map((f) => ({ ...f, startsAt: f.startsAt.toISOString() })),
      periodBookings: periodBookings.map((b) => ({
        userId: b.userId,
        startsAt: b.startsAt.toISOString(),
        teamId: b.teamId ?? null,
        setId: b.setId ?? null,
      })),
    },
  };
  return NextResponse.json(plan);
}
