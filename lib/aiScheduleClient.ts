// AI scheduling, the network half: one Claude call that turns a plan into
// rosters + the trade-offs it made. Everything about WHAT is sent and how the
// answer is checked lives in lib/aiSchedule.ts; this file only talks to the
// API and turns every failure into a sentence the admin can read, so the
// generate route can always fall back to the ordinary rotation fill.
//
// Configuration (server env only, never sent to the browser):
//   ANTHROPIC_API_KEY   required. Unset = AI scheduling is simply off.
//   AI_SCHEDULE_MODEL   optional. Defaults to claude-opus-5-6.
import Anthropic from "@anthropic-ai/sdk";
import {
  AI_OUTPUT_SCHEMA,
  AI_SYSTEM_PROMPT,
  aiUserPrompt,
  type AiScheduleInput,
} from "./aiSchedule";

export const DEFAULT_AI_MODEL = "claude-opus-5-6";

/** Whether this deployment can run AI scheduling at all. */
export function aiSchedulingConfigured(): boolean {
  return !!process.env.ANTHROPIC_API_KEY;
}

export type AiCallResult =
  | {
      ok: true;
      output: unknown;
      model: string;
      usage: { inputTokens: number; outputTokens: number };
    }
  | { ok: false; reason: string };

/**
 * Ask Claude for a schedule. Never throws: an API error, a refusal, a cut-off
 * answer or a schema failure all come back as `{ ok: false, reason }`.
 */
export async function callAiScheduler(input: AiScheduleInput): Promise<AiCallResult> {
  if (!aiSchedulingConfigured()) {
    return { ok: false, reason: "AI scheduling isn't set up on this server (no ANTHROPIC_API_KEY)." };
  }
  const model = process.env.AI_SCHEDULE_MODEL || DEFAULT_AI_MODEL;
  const client = new Anthropic();

  try {
    // Streamed because a long plan is a long answer, and a non-streamed
    // request that runs past the SDK's timeout fails outright.
    const stream = client.beta.messages.stream({
      model,
      max_tokens: 32000,
      // If the model declines (a safety refusal), the API retries on a
      // fallback model it picks, instead of handing us an empty answer.
      betas: ["server-side-fallback-2026-07-01"],
      fallbacks: "default",
      // A schedule is a judgement call over many constraints; medium is the
      // model's default and a good balance of quality and cost here.
      output_config: {
        effort: "medium",
        format: { type: "json_schema", schema: AI_OUTPUT_SCHEMA as unknown as Record<string, unknown> },
      },
      // The instructions never change between calls, so they cache.
      system: [{ type: "text", text: AI_SYSTEM_PROMPT, cache_control: { type: "ephemeral" } }],
      messages: [{ role: "user", content: aiUserPrompt(input) }],
    });
    const message = await stream.finalMessage();

    const usage = {
      inputTokens:
        message.usage.input_tokens +
        (message.usage.cache_read_input_tokens ?? 0) +
        (message.usage.cache_creation_input_tokens ?? 0),
      outputTokens: message.usage.output_tokens,
    };

    switch (message.stop_reason) {
      case "end_turn":
        break;
      case "refusal":
        return { ok: false, reason: "The AI declined to make this schedule." };
      case "max_tokens":
        return { ok: false, reason: "The plan was too long for the AI to finish. Try a shorter window." };
      case "schema_enforcement_failed":
        return { ok: false, reason: "The AI's answer came back in the wrong shape." };
      default:
        return { ok: false, reason: `The AI stopped early (${message.stop_reason ?? "unknown"}).` };
    }

    const text = message.content
      .flatMap((b) => (b.type === "text" ? [b.text] : []))
      .join("");
    let output: unknown;
    try {
      output = JSON.parse(text);
    } catch {
      return { ok: false, reason: "The AI's answer couldn't be read." };
    }
    return { ok: true, output, model: message.model, usage };
  } catch (err) {
    // Typed SDK errors, most specific first. The admin sees a short reason;
    // the server log keeps the detail.
    console.error("[ai-schedule]", err);
    if (err instanceof Anthropic.AuthenticationError) {
      return { ok: false, reason: "The AI key was rejected. Check ANTHROPIC_API_KEY." };
    }
    if (err instanceof Anthropic.RateLimitError) {
      return { ok: false, reason: "The AI is rate-limited right now. Try again in a minute." };
    }
    if (err instanceof Anthropic.APIError && err.status === 402) {
      return { ok: false, reason: "The AI account is out of credit." };
    }
    if (err instanceof Anthropic.APIConnectionError) {
      return { ok: false, reason: "Couldn't reach the AI service." };
    }
    return { ok: false, reason: "The AI request failed." };
  }
}
