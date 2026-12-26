// The open cover requests one person could take: upcoming, someone else's,
// in a role they play on the set's own team (any team's role for a team-less
// set), within the given orgs, and not already declined by them. ONE reading,
// shared by GET /api/swaps (My Schedule, the navbar dot) and the access key's
// get_open_covers tool (lib/agentSnapshot.ts), so Jarvis is never offered a
// cover the app wouldn't show.
import type { Prisma } from "./generated/prisma/client";
import { prisma } from "./prisma";

/**
 * Prisma `where` fragment: the seats someone on `myTeams` could sit in. Roles
 * are per-team, so a set's seat needs its role ON THAT set's team; a team-less
 * set is open to the whole org, so any team's role will do.
 */
export function playableBy(
  myTeams: { teamId: string; roles: string[] }[]
): Prisma.AssignmentWhereInput {
  return {
    OR: [
      ...myTeams.map((m) => ({ role: { in: m.roles }, set: { teamId: m.teamId } })),
      { role: { in: myTeams.flatMap((m) => m.roles) }, set: { teamId: null } },
    ],
  };
}

export async function openCoversFor(userId: string, orgIds: string[]) {
  // Read the caller's per-team roles fresh from the db: an admin can change
  // them at any time.
  const myTeams = await prisma.teamMember.findMany({
    where: { userId },
    select: { teamId: true, roles: true },
  });

  const swaps = await prisma.assignment.findMany({
    where: {
      status: "SWAP_REQUESTED",
      userId: { not: userId },
      ...playableBy(myTeams),
      set: { startsAt: { gte: new Date() }, orgId: { in: orgIds } },
      // Requests I've already said "not me" to. A decline is personal — the
      // slot stays open to everyone else — so it's filtered here rather than
      // by anything on the assignment itself.
      coverDeclines: { none: { userId } },
    },
    include: {
      set: { include: { org: { select: { id: true, name: true } } } },
      user: { select: { id: true, name: true } },
    },
    orderBy: { set: { startsAt: "asc" } },
  });

  // Surface the owner's cover note as `reason` (see ApiSwapRequest).
  return swaps.map((s) => ({ ...s, reason: s.swapReason }));
}
