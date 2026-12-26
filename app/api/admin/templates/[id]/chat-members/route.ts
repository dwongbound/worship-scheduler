// PUT /api/admin/templates/:id/chat-members — org admin only (org derived from
// the template). Replaces ONE recurring set's extra group-chat people and
// touches nothing else on it. The weekly set time form saves the same list
// through the template PATCH; this route is for a caller that edits only the
// list (the iOS app's Admin → Group chats), since that PATCH takes the whole
// template and an omitted slotCapacities there resets the team shape.
import { NextRequest, NextResponse } from "next/server";
import { requireOrgAdminFor } from "@/lib/org";
import { prisma } from "@/lib/prisma";
import { parseChatMemberIds } from "@/lib/groupChatMembers";
import { allInOrg } from "../../orgMembers";

export async function PUT(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;
  const existing = await prisma.setTemplate.findUnique({
    where: { id },
    select: { orgId: true },
  });
  if (!existing) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }
  if (!(await requireOrgAdminFor(existing.orgId))) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  const body = await req.json().catch(() => null);
  const userIds = parseChatMemberIds(body?.chatMemberIds);
  if (userIds === null || !(await allInOrg(userIds, existing.orgId))) {
    return NextResponse.json({ error: "Invalid group chat people" }, { status: 400 });
  }

  // Delete-then-create in one update, so a save can't leave old rows behind.
  await prisma.setTemplate.update({
    where: { id },
    data: { chatMembers: { deleteMany: {}, create: userIds.map((userId) => ({ userId })) } },
  });
  return NextResponse.json({ chatMemberIds: userIds });
}
