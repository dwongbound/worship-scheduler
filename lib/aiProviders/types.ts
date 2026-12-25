// What every AI provider adapter takes and gives back, so lib/aiScheduleClient.ts
// can swap one "brain" for another without the rest of the app noticing.
// An adapter gets the finished prompt (instructions + plan + the JSON Schema
// the answer must match) and returns the parsed JSON or a reason in words.
// Adapters never throw.

export interface AiRequest {
  /** The stable instructions (lib/aiSchedule.ts AI_SYSTEM_PROMPT). */
  system: string;
  /** The plan, as text. */
  user: string;
  /** The answer's JSON Schema (closed, every property required). */
  schema: Record<string, unknown>;
  /** A short name for the schema, for providers that want one. */
  schemaName: string;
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
