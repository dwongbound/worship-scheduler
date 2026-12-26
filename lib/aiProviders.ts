// Which AI answers, and how to talk to it (server only). Two ways in:
//
//   Claude        ANTHROPIC_API_KEY. The default. AI_MODEL is optional.
//                 AI_CHAT_MODEL is the assistant's own (either way in).
//   Anything else AI_BASE_URL + AI_MODEL (+ AI_API_KEY unless it's a local
//                 server that wants none): any service that speaks OpenAI's
//                 chat completions, which is OpenAI itself, Gemini, OpenRouter,
//                 Ollama and most others. AI_PROVIDER_NAME is what the privacy
//                 page calls it. Wins over a Claude key when both are set.
//
// Only this file and lib/aiConversation.ts (the assistant's back and forth with
// tools) know which one is in use. lib/aiClient.ts owns the daily caps and the
// wording of failures, the same for every provider.
import Anthropic from "@anthropic-ai/sdk";

/**
 * What the AI is for. A schedule is one big careful answer; a chat message is
 * small and there are many of them, so it gets the smallest model.
 */
export type AiUse = "schedule" | "chat";
const DEFAULT_CLAUDE_MODEL: Record<AiUse, string> = {
  schedule: "claude-opus-5-6",
  chat: "claude-haiku-5-5",
};

const env = (name: string) => process.env[name]?.trim() || null;

export type AiSettings =
  | { kind: "claude"; name: string; model: string }
  | { kind: "compatible"; name: string; model: string; baseUrl: string; apiKey: string | null };

/** The AI this deployment uses, or null when none is set up. */
export function aiSettings(use: AiUse = "schedule"): AiSettings | null {
  const baseUrl = env("AI_BASE_URL");
  const mainModel = env("AI_MODEL");
  const chatModel = use === "chat" ? env("AI_CHAT_MODEL") : null;
  if (baseUrl) {
    // Half set up counts as off, never as "use Claude instead": people's names
    // must not go to a company the admin thought they had switched away from.
    if (!mainModel || !URL.canParse(baseUrl)) {
      console.warn("[ai] off: AI_BASE_URL needs to be a full URL, with AI_MODEL set too");
      return null;
    }
    return {
      kind: "compatible",
      name: env("AI_PROVIDER_NAME") ?? new URL(baseUrl).hostname,
      model: chatModel ?? mainModel,
      baseUrl: baseUrl.replace(/\/+$/, ""),
      apiKey: env("AI_API_KEY"),
    };
  }
  if (!env("ANTHROPIC_API_KEY")) return null;
  // AI_MODEL is the scheduling model, so it doesn't quietly make chat dearer.
  const model = use === "chat" ? chatModel : mainModel;
  return { kind: "claude", name: "Anthropic", model: model ?? DEFAULT_CLAUDE_MODEL[use] };
}

export interface AiQuestion {
  system: string;
  prompt: string;
  /** JSON schema the answer must follow. */
  schema: Record<string, unknown>;
  signal: AbortSignal;
  timeoutMs: number;
  /** Thinking counts toward this too, so it is also the ceiling on the cost. */
  maxTokens: number;
}

export interface AiReply {
  text: string;
  /** Only "done" can be relied on; "cut" is an answer that stopped early. */
  end: "done" | "declined" | "cut";
  inputTokens: number | null;
  outputTokens: number | null;
}

/** A failed call. Carries no message from the provider: those can quote the request. */
export class AiCallError extends Error {
  constructor(
    readonly status: number | null,
    readonly timedOut = false
  ) {
    super(`AI call failed (${timedOut ? "timed out" : (status ?? "no answer")})`);
  }
}

/** Put one question to the AI in use. Throws AiCallError and nothing else. */
export const askProvider = (settings: AiSettings, q: AiQuestion): Promise<AiReply> =>
  settings.kind === "claude" ? askClaude(settings.model, q) : askCompatible(settings, q);

/** Headers for a chat completions request. */
export const chatHeaders = ({ apiKey }: { apiKey: string | null }): Record<string, string> => ({
  "Content-Type": "application/json",
  ...(apiKey ? { Authorization: `Bearer ${apiKey}` } : {}),
});

