// The one door to Claude (server only). Off until ANTHROPIC_API_KEY is set:
// everything that uses it checks `aiConfigured()` first and carries on without
// it, so an app with no key behaves exactly as it did before AI existed.
//
//   ANTHROPIC_API_KEY     turns it on. Bills the key's own Console account.
//   AI_MODEL              which model (default claude-opus-5-6).
//   AI_DAILY_LIMIT        AI runs per org per day (default 30).
//
// Every call is a row in `ai_runs`: that is the cap, and the record of what it
// cost. Nothing about the question or the answer is stored.
import Anthropic from "@anthropic-ai/sdk";
import { prisma } from "@/lib/prisma";

const DEFAULT_MODEL = "claude-opus-5-6";
const DEFAULT_DAILY_LIMIT = 30;
const MS_PER_DAY = 24 * 60 * 60 * 1000;
// Thinking counts toward this too. It is also the ceiling on what one run can
// cost: 32k tokens out is about $0.64 on the default model.
const MAX_TOKENS = 32_000;
// Under the route's own limit (300 s), so a slow answer fails as a message
// rather than as a dropped connection.
const TIMEOUT_MS = 240_000;

export const aiConfigured = () => !!process.env.ANTHROPIC_API_KEY?.trim();

export const aiModel = () => process.env.AI_MODEL?.trim() || DEFAULT_MODEL;

/** Runs per org per rolling day. 0 pauses AI without taking the key away. */
export function aiDailyLimit(): number {
  const raw = process.env.AI_DAILY_LIMIT?.trim();
  const n = Number(raw);
  return raw && Number.isInteger(n) && n >= 0 ? n : DEFAULT_DAILY_LIMIT;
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
  kind: string;
  system: string;
  prompt: string;
  schema: Record<string, unknown>;
  /** The caller's own request: when they stop waiting, stop paying. */
  signal?: AbortSignal;
}): Promise<AiResult> {
  if (!aiConfigured()) return failed("AI isn't connected yet.");

  // Claim a run first and count after, so simultaneous clicks can't all see
  // room under the cap. A refused claim is taken back.
  const model = aiModel();
  const run = await prisma.aiRun.create({
    data: { orgId: opts.orgId, kind: opts.kind, model },
    select: { id: true },
  });
  const limit = aiDailyLimit();
  const used = await prisma.aiRun.count({
    where: { orgId: opts.orgId, createdAt: { gte: new Date(Date.now() - MS_PER_DAY) } },
  });
  if (used > limit) {
    await prisma.aiRun.delete({ where: { id: run.id } });
    return failed(`AI has been used ${limit} times in the last day, which is the limit.`);
  }

  const deadline = AbortSignal.timeout(TIMEOUT_MS);
  try {
    const client = new Anthropic({ timeout: TIMEOUT_MS, maxRetries: 1 });
    const stream = client.beta.messages.stream(
      {
        model,
        max_tokens: MAX_TOKENS,
        output_config: {
          effort: "medium",
          format: { type: "json_schema", schema: opts.schema },
        },
        system: opts.system,
        messages: [{ role: "user", content: opts.prompt }],
        // A request the first model's safety checks decline is retried on
        // another model instead of failing.
        betas: ["server-side-fallback-2026-07-01"],
        fallbacks: "default",
      },
      { signal: opts.signal ? AbortSignal.any([opts.signal, deadline]) : deadline }
    );
    const message = await stream.finalMessage();
    await prisma.aiRun.update({
      where: { id: run.id },
      data: {
        inputTokens: message.usage.input_tokens,
        outputTokens: message.usage.output_tokens,
      },
    });
    // Anything but a clean finish means the JSON can't be relied on.
    if (message.stop_reason !== "end_turn") {
      console.warn(`[ai] ${opts.kind} stopped early: ${message.stop_reason}`);
      return failed(
        message.stop_reason === "refusal"
          ? "AI declined this one."
          : "AI didn't finish its answer. Try again."
      );
    }
    const text = message.content.flatMap((b) => (b.type === "text" ? [b.text] : [])).at(-1);
    return text ? { ok: true, text } : failed("AI sent back an empty answer. Try again.");
  } catch (err) {
    return failed(aiErrorMessage(err));
  }
}

/** What went wrong, for the person waiting. The detail goes to the log. */
function aiErrorMessage(err: unknown): string {
  // The class and status only: an API error's own text can quote the request.
  const status = err instanceof Anthropic.APIError ? err.status : undefined;
  console.error(`[ai] ${err instanceof Error ? err.constructor.name : "error"} ${status ?? ""}`);
  if (err instanceof Anthropic.AuthenticationError || err instanceof Anthropic.PermissionDeniedError) {
    return "AI's key was refused. Check ANTHROPIC_API_KEY.";
  }
  if (err instanceof Anthropic.RateLimitError) return "AI is busy right now. Try again in a minute.";
  if (err instanceof Anthropic.APIUserAbortError || err instanceof Anthropic.APIConnectionTimeoutError) {
    return "AI took too long. Try again, or schedule fewer weeks at once.";
  }
  if (status === 400 || status === 402) {
    return "AI couldn't take this request. Check the Claude account's credit and settings.";
  }
  return "AI couldn't be reached. Try again in a minute.";
}
