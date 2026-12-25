// POST /api/assistant — one turn of the AI chat assistant (org admin only).
// Body: AssistantRequestBody (lib/assistant.ts) — the screen, its snapshot, the
// actions it offers, and the conversation. Answers { reply, actions, usage } or
// { error }. It changes nothing itself: proposed actions come back to the
// browser, which runs them only after the admin presses Apply.
import { NextRequest, NextResponse } from "next/server";
import { requireOrgAdmin } from "@/lib/org";
import { aiSchedulingConfigured, callAi } from "@/lib/aiScheduleClient";
import {
  ASSISTANT_SYSTEM_PROMPT,
  assistantBodyError,
  assistantOutputSchema,
  assistantTurn,
  sanitizeAssistantOutput,
  type AssistantRequestBody,
} from "@/lib/assistant";

// A long plan plus thinking can take a while; well under the platform limit.
export const maxDuration = 120;

export async function POST(req: NextRequest) {
  const admin = await requireOrgAdmin(req);
  if (!admin) return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  if (!aiSchedulingConfigured()) {
    return NextResponse.json({ error: "The assistant isn't set up on this server." }, { status: 404 });
  }

  const body = (await req.json().catch(() => null)) as AssistantRequestBody | null;
  const invalid = assistantBodyError(body);
  if (invalid || !body) return NextResponse.json({ error: invalid }, { status: 400 });

  // The screen's data rides on the LATEST message only: earlier turns stay as
  // they were typed, so the conversation's prefix doesn't change turn to turn.
  const messages = body.messages.map((m, i) =>
    i === body.messages.length - 1 ? { role: m.role, content: assistantTurn(body, m.content) } : m
  );

  const result = await callAi(
    {
      system: ASSISTANT_SYSTEM_PROMPT,
      messages,
      schema: assistantOutputSchema(body.actions),
      schemaName: "assistant_reply",
      maxTokens: 16000,
      tooLongHint: "Try asking for less at once.",
    },
    "assistant"
  );
  if (!result.ok) return NextResponse.json({ error: result.reason }, { status: 502 });

  const out = sanitizeAssistantOutput(result.output, body.actions);
  if (!out.reply && out.actions.length === 0) {
    return NextResponse.json({ error: "The AI's answer couldn't be read." }, { status: 502 });
  }
  return NextResponse.json({ ...out, usage: result.usage });
}
