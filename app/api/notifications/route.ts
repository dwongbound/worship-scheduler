// GET /api/notifications[?orgId=] — every navbar reminder badge in one request:
// the swap dot count, availability status, whether the profile still needs
// roles, and (for the named admin org) its team-less members. Replaces the four
// separate fetches the navbar used to fire in parallel and re-poll.
//
// `orgId` scopes the team-less list to the org the admin tabs are pointed at;
// it's returned only when the caller actually administers that org.
import { NextRequest, NextResponse } from "next/server";
import { loadForSessionUser } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import {
  availabilityStatus,
  swapBadgeCount,
  teamlessMembers,
  approvalsByAdminOrg,
} from "@/lib/notifications";

export async function GET(req: NextRequest) {
  const orgId = req.nextUrl.searchParams.get("orgId");
  const found = await loadForSessionUser((user) =>
    Promise.all([
      swapBadgeCount(user.id),
      availabilityStatus(user.id),
      // Roles are per-team: the "finish your profile" dot lights until the user
      // has picked at least one role on some team.
      prisma.teamMember.findFirst({
        where: { userId: user.id, roles: { isEmpty: false } },
        select: { id: true },
      }),
      orgId ? teamlessIfAdmin(user.id, orgId) : [],
      approvalsByAdminOrg(user.id),
    ])
  );
  if (!found) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  const [swapCount, availability, hasAnyRole, teamless, approvalsByOrg] = found.data;

  return NextResponse.json({
    swapCount,
    availability,
    needsRoles: !hasAnyRole,
    teamless,
    // The named org's pending approvals; 0 for an org I don't administer, which
    // is never in the list.
    approvalCount: (orgId && approvalsByOrg[orgId]) || 0,
    // Every org I administer → its pending approvals: the app's Admin badge
    // and icon count them all (as each push's aps.badge does), and its org
    // picker marks which org they're in.
    approvalsByOrg,
  });
}

/** An org's team-less members, for the people who administer it; else none. */
async function teamlessIfAdmin(userId: string, orgId: string) {
  const membership = await prisma.orgMembership.findUnique({
    where: { userId_orgId: { userId, orgId } },
    select: { isAdmin: true },
  });
  return membership?.isAdmin ? teamlessMembers(orgId) : [];
}
