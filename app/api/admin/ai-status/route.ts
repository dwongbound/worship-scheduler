// GET /api/admin/ai-status — can this deployment schedule with AI? (org admin)
// Answers { configured } so the "Generate New Schedule" dialog can offer the
// AI switch, or explain why it's off, without ever seeing the key itself.
import { NextRequest, NextResponse } from "next/server";
import { requireOrgAdmin } from "@/lib/org";
import { aiSchedulingConfigured } from "@/lib/aiScheduleClient";

export async function GET(req: NextRequest) {
  const admin = await requireOrgAdmin(req);
  if (!admin) return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  return NextResponse.json({ configured: aiSchedulingConfigured() });
}
