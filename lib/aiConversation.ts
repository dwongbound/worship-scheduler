// A conversation with the AI that can use tools (server only): lib/aiProviders.ts
// is one question and one JSON answer, this is the assistant's back and forth.
// Two implementations behind one shape, so nothing above here knows which
// company is answering:
//
//   const talk = startConversation(settings, { system, tools, turns });
//   let r = await talk.round({ … });            // words arrive through onText
//   while (r.end === "tools") r = await talk.round({ results, … });
//
// Each half keeps its provider's own message history and only ever ADDS to it.
// Claude ties its hidden thinking to the exact conversation it came from, and
// other services hang their own fields on a tool call, so what came back goes
// back as it was.
//
// Tool input is checked here only for being a JSON object. Whether it makes
// sense is the tool's business (lib/assistant/).
import Anthropic from "@anthropic-ai/sdk";
import type {
  BetaContentBlock,
  BetaContentBlockParam,
  BetaMessageParam,
} from "@anthropic-ai/sdk/resources/beta/messages/messages";
import { AiCallError, chatHeaders, claudeError, maxTokensField, type AiSettings } from "@/lib/aiProviders";

export interface AiTool {
  name: string;
  description: string;
  /** JSON schema of an object. */
  parameters: Record<string, unknown>;
}

export interface AiToolCall {
  id: string;
  name: string;
  /** Null when it wasn't a JSON object, e.g. cut off half way. */
  input: Record<string, unknown> | null;
}

export interface AiToolResult {
  id: string;
  content: string;
  failed: boolean;
}

export interface AiRoundAsk {
  /** What the last round's tools answered, one per call. */
  results?: AiToolResult[];
  /** False on the last round allowed: it has to answer in words. */
  mayUseTools: boolean;
  maxTokens: number;
  timeoutMs: number;
  signal: AbortSignal;
  onText: (text: string) => void;
}

export interface AiRound {
  calls: AiToolCall[];
  /** Only "tools" means `calls` may be run. */
  end: "done" | "tools" | "declined" | "cut";
  inputTokens: number;
  outputTokens: number;
}

export interface AiConversation {
  /** One answer. Throws AiCallError and nothing else. */
  round(ask: AiRoundAsk): Promise<AiRound>;
}

export interface AiOpening {
  /** The same for every request of its kind, so the provider can cache it. */
  system: string;
  tools: AiTool[];
  /** Starts and ends with the person. */
  turns: { from: "person" | "assistant"; text: string }[];
}

/** Open a conversation with the AI in use. Nothing is sent until a round is asked for. */
export const startConversation = (settings: AiSettings, opening: AiOpening): AiConversation =>
  settings.kind === "claude"
    ? claudeConversation(settings.model, opening)
    : compatibleConversation(settings, opening);

