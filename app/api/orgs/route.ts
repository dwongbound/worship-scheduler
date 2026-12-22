// GET /api/orgs — the current user's org memberships (id, name, isAdmin, and
// the org's look: appIcon, which the navbar shows as its logo, brandColor,
// the site's accent, and the appName + loadingMessage its loading screen shows),
// oldest org first. Also the app's regular touchpoint for syncing env-declared
// orgs into the db (OrgProvider hits this on every page load).
import { NextResponse } from "next/server";
import { getSessionUser, isSuperAdmin } from "@/lib/auth";
import { ensureOrgsSynced, getMyMemberships } from "@/lib/org";
import { orgBranding } from "@/lib/orgBranding";
import { prisma } from "@/lib/prisma";

const LOOK_FIELDS = {
  id: true,
  appIcon: true,
  brandColor: true,
  appName: true,
  loadingMessage: true,
} as const;
const LOOK_FIELDS_WITH_NAME = { ...LOOK_FIELDS, name: true } as const;

// The parts of an org's look the website itself wears: the navbar logo, and
// the name + line its loading screen shows (remembered on the device).
function pickLook(org: Parameters<typeof orgBranding>[0]) {
  const { appIcon, brandColor, appName, loadingMessage } = orgBranding(org);
  return { appIcon, brandColor, appName, loadingMessage };
}

export async function GET() {
  const user = await getSessionUser();
  if (!user) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  await ensureOrgsSynced();

  // Super-admins administer every org, so they see them all (each as admin) —
  // not just the ones they've joined.
  if (isSuperAdmin(user.email)) {
    const orgs = await prisma.org.findMany({
      orderBy: { createdAt: "asc" },
      select: LOOK_FIELDS_WITH_NAME,
    });
    return NextResponse.json(
      orgs.map((o) => ({ id: o.id, name: o.name, isAdmin: true, ...pickLook(o) }))
    );
  }

  const memberships = await getMyMemberships(user.id);
  const looks = await prisma.org.findMany({
    where: { id: { in: memberships.map((m) => m.orgId) } },
    select: LOOK_FIELDS,
  });
  const lookOf = new Map(looks.map((o) => [o.id, pickLook(o)]));
  return NextResponse.json(
    memberships.map((m) => ({
      id: m.orgId,
      name: m.orgName,
      isAdmin: m.isAdmin,
      ...(lookOf.get(m.orgId) ?? pickLook({ appIcon: null, brandColor: null })),
    }))
  );
}
