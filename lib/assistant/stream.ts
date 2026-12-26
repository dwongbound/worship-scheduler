// Reading the assistant's answer as it arrives: one JSON object per line
// (NDJSON), cut wherever the network happened to cut it.
import type { AssistantEvent } from "./protocol";

/** Turns chunks of text into whole events, holding back a half-sent line. */
export function eventSplitter(): (chunk: string) => AssistantEvent[] {
  let held = "";
  return (chunk) => {
    const lines = (held + chunk).split("\n");
    held = lines.pop() ?? "";
    return lines.flatMap(parseLine);
  };
}

/** One line as an event. A line that isn't one is skipped, not fatal. */
function parseLine(line: string): AssistantEvent[] {
  if (!line.trim()) return [];
  try {
    const event = JSON.parse(line);
    return typeof event?.type === "string" ? [event] : [];
  } catch {
    return [];
  }
}

/**
 * Hands over each event of an answer as it lands. Resolves to whether the
 * answer really finished, since a dropped connection ends the same way.
 */
export async function readEvents(
  body: ReadableStream<Uint8Array>,
  onEvent: (event: AssistantEvent) => void
): Promise<boolean> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  const split = eventSplitter();
  let finished = false;
  for (;;) {
    const { done, value } = await reader.read();
    // The newline flushes a last line sent without one.
    const text = done ? `${decoder.decode()}\n` : decoder.decode(value, { stream: true });
    for (const event of split(text)) {
      if (event.type === "done" || event.type === "error") finished = true;
      onEvent(event);
    }
    if (done) return finished;
  }
}
