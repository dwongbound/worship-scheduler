// My own iPhone push switches, one per notification kind (Account →
// Notifications in the app). GET → `{ prefs }`, PATCH `{ prefs: { KIND: bool } }`
// merges. Unrecorded = on. The org's switches still win (lib/push).
import { NextResponse } from "next/server";
import { getSessionUser } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import {
  mergeNotificationPrefs,
  parseNotificationPrefs,
  validateNotificationPrefs,
} from "@/lib/notificationPrefs";

export async function GET() {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const row = await prisma.user.findUnique({ where: { id: user.id }, select: { pushPrefs: true } });
  return NextResponse.json({ prefs: parseNotificationPrefs(row?.pushPrefs) });
}

export async function PATCH(req: Request) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const body = await req.json().catch(() => null);
  const change = validateNotificationPrefs(body?.prefs);
  if (!change) return NextResponse.json({ error: "Invalid prefs" }, { status: 400 });
  const row = await prisma.user.findUnique({ where: { id: user.id }, select: { pushPrefs: true } });
  const prefs = mergeNotificationPrefs(parseNotificationPrefs(row?.pushPrefs), change);
  await prisma.user.update({ where: { id: user.id }, data: { pushPrefs: prefs } });
  return NextResponse.json({ prefs });
}
