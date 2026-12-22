// The iPhone app's push registration. POST `{ token, environment, bundleId }`
// after the person allows notifications (and on every sign-in, which keeps
// lastSeenAt fresh); DELETE `{ token }` on sign-out so the phone stops getting
// someone else's notices. A token is one install, so registering it for a new
// person moves the row rather than sharing it.
import { NextResponse } from "next/server";
import { getSessionUser } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { parseDeviceRegistration } from "@/lib/push/message";

export async function POST(req: Request) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const device = parseDeviceRegistration(await req.json().catch(() => null));
  if (!device) return NextResponse.json({ error: "Invalid device" }, { status: 400 });

  const now = new Date();
  await prisma.pushDevice.upsert({
    where: { token: device.token },
    create: { ...device, userId: user.id },
    update: { ...device, userId: user.id, lastSeenAt: now },
  });
  return NextResponse.json({ ok: true });
}

export async function DELETE(req: Request) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const body = await req.json().catch(() => null);
  const token = typeof body?.token === "string" ? body.token.trim().toLowerCase() : "";
  // Only ever this person's own row: a token someone else holds is left alone.
  await prisma.pushDevice.deleteMany({ where: { token, userId: user.id } });
  return NextResponse.json({ ok: true });
}
