// Answering one message: ask the AI, run the tools it calls, tell it what they
// said, and go round again until it answers in words. Everything the browser
// hears goes through the session's `emit`.
//
// BOUNDED on every side, since each round reads the whole conversation again:
// rounds, words written, what the tools hand back, and the clock. One message
// is one run against the daily caps, however many rounds it takes.
import { aiErrorMessage, claimAiRun, recordAiRun } from "../aiClient";
import { startConversation, type AiToolResult } from "../aiConversation";
import type { AiSettings } from "../aiProviders";
import { situation, systemPrompt } from "./prompt";
import { ReplyText } from "./reply";
import type { Session } from "./session";
import { runTools, toolsFor } from "./tools";

/** Rounds, the last of which has to be words. */
export const MAX_ROUNDS = 8;
/** Written in all, thinking included. About $0.24 on the default model. */
const MAX_TOKENS = 24_000;
const MAX_TOKENS_A_ROUND = 10_000;
/** Below this there's no room for an answer worth having. */
const MIN_TOKENS = 1_000;
/** What tools may hand back in all, in characters. */
const MAX_READ = 80_000;
/** Under the route's own limit, so running out of time is a message. */
const TIMEOUT_MS = 100_000;

/** Answer the last message. Never throws: the last event says how it ended. */
export async function answer(
  s: Session,
  settings: AiSettings,
  /** Aborted when the person stops it or closes the page. */
  gone: AbortSignal
): Promise<void> {
  try {
    const failure = await converse(s, settings, gone);
    s.emit(failure ? { type: "error", text: failure } : { type: "done" });
  } catch (err) {
    if (!gone.aborted) s.emit({ type: "error", text: aiErrorMessage(err) });
  }
}

/** The back and forth. Resolves to what went wrong, or null. */
async function converse(
  s: Session,
  settings: AiSettings,
  gone: AbortSignal
): Promise<string | null> {
  // Asked with every org in view, it counts against the first of them.
  const run = await claimAiRun({
    settings,
    orgId: s.inView[0].id,
    userId: s.me.id,
    kind: "chat",
  });
  if ("error" in run) return run.error;

  const started = Date.now();
  const turns = [...s.asked.turns];
  const last = turns.pop()!;
  const talk = startConversation(settings, {
    system: systemPrompt(s.adminOrgs.length > 0),
    tools: toolsFor(s).map(({ name, description, parameters }) => ({
      name,
      description,
      parameters,
    })),
    turns: [
      ...turns,
      { from: "person", text: `${await situation(s)}\n\n# Their message\n${last.text}` },
    ],
  });
  const reply = new ReplyText(s.refs, (text) => s.emit({ type: "text", text }));
  const signal = AbortSignal.any([gone, AbortSignal.timeout(TIMEOUT_MS)]);

  let results: AiToolResult[] | undefined;
  let read = 0;
  const used = { inputTokens: 0, outputTokens: 0 };
  try {
    for (let round = 1; ; round++) {
      const left = MAX_TOKENS - used.outputTokens;
      if (left < MIN_TOKENS) return UNFINISHED;
      const said = await talk.round({
        results,
        mayUseTools: round < MAX_ROUNDS && read < MAX_READ,
        maxTokens: Math.min(left, MAX_TOKENS_A_ROUND),
        timeoutMs: Math.max(TIMEOUT_MS - (Date.now() - started), 1),
        signal,
        onText: (text) => reply.push(text),
      });
      reply.endRound();
      used.inputTokens += said.inputTokens;
      used.outputTokens += said.outputTokens;
      if (said.end === "declined") return "AI declined this one.";
      if (said.end === "cut") return UNFINISHED;
      if (said.end === "done") {
        if (reply.empty && !s.didSomething) return "AI sent back an empty answer. Try again.";
        if (reply.next.length > 0) s.emit({ type: "next", prompts: reply.next });
        return null;
      }
      // Asked for more than the last round allows: some services do anyway.
      if (round >= MAX_ROUNDS) return UNFINISHED;
      results = await runTools(said.calls, s);
      read += results.reduce((sum, r) => sum + r.content.length, 0);
      gone.throwIfAborted();
    }
  } finally {
    await recordAiRun(run.id, used);
  }
}

const UNFINISHED = "AI didn't finish its answer. Try again, or ask for less at once.";
