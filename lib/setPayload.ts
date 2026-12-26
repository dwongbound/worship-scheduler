// The one shape a set goes over the wire in.
//
// GET /api/sets (a window of them) and GET /api/sets/[id] (one, for a ?set=
// deep link) must return the SAME object — the calendar's detail modal doesn't
// care which one it came from — so the read lives here rather than being written
// out twice.
//
// Server-only (prisma).
import { pendingOwners, type HandoffSeat, type PendingOwner } from "./pendingHandoff";
import type { Prisma } from "./generated/prisma/client";
import { prisma } from "./prisma";
import { TEAM_ROLE_FIELDS } from "./teamRoleStore";

const SET_INCLUDE = {
  org: { select: { id: true, name: true } },
  assignments: true,
  // Teams lending people to this set (see lib/guestTeams.ts).
  guestTeams: { select: { id: true, teamId: true, roles: true } },
  songs: { orderBy: { order: "asc" } },
  // This set's practices. They ride along with the set because that is the
  // only place they are ever shown — a practice is deliberately absent from
  // the app calendar, and the set detail modal is its one home. Cheap: a
  // handful of rows per set, and the free/busy answer is a separate request
  // made only when one is clicked.
  practices: {
    select: { id: true, startsAt: true, endsAt: true },
    orderBy: { startsAt: "asc" },
  },
} as const satisfies Prisma.SetInclude;

/**
 * Every set matching `where`, soonest first, as it goes over the wire.
 *
 * The teams and the people are read BESIDE the sets, not nested inside them:
 * prisma loads each level of an include after the one above it, and a season of
 * sets names the same few teams and people over and over.
 */
export async function loadSets(where: Prisma.SetWhereInput) {
  const [sets, teams, people] = await Promise.all([
    prisma.set.findMany({
      where,
      orderBy: { startsAt: "asc" },
      include: SET_INCLUDE,
    }),
    // The sets' own teams and their guests', each with its role catalog: the
    // roster, capacity editor and auto-fill all read a seat's role from ITS
    // team, never a fixed list.
    prisma.team.findMany({
      where: {
        OR: [{ sets: { some: where } }, { guestOnSets: { some: { set: where } } }],
      },
      select: {
        id: true,
        name: true,
        roles: { select: TEAM_ROLE_FIELDS, orderBy: { order: "asc" } },
      },
    }),
    prisma.user.findMany({
      where: { assignments: { some: { set: where } } },
      select: { id: true, name: true, isMD: true },
    }),
  ]);
  const teamById = new Map(teams.map((t) => [t.id, t]));
  const personById = new Map(people.map((p) => [p.id, p]));

  // A row added between those reads can name someone the others missed; the
  // next refresh has it whole, so it is left out rather than sent half-made.
  return withPendingOwners(
    sets.map((set) => ({
      ...set,
      team: (set.teamId && teamById.get(set.teamId)) || null,
      assignments: set.assignments.flatMap((a) => {
        const user = personById.get(a.userId);
        return user ? [{ ...a, user }] : [];
      }),
      guestTeams: set.guestTeams.flatMap((g) => {
        const team = teamById.get(g.teamId);
        return team ? [{ ...g, team }] : [];
      }),
    }))
  );
}

/**
 * Stamp each seat with the person it still belongs to while a cover/swap on it
 * waits for approval (null on a settled seat). One lookup for the whole batch —
 * see lib/pendingHandoff.ts for why the taker isn't the whole story.
 */
async function withPendingOwners<
  A extends HandoffSeat,
  S extends { assignments: A[] },
>(
  sets: S[]
): Promise<
  (Omit<S, "assignments"> & {
    assignments: (A & { pendingFromUser: PendingOwner | null })[];
  })[]
> {
  const owners = await pendingOwners(sets.flatMap((s) => s.assignments));
  return sets.map((s) => ({
    ...s,
    assignments: s.assignments.map((a) => ({
      ...a,
      pendingFromUser: owners.get(a.id) ?? null,
    })),
  }));
}
