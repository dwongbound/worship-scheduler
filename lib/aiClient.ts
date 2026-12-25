// The one door to AI (server only). Off until a provider is set up in the env
// (lib/aiProviders.ts: Claude, or any OpenAI-compatible service): everything
// that uses it checks `aiConfigured()` first and carries on without it, so an
// app with no key behaves exactly as it did before AI existed.
//
//   AI_DAILY_LIMIT        schedules per org per day (default 30).
//   AI_CHAT_DAILY_LIMIT   assistant messages per org per day (default 100).
//
// Every call is a row in `ai_runs`: that is the cap, and the record of what it
// cost. Nothing about the question or the answer is stored.
import { AiCallError, aiSettings, askProvider, type AiUse } from "@/lib/aiProviders";
import { prisma } from "@/lib/prisma";

const MS_PER_DAY = 24 * 60 * 60 * 1000;
// `timeoutMs` sits under the route's own limit, so a slow answer fails as a
// message rather than as a dropped connection. `maxTokens` caps one call's cost:
// 32k out is about $0.64 on the default scheduling model, 10k about $0.10 on the
// default chat one.
const USES: Record<
  AiUse,
  { limitVar: string; perDay: number; timeoutMs: number; maxTokens: number }
> = {
  schedule: { limitVar: "AI_DAILY_LIMIT", perDay: 30, timeoutMs: 240_000, maxTokens: 32_000 },
  chat: { limitVar: "AI_CHAT_DAILY_LIMIT", perDay: 100, timeoutMs: 100_000, maxTokens: 10_000 },
};

export const aiConfigured = () => aiSettings() !== null;

/** Runs per org per rolling day. 0 pauses AI without taking the key away. */
export function aiDailyLimit(use: AiUse = "schedule"): number {
  const { limitVar, perDay } = USES[use];
  const raw = process.env[limitVar]?.trim();
  const n = Number(raw);
  return raw && Number.isInteger(n) && n >= 0 ? n : perDay;
}

export type AiResult = { ok: true; text: string } | { ok: false; error: string };

const failed = (error: string): AiResult => ({ ok: false, error });

/**
 * Ask for one JSON answer in the given shape. Never throws: whatever goes
 * wrong comes back as a sentence an admin can read, and the caller keeps the
 * schedule it already has.
 */
export async function askAi(opts: {
  orgId: string;
  kind: AiUse;
  system: string;
  prompt: string;
  schema: Record<string, unknown>;
  /** The caller's own request: when they stop waiting, stop paying. */
  signal?: AbortSignal;
}): Promise<AiResult> {
  const settings = aiSettings(opts.kind);
  if (!settings) return failed("AI isn't connected yet.");

  // Claim a run first and count after, so simultaneous clicks can't all see
  // room under the cap. A refused claim is taken back.
  const run = await prisma.aiRun.create({
    data: { orgId: opts.orgId, kind: opts.kind, model: settings.model },
    select: { id: true },
  });
  const limit = aiDailyLimit(opts.kind);
  const used = await prisma.aiRun.count({
    where: {
      orgId: opts.orgId,
      kind: opts.kind,
      createdAt: { gte: new Date(Date.now() - MS_PER_DAY) },
    },
  });
  if (used > limit) {
    await prisma.aiRun.delete({ where: { id: run.id } });
    return failed(`AI has been used ${limit} times in the last day, which is the limit.`);
  }

  const { timeoutMs, maxTokens } = USES[opts.kind];
  const deadline = AbortSignal.timeout(timeoutMs);
  try {
    const reply = await askProvider(settings, {
      system: opts.system,
      prompt: opts.prompt,
      schema: opts.schema,
      signal: opts.signal ? AbortSignal.any([opts.signal, deadline]) : deadline,
      timeoutMs,
      maxTokens,
    });
    await prisma.aiRun.update({
      where: { id: run.id },
      data: { inputTokens: reply.inputTokens, outputTokens: reply.outputTokens },
    });
    // Anything but a clean finish means the JSON can't be relied on.
    if (reply.end !== "done") {
      console.warn(`[ai] ${opts.kind} ended early: ${reply.end}`);
      return failed(
        reply.end === "declined"
          ? "AI declined this one."
          : "AI didn't finish its answer. Try again."
      );
    }
    return reply.text
      ? { ok: true, text: reply.text }
      : failed("AI sent back an empty answer. Try again.");
  } catch (err) {
    return failed(aiErrorMessage(err));
  }
}

/** What went wrong, for the person waiting. The detail goes to the log. */
function aiErrorMessage(err: unknown): string {
  const { status, timedOut } =
    err instanceof AiCallError ? err : { status: null, timedOut: false };
  console.error(`[ai] ${err instanceof Error ? err.constructor.name : "error"} ${status ?? ""}`);
  if (timedOut) return "AI took too long. Try again, or ask for less at once.";
  if (status === 401 || status === 403) return "AI's key was refused. Check the key in the server's settings.";
  if (status === 429) return "AI is busy right now. Try again in a minute.";
  if (status === 404) return "AI's model or address wasn't found. Check the server's AI settings.";
  if (status === 400 || status === 402) {
    return "AI couldn't take this request. Check the AI account's credit and settings.";
  }
  return "AI couldn't be reached. Try again in a minute.";
}
