// The server's half of any question about a draft roster: reading the draft out
// of a request body, and everything about it that must come from the db instead.
// Shared by Auto schedule's AI pass and the assistant.
//
// Only the draft comes from the browser. People, roles, availability, bookings
// and rules are read here, so a doctored body can't get anyone seated somewhere
// they couldn't be, or read another org's people.
import { AI_MAX_SETS, type AiContext, type AiSet } from "@/lib/aiSchedule";
import { prisma } from "@/lib/prisma";
import { schedulableRolesByTeam } from "@/lib/roster";
import { ruleNamesFrom } from "@/lib/ruleNames";
import { loadOrgRules, ruleContext, ruleEditorOptions } from "@/lib/schedulingRuleStore";
import { getTeamCatalogs } from "@/lib/teamRoleStore";

const str = (v: unknown): v is string => typeof v === "string" && v.length > 0 && v.length <= 200;

/** Seats from the body, keeping only well-formed ones. */
const seatsFrom = (raw: unknown) =>
  (Array.isArray(raw) ? raw : []).slice(0, 200).flatMap((a) =>
    str(a?.userId) && str(a?.role)
      ? [{ userId: a.userId as string, role: a.role as string, locked: a.locked === true }]
      : []
  );

/** The draft from the body, or null when it isn't one. */
export function draftFrom(raw: unknown): AiSet[] | null {
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > AI_MAX_SETS) return null;
  const sets: AiSet[] = [];
  for (const s of raw) {
    const minutes = Number(s?.durationMinutes);
    if (!str(s?.key) || !str(s.startsAt) || Number.isNaN(Date.parse(s.startsAt))) return null;
    if (!Number.isFinite(minutes) || minutes <= 0) return null;
    const shape = s.slotCapacities;
    sets.push({
      key: s.key,
      setId: str(s.setId) ? s.setId : null,
      startsAt: new Date(s.startsAt).toISOString(),
      durationMinutes: minutes,
      label: str(s.label) ? s.label : null,
      teamId: str(s.teamId) ? s.teamId : null,
      templateId: str(s.templateId) ? s.templateId : null,
      requiresMD: s.requiresMD === true,
      slotCapacities:
        shape && typeof shape === "object" && !Array.isArray(shape)
          ? Object.fromEntries(
              Object.entries(shape as Record<string, unknown>).flatMap(([k, n]) =>
                typeof n === "number" && n >= 0 && n <= 50 ? [[k, n]] : []
              )
            )
          : null,
      seats: seatsFrom(s.seats),
      guestSeats: seatsFrom(s.guestSeats).map(({ userId, role }) => ({ userId, role })),
      editable: s.editable === true,
      mdUserId: str(s.mdUserId) ? s.mdUserId : null,
    });
  }
  return sets;
}

/** The facts behind a draft, or null when it names a team outside this org. */
export async function loadAiContext(orgId: string, sets: AiSet[]): Promise<AiContext | null> {
  const teamIds = [...new Set(sets.flatMap((s) => (s.teamId ? [s.teamId] : [])))];
  const times = sets.map((s) => Date.parse(s.startsAt));
  const [teamsHere, users, rules, options] = await Promise.all([
    prisma.team.count({ where: { orgId, id: { in: teamIds } } }),
    prisma.user.findMany({
      where: { memberships: { some: { orgId } } },
      select: {
        id: true,
        name: true,
        isMD: true,
        teamMembers: {
          where: { team: { orgId } },
          select: { teamId: true, roles: true, active: true },
        },
      },
      orderBy: { name: "asc" },
    }),
    loadOrgRules(orgId),
    ruleEditorOptions(orgId),
  ]);
  if (teamsHere !== teamIds.length) {
    return null;
  }
  const [unavailability, catalogs, around] = await Promise.all([
    // Busy blocks belong to the person, not the org, like everywhere else.
    prisma.unavailability.findMany({ where: { userId: { in: users.map((u) => u.id) } } }),
    getTeamCatalogs(teamIds),
    ruleContext(orgId, rules, new Date(Math.min(...times)), new Date(Math.max(...times))),
  ]);

  return {
    people: users.map((u) => ({
      id: u.id,
      name: u.name,
      isMD: u.isMD,
      rolesByTeam: schedulableRolesByTeam(u.teamMembers),
    })),
    unavailability,
    rules,
    catalogs,
    names: ruleNamesFrom(options),
    bookings: around.periodBookings,
    fixedSets: around.fixedSets,
  };
}