/** OpenAI's newer models refuse `max_tokens`; the others only document that one. */
export const maxTokensField = (baseUrl: string) =>
  new URL(baseUrl).hostname.endsWith("openai.com") ? "max_completion_tokens" : "max_tokens";

async function askClaude(model: string, q: AiQuestion): Promise<AiReply> {
  try {
    const client = new Anthropic({ timeout: q.timeoutMs, maxRetries: 1 });
    const message = await client.beta.messages
      .stream(
        {
          model,
          max_tokens: q.maxTokens,
          output_config: {
            effort: "medium",
            format: { type: "json_schema", schema: q.schema },
          },
          system: q.system,
          messages: [{ role: "user", content: q.prompt }],
          // A request the first model's safety checks decline is retried on
          // another model instead of failing.
          betas: ["server-side-fallback-2026-07-01"],
          fallbacks: "default",
        },
        { signal: q.signal }
      )
      .finalMessage();
    const ends: Record<string, AiReply["end"]> = { end_turn: "done", refusal: "declined" };
    return {
      text: message.content.flatMap((b) => (b.type === "text" ? [b.text] : [])).at(-1) ?? "",
      end: ends[message.stop_reason ?? ""] ?? "cut",
      inputTokens: message.usage.input_tokens,
      outputTokens: message.usage.output_tokens,
    };
  } catch (err) {
    throw claudeError(err);
  }
}

/** The SDK's failures as ours, which carry no text from the provider. */
export function claudeError(err: unknown): AiCallError {
  return new AiCallError(
    err instanceof Anthropic.APIError ? (err.status ?? null) : null,
    err instanceof Anthropic.APIUserAbortError ||
      err instanceof Anthropic.APIConnectionTimeoutError
  );
}

/** The fields read from a chat completions answer; any may be missing. */
interface ChatCompletion {
  choices?: {
    finish_reason?: string;
    message?: { content?: string | null; refusal?: string | null };
  }[];
  usage?: { prompt_tokens?: number; completion_tokens?: number };
}

async function askCompatible(
  { baseUrl, apiKey, model }: Extract<AiSettings, { kind: "compatible" }>,
  q: AiQuestion
): Promise<AiReply> {
  const send = (enforceShape: boolean) =>
    fetch(`${baseUrl}/chat/completions`, {
      method: "POST",
      headers: chatHeaders({ apiKey }),
      body: JSON.stringify({
        model,
        [maxTokensField(baseUrl)]: q.maxTokens,
        messages: [
          // The shape is spelled out as well as enforced: some services accept
          // `response_format` and then ignore it.
          {
            role: "system",
            content: `${q.system}\n\nAnswer with one JSON object and nothing else, matching this JSON schema:\n${JSON.stringify(q.schema)}`,
          },
          { role: "user", content: q.prompt },
        ],
        ...(enforceShape
          ? {
              response_format: {
                type: "json_schema",
                json_schema: { name: "answer", strict: true, schema: q.schema },
              },
            }
          : {}),
      }),
      signal: q.signal,
    });

  try {
    let res = await send(true);
    // Not every model can enforce a shape, and those say so with a 400.
    if (res.status === 400) res = await send(false);
    if (!res.ok) throw new AiCallError(res.status);
    const data = (await res.json()) as ChatCompletion;
    const choice = data.choices?.[0];
    const declined = !!choice?.message?.refusal || choice?.finish_reason === "content_filter";
    return {
      text: jsonIn(choice?.message?.content ?? ""),
      end: declined ? "declined" : choice?.finish_reason === "stop" ? "done" : "cut",
      inputTokens: data.usage?.prompt_tokens ?? null,
      outputTokens: data.usage?.completion_tokens ?? null,
    };
  } catch (err) {
    if (err instanceof AiCallError) throw err;
    throw new AiCallError(null, q.signal.aborted);
  }
}

/** The JSON object in an answer that may wrap it in thinking or a code fence. */
function jsonIn(answer: string): string {
  const said = answer.replace(/^[\s\S]*<\/think>/, "");
  const from = said.indexOf("{");
  return from === -1 ? "" : said.slice(from, said.lastIndexOf("}") + 1);
}
