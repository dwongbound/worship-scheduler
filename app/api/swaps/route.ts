// GET /api/swaps — open swap requests the current user could take:
// upcoming, someone else's, for an instrument the user plays, within the
// user's orgs (?orgId= narrows to one — the My Schedule org filter), on
// the set's own team (a team-less set is open to the whole org), and not
// already declined by this user (POST /api/swaps/:id/decline).
// Also powers the navbar red dot (it just checks the count, all orgs).
// The rule itself is lib/openCovers.ts, shared with the access key's MCP tool.
import { NextRequest, NextResponse } from "next/server";
import { openCoversFor } from "@/lib/openCovers";
import { getScopedUser } from "@/lib/org";

export async function GET(req: NextRequest) {
  const viewer = await getScopedUser(req.nextUrl.searchParams.get("orgId"));
  if (!viewer) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  const { user, scope } = viewer;

  return NextResponse.json(await openCoversFor(user.id, scope));
}
