// What every AI provider adapter takes and gives back, so lib/aiScheduleClient.ts
// can swap one "brain" for another without the rest of the app noticing.
// An adapter gets the finished prompt (instructions + conversation + the JSON
// Schema the answer must match) and returns the parsed JSON or a reason in
// words. Adapters never throw. Used by AI scheduling AND the chat assistant.

export interface AiMessage {
  role: "user" | "assistant";
  content: string;
}

export interface AiRequest {
  /** The stable instructions (cached where the provider supports it). */
  system: string;
  /** The conversation, oldest first, ending with a user message. */
  messages: AiMessage[];
  /** The answer's JSON Schema (closed, every property required). */
  schema: Record<string, unknown>;
  /** A short name for the schema, for providers that want one. */
  schemaName: string;
  /** Answer budget. Default 32000 (a long schedule is a long answer). */
  maxTokens?: number;
  /** Added to the "answer was cut off" reason, e.g. "Try a shorter window." */
  tooLongHint?: string;
}

/** The reason given when an answer runs out of room. */
export function cutOffReason(req: AiRequest): string {
  return `The AI's answer was cut off before it finished.${req.tooLongHint ? ` ${req.tooLongHint}` : ""}`;
}

export type AiCallResult =
  | {
      ok: true;
      output: unknown;
      model: string;
      usage: { inputTokens: number; outputTokens: number };
    }
  | { ok: false; reason: string };

/** Parse a model's text answer as JSON, tolerating a ```json fence around it. */
export function parseJsonAnswer(text: string): unknown | undefined {
  const trimmed = text.trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "");
  try {
    return JSON.parse(trimmed);
  } catch {
    return undefined;
  }
}