/** A tool's input as an object, or null when the text isn't one. */
function objectIn(json: string): Record<string, unknown> | null {
  // A tool that needs nothing is sometimes called with nothing at all.
  if (!json.trim()) return {};
  try {
    const v: unknown = JSON.parse(json);
    return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

const roleOf = (from: "person" | "assistant") => (from === "person" ? "user" : "assistant");

// ── Claude ────────────────────────────────────────────────────────────────

function claudeConversation(model: string, opening: AiOpening): AiConversation {
  const messages: BetaMessageParam[] = opening.turns.map((t) => ({
    role: roleOf(t.from),
    content: t.text,
  }));
  const tools = opening.tools.map((t) => ({
    name: t.name,
    description: t.description,
    input_schema: { type: "object" as const, ...t.parameters },
    // Long inputs arrive as they're written. The SDK's own reading of one is
    // forgiving, so the raw text is kept below and read strictly.
    eager_input_streaming: true,
  }));

  /** One request with the conversation as it stands. */
  async function answer(ask: AiRoundAsk): Promise<AiRound> {
    const client = new Anthropic({ timeout: ask.timeoutMs, maxRetries: 1 });
    const stream = client.beta.messages.stream(
      {
        model,
        max_tokens: ask.maxTokens,
        output_config: { effort: "medium" },
        // Two cache points: the instructions and tools, which every
        // conversation shares, and everything up to the latest message,
        // which the next round of this one reads back.
        system: [
          { type: "text", text: opening.system, cache_control: { type: "ephemeral" } },
        ],
        cache_control: { type: "ephemeral" },
        tools,
        tool_choice: { type: ask.mayUseTools ? "auto" : "none" },
        messages,
        // Another model steps in when this one declines. Haiku has no such
        // stand-in: there a no is a no.
        ...(!model.startsWith("claude-haiku") && {
          betas: ["server-side-fallback-2026-07-01"],
          fallbacks: "default" as const,
        }),
      },
      { signal: ask.signal }
    );
    const inputs = new Map<string, string>();
    let open = "";
    for await (const event of stream) {
      if (event.type === "content_block_start") {
        open = event.content_block.type === "tool_use" ? event.content_block.id : "";
      } else if (event.type === "content_block_delta") {
        if (event.delta.type === "text_delta") ask.onText(event.delta.text);
        if (event.delta.type === "input_json_delta") {
          inputs.set(open, (inputs.get(open) ?? "") + event.delta.partial_json);
        }
      }
    }
    const message = await stream.finalMessage();
    const content = replayable(message.content);
    messages.push({ role: "assistant", content });
    const calls = content.flatMap((b) =>
      b.type === "tool_use"
        ? [{ id: b.id, name: b.name, input: objectIn(inputs.get(b.id) ?? "") }]
        : []
    );
    const ends: Record<string, AiRound["end"]> = {
      end_turn: "done",
      tool_use: "tools",
      refusal: "declined",
    };
    const { usage } = message;
    return {
      calls,
      end: ends[message.stop_reason ?? ""] ?? "cut",
      // Cached tokens cost a tenth, but they were still read.
      inputTokens:
        usage.input_tokens +
        (usage.cache_read_input_tokens ?? 0) +
        (usage.cache_creation_input_tokens ?? 0),
      outputTokens: usage.output_tokens,
    };
  }

  return {
    async round(ask) {
      if (ask.results) {
        messages.push({
          role: "user",
          content: ask.results.map((r) => ({
            type: "tool_result" as const,
            tool_use_id: r.id,
            content: r.content,
            is_error: r.failed,
          })),
        });
      }
      let spoke = false;
      const onText = (text: string) => {
        spoke = true;
        ask.onText(text);
      };
      try {
        return await answer({ ...ask, onText });
      } catch (err) {
        // The SDK gives up on a tool input it can't make sense of. Asking again
        // usually works, and is safe while nothing has been shown.
        const garbled = err instanceof Anthropic.AnthropicError && !(err instanceof Anthropic.APIError);
        if (!garbled || spoke) throw claudeError(err);
      }
      try {
        return await answer({ ...ask, onText });
      } catch (err) {
        throw claudeError(err);
      }
    },
  };
}

/**
 * An answer's content, ready to send back. Normally all of it, untouched. When
 * another model took over half way (`fallbacks`), the first one's thinking and
 * tool calls from before the handover must be left out, and the marker kept.
 */
function replayable(content: BetaContentBlock[]): BetaContentBlockParam[] {
  const handover = content.findLastIndex((b) => b.type === "fallback");
  const kept = content.filter(
    (b, i) =>
      i >= handover || !["thinking", "redacted_thinking", "tool_use"].includes(b.type)
  );
  return kept as BetaContentBlockParam[];
}

// ── Anything that speaks OpenAI's chat completions ────────────────────────

/** A tool call as the service sent it, with whatever extra fields it hung on it. */
interface WireCall {
  id: string;
  type: "function";
  function: { name: string; arguments: string };
  [extra: string]: unknown;
}

/** The fields read from one streamed piece; any may be missing. */
interface WireChunk {
  error?: unknown;
  choices?: {
    finish_reason?: string | null;
    delta?: {
      content?: string | null;
      refusal?: string | null;
      reasoning_content?: string | null;
      tool_calls?: (Partial<Omit<WireCall, "function">> & {
        index?: number;
        function?: { name?: string; arguments?: string };
      })[];
    };
  }[];
  usage?: { prompt_tokens?: number; completion_tokens?: number } | null;
}

function compatibleConversation(
  settings: Extract<AiSettings, { kind: "compatible" }>,
  opening: AiOpening
): AiConversation {
  const messages: Record<string, unknown>[] = [
    { role: "system", content: opening.system },
    ...opening.turns.map((t) => ({ role: roleOf(t.from), content: t.text })),
  ];
  const tools = opening.tools.map((t) => ({
    type: "function",
    function: {
      name: t.name,
      description: t.description,
      parameters: { type: "object", ...t.parameters },
    },
  }));

  /** Send the conversation as it stands. */
  const send = (ask: AiRoundAsk, countTokens: boolean) =>
    fetch(`${settings.baseUrl}/chat/completions`, {
      method: "POST",
      headers: chatHeaders(settings),
      body: JSON.stringify({
        model: settings.model,
        [maxTokensField(settings.baseUrl)]: ask.maxTokens,
        messages,
        tools,
        tool_choice: ask.mayUseTools ? "auto" : "none",
        stream: true,
        ...(countTokens && { stream_options: { include_usage: true } }),
      }),
      signal: ask.signal,
    });

  return {
    async round(ask) {
      for (const r of ask.results ?? []) {
        messages.push({ role: "tool", tool_call_id: r.id, content: r.content });
      }
      try {
        let res = await send(ask, true);
        // Some services turn down the option that reports token counts.
        if (res.status === 400) res = await send(ask, false);
        if (!res.ok || !res.body) throw new AiCallError(res.status);
        const answer = await readAnswer(res.body, ask.onText);
        messages.push(answer.message);
        return answer.round;
      } catch (err) {
        if (err instanceof AiCallError) throw err;
        throw new AiCallError(null, ask.signal.aborted);
      }
    },
  };
}

/** Read one streamed answer: words out as they come, the rest put together. */
async function readAnswer(
  body: ReadableStream<Uint8Array>,
  onText: (text: string) => void
): Promise<{ message: Record<string, unknown>; round: AiRound }> {
  const visible = withoutThinking(onText);
  const calls: WireCall[] = [];
  let said = "";
  let reasoning = "";
  let refused = false;
  let finish: string | null = null;
  let usage: WireChunk["usage"];

  for await (const data of sseData(body)) {
    const chunk = JSON.parse(data) as WireChunk;
    if (chunk.error) throw new AiCallError(null);
    usage = chunk.usage ?? usage;
    const choice = chunk.choices?.[0];
    finish = choice?.finish_reason ?? finish;
    const delta = choice?.delta;
    if (delta?.refusal) refused = true;
    if (delta?.reasoning_content) reasoning += delta.reasoning_content;
    if (delta?.content) {
      said += delta.content;
      visible.push(delta.content);
    }
    for (const { index, function: fn, ...rest } of delta?.tool_calls ?? []) {
      // Most number their calls; one that doesn't starts each with a new id.
      const at = index ?? (rest.id ? calls.length : calls.length - 1);
      const call = (calls[at] ??= {
        id: `call_${at}_${crypto.randomUUID().slice(0, 8)}`,
        type: "function",
        function: { name: "", arguments: "" },
      });
      Object.assign(call, Object.fromEntries(Object.entries(rest).filter(([, v]) => v)));
      if (fn?.name) call.function.name = fn.name;
      call.function.arguments += fn?.arguments ?? "";
    }
  }
  visible.end();

  const asked = calls.filter((c) => c?.function.name);
  let end: AiRound["end"] = "cut";
  if (refused || finish === "content_filter") end = "declined";
  else if (asked.length > 0 && (finish === "tool_calls" || finish === "stop")) end = "tools";
  else if (finish === "stop") end = "done";
  return {
    message: {
      role: "assistant",
      content: said,
      ...(reasoning && { reasoning_content: reasoning }),
      ...(asked.length > 0 && { tool_calls: asked }),
    },
    round: {
      calls: asked.map((c) => ({
        id: c.id,
        name: c.function.name,
        input: objectIn(c.function.arguments),
      })),
      end,
      inputTokens: usage?.prompt_tokens ?? 0,
      outputTokens: usage?.completion_tokens ?? 0,
    },
  };
}

/** The `data:` payloads of a server-sent event stream, up to `[DONE]`. */
async function* sseData(body: ReadableStream<Uint8Array>): AsyncGenerator<string> {
  const decoder = new TextDecoder();
  let rest = "";
  for await (const bytes of body as unknown as AsyncIterable<Uint8Array>) {
    rest += decoder.decode(bytes, { stream: true });
    const lines = rest.split(/\r?\n/);
    rest = lines.pop() ?? "";
    for (const line of lines) {
      if (!line.startsWith("data:")) continue;
      const data = line.slice(5).trim();
      if (data === "[DONE]") return;
      if (data) yield data;
    }
  }
}

/**
 * Some open models think out loud in a `<think>` block before they answer.
 * This passes on what comes after it, holding back only until it's clear
 * whether there is one.
 */
function withoutThinking(onText: (text: string) => void) {
  const OPEN = "<think>";
  const CLOSE = "</think>";
  let held = "";
  let state: "unsure" | "thinking" | "answering" = "unsure";
  return {
    push(text: string) {
      if (state === "answering") return onText(text);
      held += text;
      if (state === "unsure") {
        const start = held.trimStart();
        if (start.startsWith(OPEN)) state = "thinking";
        else if (!OPEN.startsWith(start)) {
          state = "answering";
          return onText(held);
        }
      }
      const closed = held.indexOf(CLOSE);
      if (state === "thinking" && closed !== -1) {
        state = "answering";
        const answer = held.slice(closed + CLOSE.length).trimStart();
        if (answer) onText(answer);
      }
    },
    /** The stream is over: a short answer may still be held back. */
    end() {
      if (state === "unsure" && held) onText(held);
    },
  };
}
