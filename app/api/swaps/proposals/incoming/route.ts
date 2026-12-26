// GET /api/swaps/proposals/incoming?orgId=  — pending targeted trades awaiting
// MY response (I own the toAssignment). These render in the Covers / Swaps
// area with Accept / Reject, and also power the navbar swap dot.
//   • the set I'd GIVE UP (mine / toAssignment) and the set I'd RECEIVE
//     (theirs / fromAssignment), each with date + role,
//   • who proposed it.
import { NextRequest, NextResponse } from "next/server";
import { getScopedUser } from "@/lib/org";
import { prisma } from "@/lib/prisma";

export async function GET(req: NextRequest) {
  const viewer = await getScopedUser(req.nextUrl.searchParams.get("orgId"));
  if (!viewer) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  const { user, scope } = viewer;

  const setSelect = {
    select: {
      id: true,
      label: true,
      startsAt: true,
      org: { select: { id: true, name: true } },
    },
  } as const;

  const proposals = await prisma.swapProposal.findMany({
    where: {
      status: "PENDING",
      toAssignment: {
        userId: user.id,
        set: { orgId: { in: scope }, startsAt: { gte: new Date() } },
      },
    },
    include: {
      requestedBy: { select: { id: true, name: true } },
      // The slot I'd give up.
      toAssignment: { select: { role: true, set: setSelect } },
      // The slot I'd receive.
      fromAssignment: { select: { role: true, set: setSelect } },
    },
    orderBy: { createdAt: "desc" },
  });

  const items = proposals.map((p) => ({
    id: p.id,
    role: p.toAssignment.role,
    requestedBy: p.requestedBy,
    reason: p.reason, // the proposer's optional note
    giveUp: p.toAssignment.set, // my current set
    receive: p.fromAssignment.set, // their set I'd take
  }));

  return NextResponse.json(items);
}
