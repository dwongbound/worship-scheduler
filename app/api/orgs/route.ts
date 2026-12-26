// GET /api/orgs — the current user's org memberships (id, name, isAdmin, and
// the org's look: appIcon, which the navbar shows as its logo, brandColor,
// the site's accent, and the appName + loadingMessage its loading screen shows),
// oldest org first. Also the app's regular touchpoint for syncing env-declared
// orgs into the db (OrgProvider hits this on every page load).
import { NextResponse } from "next/server";
import { isSuperAdmin, loadForSessionUser } from "@/lib/auth";
import { ensureOrgsSynced } from "@/lib/org";
import { orgBranding } from "@/lib/orgBranding";
import { prisma } from "@/lib/prisma";

const LOOK_FIELDS = {
  id: true,
  name: true,
  appIcon: true,
  brandColor: true,
  appName: true,
  loadingMessage: true,
} as const;

// The parts of an org's look the website itself wears: the navbar logo, and
// the name + line its loading screen shows (remembered on the device).
function pickLook(org: Parameters<typeof orgBranding>[0]) {
  const { appIcon, brandColor, appName, loadingMessage } = orgBranding(org);
  return { appIcon, brandColor, appName, loadingMessage };
}

export async function GET() {
  const found = await loadForSessionUser(async (user) => {
    // Its write is the env's org list, the same whoever is asking.
    await ensureOrgsSynced();
    // Super-admins administer every org, so they see them all (each as admin) —
    // not just the ones they've joined.
    if (isSuperAdmin(user.email)) {
      const orgs = await prisma.org.findMany({
        orderBy: { createdAt: "asc" },
        select: LOOK_FIELDS,
      });
      return orgs.map((org) => ({ org, isAdmin: true }));
    }
    return prisma.orgMembership.findMany({
      where: { userId: user.id },
      select: { isAdmin: true, org: { select: LOOK_FIELDS } },
      orderBy: { org: { createdAt: "asc" } },
    });
  });
  if (!found) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  return NextResponse.json(
    found.data.map(({ org, isAdmin }) => ({
      id: org.id,
      name: org.name,
      isAdmin,
      ...pickLook(org),
    }))
  );
}
