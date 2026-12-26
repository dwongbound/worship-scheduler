// GET /api/assistant — { ready }: whether an AI is set up, for anyone signed in.
//   With none, nothing about the assistant is shown anywhere.
// POST /api/assistant — one message to the assistant. Body: AssistantRequest.
//   Answers with a stream of AssistantEvents, one JSON object per line
//   (lib/assistant/protocol.ts). It looks things up as the caller, moves their
//   screen, and SUGGESTS changes. It never writes one: those are applied by the
//   page, after a yes, through the routes the app's own buttons use.
//
// Any signed-in org member: the web's cookie or the iPhone app's token, never a
// personal access key. What they may see is decided in lib/assistant/session.ts.
// Anything wrong before the answer starts is a plain { error } with a status;
// after that it is an "error" event, since the 200 has already been sent.
import { NextRequest, NextResponse } from "next/server";
import { aiConfigured } from "@/lib/aiClient";
import { aiSettings } from "@/lib/aiProviders";
import type { AssistantEvent } from "@/lib/assistant/protocol";
import { parseRequest } from "@/lib/assistant/request";
import { answer } from "@/lib/assistant/run";
import { openSession } from "@/lib/assistant/session";
import { getSessionUser } from "@/lib/auth";

export const maxDuration = 120;

const refuse = (error: string, status: number) => NextResponse.json({ error }, { status });

export async function GET() {
  if (!(await getSessionUser())) return refuse("Unauthorized", 401);
  return NextResponse.json({ ready: aiConfigured() });
}

export async function POST(req: NextRequest) {
  const asked = parseRequest(await req.json().catch(() => null));

  const encoder = new TextEncoder();
  const lines = new TransformStream<Uint8Array, Uint8Array>();
  const writer = lines.writable.getWriter();
  // A write fails once the reader has gone, which `gone` below already covers.
  const emit = (event: AssistantEvent) =>
    void writer.write(encoder.encode(`${JSON.stringify(event)}\n`)).catch(() => {});

  // Who's asking comes first: a stranger learns nothing, not even what's wrong.
  const session = asked ? await openSession(asked, emit) : null;
  if (!session) {
    return (await getSessionUser()) ? refuse("Type a message first.", 400) : refuse("Unauthorized", 401);
  }
  if ("error" in session) return refuse(session.error, session.status);
  const settings = aiSettings("chat");
  if (!settings) return refuse("AI isn't connected yet.", 503);

  void answer(session, settings, req.signal).finally(() => writer.close().catch(() => {}));
  return new Response(lines.readable, {
    headers: {
      "Content-Type": "application/x-ndjson; charset=utf-8",
      // no-transform and the last one: nothing in between may hold lines back.
      "Cache-Control": "no-store, no-transform",
      "X-Accel-Buffering": "no",
    },
  });
}
