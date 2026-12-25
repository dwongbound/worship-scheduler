// AI scheduling, the network half: which "brain" to ask, and asking it. What
// is sent and how the answer is checked live in lib/aiSchedule.ts; each
// provider's own API lives in lib/aiProviders/. Every failure comes back as a
// sentence, so the generate route can always fall back to the rotation fill.
//
// Configuration (server env only, never sent to the browser):
//   AI_PROVIDER         "anthropic" or "openai" (= any OpenAI-compatible
//                       Chat Completions API). Optional: with it unset,
//                       ANTHROPIC_API_KEY picks Anthropic, else AI_API_KEY /
//                       AI_BASE_URL picks the OpenAI-compatible adapter.
//   ANTHROPIC_API_KEY   the Anthropic key.
//   AI_API_KEY          the key for an OpenAI-compatible provider
//                       (OPENAI_API_KEY is read too). Optional for a local
//                       server such as Ollama.
//   AI_BASE_URL         that provider's base URL; default OpenAI's.
//   AI_MODEL            the model. Defaults to claude-opus-5-6 on Anthropic;
//                       REQUIRED on any other provider. (AI_SCHEDULE_MODEL is
//                       read as an older name for it.)
//   AI_ASSISTANT_MODEL  optional: a different model for the chat assistant
//                       (e.g. a faster, cheaper one). Defaults to AI_MODEL.
// Nothing set = AI scheduling is off and the UI shows nothing AI.
import { AI_OUTPUT_SCHEMA, AI_SYSTEM_PROMPT, aiUserPrompt, type AiScheduleInput } from "./aiSchedule";
import { callAnthropic, DEFAULT_ANTHROPIC_MODEL } from "./aiProviders/anthropic";
import { callOpenAiCompatible, DEFAULT_OPENAI_BASE_URL } from "./aiProviders/openaiCompatible";
import type { AiCallResult, AiRequest } from "./aiProviders/types";

export type { AiCallResult } from "./aiProviders/types";

export type AiConfig =
  | { provider: "anthropic"; model: string }
  | { provider: "openai"; model: string; baseUrl: string; apiKey: string | null }
  | { provider: null; reason: string };

type Env = Record<string, string | undefined>;

/**
 * Which provider and model the env describes, or why none. Pure (env passed
 * in) so the unit tests can pin every combination.
 */
export function resolveAiConfig(env: Env = process.env): AiConfig {
  const model = env.AI_MODEL || env.AI_SCHEDULE_MODEL || "";
  const openAiKey = env.AI_API_KEY || env.OPENAI_API_KEY || null;
  const asked = (env.AI_PROVIDER || "").trim().toLowerCase();
  const provider =
    asked === "anthropic" || asked === "claude"
      ? "anthropic"
      : asked
        ? "openai" // any other name: it's an OpenAI-compatible endpoint
        : env.ANTHROPIC_API_KEY
          ? "anthropic"
          : openAiKey || env.AI_BASE_URL
            ? "openai"
            : null;

  if (provider === "anthropic") {
    if (!env.ANTHROPIC_API_KEY) return { provider: null, reason: "AI_PROVIDER is anthropic but ANTHROPIC_API_KEY isn't set." };
    return { provider, model: model || DEFAULT_ANTHROPIC_MODEL };
  }
  if (provider === "openai") {
    const baseUrl = env.AI_BASE_URL || DEFAULT_OPENAI_BASE_URL;
    // A hosted service needs a key; a local server (Ollama, LM Studio) doesn't.
    if (!openAiKey && baseUrl === DEFAULT_OPENAI_BASE_URL) {
      return { provider: null, reason: "Set AI_API_KEY for the AI provider." };
    }
    if (!model) return { provider: null, reason: "Set AI_MODEL to the provider's model name." };
    return { provider, model, baseUrl, apiKey: openAiKey };
  }
  return { provider: null, reason: "AI scheduling isn't set up on this server." };
}

/** Whether this deployment can run AI scheduling at all. */
export function aiSchedulingConfigured(): boolean {
  return resolveAiConfig().provider !== null;
}

/**
 * Send one request to the configured AI. `purpose` picks the model: the chat
 * assistant may run on its own (AI_ASSISTANT_MODEL). Never throws.
 */
export async function callAi(
  req: AiRequest,
  purpose: "schedule" | "assistant" = "schedule",
  env: Env = process.env
): Promise<AiCallResult> {
  const config = resolveAiConfig(env);
  if (config.provider === null) return { ok: false, reason: config.reason };
  const model = (purpose === "assistant" && env.AI_ASSISTANT_MODEL) || config.model;
  return config.provider === "anthropic"
    ? callAnthropic(req, model)
    : callOpenAiCompatible(req, { ...config, model });
}

/** Ask the configured AI for a schedule. Never throws. */
export async function callAiScheduler(input: AiScheduleInput): Promise<AiCallResult> {
  return callAi({
    system: AI_SYSTEM_PROMPT,
    messages: [{ role: "user", content: aiUserPrompt(input) }],
    schema: AI_OUTPUT_SCHEMA as unknown as Record<string, unknown>,
    schemaName: "schedule",
    tooLongHint: "Try a shorter window.",
  });
}
