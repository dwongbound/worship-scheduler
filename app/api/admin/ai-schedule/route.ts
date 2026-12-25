// GET /api/admin/ai-schedule — { ready }: whether an AI key is set, so the
//   buttons only wear the AI mark when pressing them really uses it.
// POST /api/admin/ai-schedule — the AI half of Auto schedule. Body:
//   { sets: AiSet[] }: the draft the rules engine just made (lib/aiSchedule.ts).
// Answers { edits, report }: the seats to change, already checked against
// availability, roles, locks and the required rules, and what the AI weighed
// up. Writes NO roster: the caller lays the edits over its own staged copy, and
// they're saved the way any other edit there is.
//
// Only the draft comes from the browser; the rest is read in lib/aiDraft.ts.
//
// Org admins only (x-org-id, re-checked against the db). 503 when no AI key is
// set, 502 with a readable `error` when the AI couldn't answer.
import { NextRequest, NextResponse } from "next/server";
import { aiConfigured, askAi } from "@/lib/aiClient";
import { draftFrom, loadAiContext } from "@/lib/aiDraft";
import {
  AI_ANSWER_SCHEMA,
  AI_MAX_SETS,
  AI_SYSTEM_PROMPT,
  applyAiAnswer,
  buildAiAsk,
  parseAiAnswer,
} from "@/lib/aiSchedule";
import { requireOrgAdmin } from "@/lib/org";

// The model thinks before it answers; a quarter's plan can take a minute or more.
export const maxDuration = 300;

export async function GET(req: NextRequest) {
  if (!(await requireOrgAdmin(req))) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }
  return NextResponse.json({ ready: aiConfigured() });
}

export async function POST(req: NextRequest) {
  const admin = await requireOrgAdmin(req);
  if (!admin) return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  if (!aiConfigured()) {
    return NextResponse.json({ error: "AI isn't connected yet." }, { status: 503 });
  }

  const body = await req.json().catch(() => null);
  const sets = draftFrom(body?.sets);
  if (!sets) {
    return NextResponse.json(
      { error: `AI can take between 1 and ${AI_MAX_SETS} sets at once.` },
      { status: 400 }
    );
  }

  const orgId = admin.orgId;
  const ctx = await loadAiContext(orgId, sets);
  if (!ctx) {
    return NextResponse.json({ error: "One of those teams isn't in this org." }, { status: 400 });
  }
  const ask = buildAiAsk(sets, ctx);
  const result = await askAi({
    orgId,
    kind: "schedule",
    system: AI_SYSTEM_PROMPT,
    prompt: ask.prompt,
    schema: AI_ANSWER_SCHEMA,
    signal: req.signal,
  });
  if (!result.ok) return NextResponse.json({ error: result.error }, { status: 502 });

  const answer = parseAiAnswer(result.text);
  if (!answer) {
    return NextResponse.json(
      { error: "AI's answer couldn't be read. Try again." },
      { status: 502 }
    );
  }
  return NextResponse.json(applyAiAnswer(answer, ask, sets, ctx));
}
