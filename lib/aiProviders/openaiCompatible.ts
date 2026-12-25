// The "any other brain" adapter: the Chat Completions API that most providers
// speak — OpenAI itself, Google Gemini's OpenAI-compatible endpoint, Groq,
// Mistral, OpenRouter, Together, a local Ollama or LM Studio, and so on.
// Plain fetch, no SDK, so adding a provider is an env change, not a dependency.
//
// Env: AI_API_KEY (the provider's key; optional for a local server),
// AI_BASE_URL (default https://api.openai.com/v1), AI_MODEL (required — model
// names are the provider's own, so there's no sensible default).
//
// Not every provider supports strict JSON Schema output, so the request steps
// down until one is accepted: json_schema → json_object → no format at all.
// The schema is always ALSO spelled out in the instructions, and whatever
// comes back is checked by lib/aiSchedule.ts sanitizeAiRosters regardless,
// so a looser provider can only ever produce fewer usable seats, never a bad
// roster.
import { cutOffReason, parseJsonAnswer, type AiCallResult, type AiRequest } from "./types";

export const DEFAULT_OPENAI_BASE_URL = "https://api.openai.com/v1";

// The function's own limit is 300s (admin/generate maxDuration); stop a little
// before it so the route can still answer with the fallback plan.
const TIMEOUT_MS = 280_000;

type Format = "json_schema" | "json_object" | "none";

export interface OpenAiCompatibleConfig {
  baseUrl: string;
  apiKey: string | null;
  model: string;
}

/** The request body for one attempt. Exported for the unit tests. */
export function chatBody(
  req: AiRequest,
  model: string,
  format: Format
): {
  model: string;
  messages: { role: string; content: string }[];
  max_tokens?: number;
  response_format?: Record<string, unknown>;
} {
  const system =
    format === "json_schema"
      ? req.system
      : `${req.system}\n\nAnswer with ONLY a JSON object (no prose, no code fence) matching this JSON Schema:\n${JSON.stringify(req.schema)}`;
  return {
    model,
    messages: [{ role: "system", content: system }, ...req.messages],
    ...(req.maxTokens ? { max_tokens: req.maxTokens } : {}),
    ...(format === "json_schema"
      ? {
          response_format: {
            type: "json_schema",
            json_schema: { name: req.schemaName, strict: true, schema: req.schema },
          },
        }
      : format === "json_object"
        ? { response_format: { type: "json_object" } }
        : {}),
  };
}

/** A 400 that's about the output format, i.e. worth retrying a looser one. */
export function isFormatRejection(status: number, body: string): boolean {
  return status === 400 && /response_format|json_schema|json_object|structured/i.test(body);
}

export async function callOpenAiCompatible(
  req: AiRequest,
  config: OpenAiCompatibleConfig
): Promise<AiCallResult> {
  const url = `${config.baseUrl.replace(/\/+$/, "")}/chat/completions`;
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (config.apiKey) headers.Authorization = `Bearer ${config.apiKey}`;

  for (const format of ["json_schema", "json_object", "none"] as const) {
    let res: Response;
    try {
      res = await fetch(url, {
        method: "POST",
        headers,
        body: JSON.stringify(chatBody(req, config.model, format)),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch (err) {
      console.error("[ai-schedule:openai-compatible]", err);
      return {
        ok: false,
        reason:
          err instanceof Error && err.name === "TimeoutError"
            ? `The AI took too long to answer.${req.tooLongHint ? ` ${req.tooLongHint}` : ""}`
            : "Couldn't reach the AI service.",
      };
    }

    if (!res.ok) {
      const text = await res.text().catch(() => "");
      if (isFormatRejection(res.status, text) && format !== "none") continue;
      console.error("[ai-schedule:openai-compatible]", res.status, text.slice(0, 500));
      if (res.status === 401 || res.status === 403) {
        return { ok: false, reason: "The AI key was rejected. Check AI_API_KEY." };
      }
      if (res.status === 404) {
        return { ok: false, reason: "The AI service doesn't know that model. Check AI_MODEL and AI_BASE_URL." };
      }
      if (res.status === 429) {
        return { ok: false, reason: "The AI is rate-limited or out of credit right now." };
      }
      return { ok: false, reason: "The AI request failed." };
    }

    const data = (await res.json().catch(() => null)) as {
      model?: string;
      choices?: { finish_reason?: string; message?: { content?: string | null; refusal?: string | null } }[];
      usage?: { prompt_tokens?: number; completion_tokens?: number };
    } | null;
    const choice = data?.choices?.[0];
    if (!choice) return { ok: false, reason: "The AI sent back an empty answer." };
    if (choice.message?.refusal || choice.finish_reason === "content_filter") {
      return { ok: false, reason: "The AI declined this request." };
    }
    if (choice.finish_reason === "length") {
      return { ok: false, reason: cutOffReason(req) };
    }
    const output = parseJsonAnswer(choice.message?.content ?? "");
    if (output === undefined) return { ok: false, reason: "The AI's answer couldn't be read." };
    return {
      ok: true,
      output,
      model: data?.model ?? config.model,
      usage: {
        inputTokens: data?.usage?.prompt_tokens ?? 0,
        outputTokens: data?.usage?.completion_tokens ?? 0,
      },
    };
  }
  return { ok: false, reason: "The AI service wouldn't accept a JSON answer format." };
}
