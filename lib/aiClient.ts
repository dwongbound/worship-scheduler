// The one door to AI (server only). Off until a provider is set up in the env
// (lib/aiProviders.ts: Claude, or any OpenAI-compatible service): everything
// that uses it checks `aiConfigured()` first and carries on without it, so an
// app with no key behaves exactly as it did before AI existed.
//
//   AI_DAILY_LIMIT               schedules per org per day (default 30).
//   AI_CHAT_DAILY_LIMIT          assistant messages per org per day (default 100).
//   AI_CHAT_PERSON_DAILY_LIMIT   and per person per day (default 30),
//                                with no more than a few a minute.
//
// Every schedule and every message is a row in `ai_runs`: that is the cap, and
// the record of what it cost. A message counts once however many times the
// assistant goes back and forth to answer it. Nothing about the question or the
// answer is stored.
import { AiCallError, aiSettings, askProvider, type AiSettings, type AiUse } from "@/lib/aiProviders";
import { prisma } from "@/lib/prisma";

const MS_PER_MINUTE = 60 * 1000;
const MS_PER_DAY = 24 * 60 * 60 * 1000;
const LIMITS: Record<AiUse, { variable: string; perDay: number }> = {
  schedule: { variable: "AI_DAILY_LIMIT", perDay: 30 },
  chat: { variable: "AI_CHAT_DAILY_LIMIT", perDay: 100 },
};
const PERSON_LIMIT = { variable: "AI_CHAT_PERSON_DAILY_LIMIT", perDay: 30 };
/** Messages one person may send in a minute: plenty by hand, not by a script. */
const PER_MINUTE = 6;
// Under the route's own limit, so a slow answer fails as a message rather than
// as a dropped connection.
const SCHEDULE_TIMEOUT_MS = 240_000;
// Caps one schedule's cost: about $0.64 on the default model.
const SCHEDULE_MAX_TOKENS = 32_000;

export const aiConfigured = () => aiSettings() !== null;

/** A daily limit from the env. 0 pauses AI without taking the key away. */
function limitFrom({ variable, perDay }: { variable: string; perDay: number }): number {
  const raw = process.env[variable]?.trim();
  const n = Number(raw);
  return raw && Number.isInteger(n) && n >= 0 ? n : perDay;
}

/** Runs per org per rolling day. */
export const aiDailyLimit = (use: AiUse = "schedule"): number => limitFrom(LIMITS[use]);

/**
 * Take one run from the day's allowance, or say why there isn't one. The run is
 * claimed first and counted after, so simultaneous clicks can't all see room
 * under the cap; a refused claim is taken back.
 */
export async function claimAiRun(opts: {
  settings: AiSettings;
  orgId: string;
  /** Given for the assistant, which also has a cap per person. */
  userId?: string;
  kind: AiUse;
}): Promise<{ id: string } | { error: string }> {
  const { orgId, userId, kind } = opts;
  const run = await prisma.aiRun.create({
    data: { orgId, userId, kind, model: opts.settings.model },
    select: { id: true },
  });
  const today = { kind, createdAt: { gte: new Date(Date.now() - MS_PER_DAY) } };
  const [byOrg, byPerson, justNow] = await Promise.all([
    prisma.aiRun.count({ where: { orgId, ...today } }),
    userId ? prisma.aiRun.count({ where: { userId, ...today } }) : 0,
    userId
      ? prisma.aiRun.count({
          where: { userId, kind, createdAt: { gte: new Date(Date.now() - MS_PER_MINUTE) } },
        })
      : 0,
  ]);
  const orgLimit = aiDailyLimit(kind);
  const personLimit = limitFrom(PERSON_LIMIT);
  if (byOrg <= orgLimit && byPerson <= personLimit && justNow <= PER_MINUTE) return run;
  await prisma.aiRun.delete({ where: { id: run.id } });
  if (byOrg > orgLimit) {
    return { error: `AI has been used ${orgLimit} times in the last day, which is the limit.` };
  }
  if (byPerson > personLimit) {
    return { error: `You've sent ${personLimit} messages in the last day, which is the limit.` };
  }
  return { error: "That's a lot of messages at once. Try again in a minute." };
}

/** Write down what a run used. */
export const recordAiRun = (
  id: string,
  used: { inputTokens: number | null; outputTokens: number | null }
) => prisma.aiRun.update({ where: { id }, data: used });

export type AiResult = { ok: true; text: string } | { ok: false; error: string };

const failed = (error: string): AiResult => ({ ok: false, error });

/**
 * Ask for one schedule, as JSON in the given shape. Never throws: whatever goes
 * wrong comes back as a sentence an admin can read, and the caller keeps the
 * schedule it already has.
 */
export async function askAi(opts: {
  orgId: string;
  system: string;
  prompt: string;
  schema: Record<string, unknown>;
  /** The caller's own request: when they stop waiting, stop paying. */
  signal?: AbortSignal;
}): Promise<AiResult> {
  const settings = aiSettings("schedule");
  if (!settings) return failed("AI isn't connected yet.");
  const run = await claimAiRun({ settings, orgId: opts.orgId, kind: "schedule" });
  if ("error" in run) return failed(run.error);

  const deadline = AbortSignal.timeout(SCHEDULE_TIMEOUT_MS);
  try {
    const reply = await askProvider(settings, {
      system: opts.system,
      prompt: opts.prompt,
      schema: opts.schema,
      signal: opts.signal ? AbortSignal.any([opts.signal, deadline]) : deadline,
      timeoutMs: SCHEDULE_TIMEOUT_MS,
      maxTokens: SCHEDULE_MAX_TOKENS,
    });
    await recordAiRun(run.id, {
      inputTokens: reply.inputTokens,
      outputTokens: reply.outputTokens,
    });
    // Anything but a clean finish means the JSON can't be relied on.
    if (reply.end !== "done") {
      console.warn(`[ai] schedule ended early: ${reply.end}`);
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

/** What went wrong, for the person waiting. The status goes to the log. */
export function aiErrorMessage(err: unknown): string {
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
