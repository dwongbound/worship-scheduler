// The browser's side of the AI pass: send a draft, get back checked edits.
// Shared by the review workspace and the set detail modal. Throws with a
// sentence to show; the caller keeps the draft it already has either way.
import type { AiEdit, AiReport, AiSet } from "./aiSchedule";

export async function requestAiSchedule(
  orgId: string,
  sets: AiSet[],
  signal: AbortSignal
): Promise<{ edits: AiEdit[]; report: AiReport }> {
  const res = await fetch("/api/admin/ai-schedule", {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-org-id": orgId },
    body: JSON.stringify({ sets }),
    signal,
  });
  const data = await res.json().catch(() => null);
  if (!res.ok || !Array.isArray(data?.edits) || !data.report) {
    throw new Error(data?.error ?? "AI couldn't be reached. Try again in a minute.");
  }
  return data;
}
