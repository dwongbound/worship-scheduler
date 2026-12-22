// Data behind the navbar's reminder dots + banners. Each helper is the core of
// the single-purpose endpoint it was split out of, so GET /api/notifications
// can compute every badge in ONE round trip instead of the client firing four
// parallel requests (and re-firing them on a 60s poll). The individual routes
// still exist for their other callers and now share this same logic.
import { appBadgeCount } from "./appBadge";
import { prisma } from "./prisma";
import { targetsUser } from "./availabilityTargets";
import { getMyOrgIds, resolveOrgScope } from "./org";

// Open cover requests the user could take + targeted trades awaiting their
// response, across all their orgs — the total behind the swap dot. Only the
// count is needed here, so we COUNT rather than fetch the rows (cf. GET
// /api/swaps and /api/swaps/proposals/incoming, which return the full lists for
// the Set Manager UI; the WHERE clauses here mirror theirs).
export async function swapBadgeCount(userId: string): Promise<number> {
  const scope = await resolveOrgScope(userId, null); // all my orgs
  const now = new Date();

  // Roles are per-team, so cover eligibility (plays the role on the set's team,
  // or any team for a team-less set) can't be a single count query — fetch the
  // caller's per-team roles and the candidate rows, then count matches in JS.
  const myTeams = await prisma.teamMember.findMany({
    where: { userId },
    select: { teamId: true, roles: true },
  });
  const rolesByTeam = new Map(myTeams.map((m) => [m.teamId, m.roles]));
  const anyRole = new Set(myTeams.flatMap((m) => m.roles));

  const [coverCandidates, incoming] = await Promise.all([
    prisma.assignment.findMany({
      where: {
        status: "SWAP_REQUESTED",
        userId: { not: userId },
        set: { startsAt: { gte: now }, orgId: { in: scope } },
      },
      select: { role: true, set: { select: { teamId: true } } },
    }),
    prisma.swapProposal.count({
      where: {
        status: "PENDING",
        toAssignment: {
          userId,
          set: { orgId: { in: scope }, startsAt: { gte: now } },
        },
      },
    }),
  ]);

  const covers = coverCandidates.filter((a) =>
    a.set.teamId
      ? rolesByTeam.get(a.set.teamId)?.includes(a.role) ?? false
      : anyRole.has(a.role)
  ).length;
  return covers + incoming;
}

// Each of my orgs' active (most recent) availability request that TARGETS me +
// whether I still owe it a response. Drives the Availabilities dot + reminder
// banner (the dot lights if ANY org has an unanswered active request).
// Requests aimed at teams I'm not on are invisible to me (lib/availabilityTargets).
export async function availabilityStatus(userId: string) {
  const orgIds = await getMyOrgIds(userId);

  // The most recent request per org (small N — one query per org is fine),
  // joined with my response for it.
  const items = (
    await Promise.all(
      orgIds.map(async (orgId) => {
        const request = await prisma.availabilityRequest.findFirst({
          where: { orgId, ...targetsUser(userId) },
          orderBy: { createdAt: "desc" },
          include: { org: { select: { id: true, name: true } } },
        });
        if (!request) return null;
        const response = await prisma.availabilityResponse.findUnique({
          where: { userId_requestId: { userId, requestId: request.id } },
          select: { completedAt: true },
        });
        return { request, needsResponse: !response?.completedAt };
      })
    )
  ).filter((item) => item !== null);

  return {
    items,
    needsResponse: items.some((i) => i.needsResponse),
  };
}

// How many cover-takes + targeted swaps in this org are awaiting an admin's
// approval — the Approvals tab's reminder dot (admins only; the caller checks
// admin rights). Mirrors the two lists GET /api/admin/approvals returns.
export async function pendingApprovalCount(orgId: string): Promise<number> {
  return pendingApprovalCountIn([orgId]);
}

// The same count across several orgs at once (the home-screen badge counts
// every org the person administers).
async function pendingApprovalCountIn(orgIds: string[]): Promise<number> {
  if (orgIds.length === 0) return 0;
  const [swaps, covers] = await Promise.all([
    prisma.swapProposal.count({
      where: {
        status: "PENDING_APPROVAL",
        toAssignment: { set: { orgId: { in: orgIds } } },
      },
    }),
    prisma.assignment.count({
      where: {
        status: "PENDING_APPROVAL",
        pendingCoverFromUserId: { not: null },
        set: { orgId: { in: orgIds } },
      },
    }),
  ]);
  return swaps + covers;
}

// The org's members who aren't on any team in THAT org yet — the Team tab's
// reminder dot + banner (admins only; the caller checks admin rights). Roles are
// per-team now, so anyone off every team in this org can't be scheduled at all;
// the banner nudges the admin to add them to a team (where they/the admin then
// pick roles). Team membership is per-org, so `none` is filtered to this org.
export async function teamlessMembers(
  orgId: string
): Promise<{ id: string; name: string; username: string }[]> {
  return prisma.user.findMany({
    where: {
      memberships: { some: { orgId } },
      teamMembers: { none: { team: { orgId } } },
    },
    select: { id: true, name: true, username: true },
    orderBy: { name: "asc" },
  });
}

// Pending approvals in each org this person administers, keyed by org id
// (orgs with none included as 0). One count per org; admins hold few orgs.
export async function approvalsByAdminOrg(userId: string): Promise<Record<string, number>> {
  const orgIds = await adminOrgIdsOf(userId);
  const counts = await Promise.all(orgIds.map((id) => pendingApprovalCount(id)));
  return Object.fromEntries(orgIds.map((id, i) => [id, counts[i]]));
}

async function adminOrgIdsOf(userId: string): Promise<string[]> {
  return (
    await prisma.orgMembership.findMany({ where: { userId, isAdmin: true }, select: { orgId: true } })
  ).map((m) => m.orgId);
}

// The home-screen icon's number for one person — the shared rule in
// lib/appBadge.ts, with every org they administer counted. Sent as aps.badge
// on each push, so the icon is right while the app is closed.
export async function appBadgeFor(userId: string): Promise<number> {
  const adminOrgIds = await adminOrgIdsOf(userId);
  const [swapCount, availability, approvalCount] = await Promise.all([
    swapBadgeCount(userId),
    availabilityStatus(userId),
    pendingApprovalCountIn(adminOrgIds),
  ]);
  return appBadgeCount({
    swapCount,
    availabilityOwed: availability.items.filter((i) => i.needsResponse).length,
    approvalCount,
  });
}
