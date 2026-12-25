"use client";
// Whether Auto schedule has an AI behind it (an API key is set on the server).
// Null while that's unknown, so nothing flashes a claim it may take back.
// Asked once per org and shared: three screens want to know, and the answer
// only changes with a deploy.
import { useEffect, useState } from "react";

const answers = new Map<string, Promise<boolean>>();

function askReady(orgId: string): Promise<boolean> {
  let answer = answers.get(orgId);
  if (!answer) {
    answer = fetch("/api/admin/ai-schedule", { headers: { "x-org-id": orgId } })
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error("not ok"))))
      .then((d) => d.ready === true);
    // A failed ask is forgotten, so the next screen asks again.
    answer.catch(() => answers.delete(orgId));
    answers.set(orgId, answer);
  }
  return answer;
}

export function useAiReady(orgId: string | null | undefined): boolean | null {
  const [ready, setReady] = useState<boolean | null>(null);
  useEffect(() => {
    setReady(null);
    if (!orgId) return;
    let cancelled = false;
    askReady(orgId)
      .then((r) => !cancelled && setReady(r))
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [orgId]);
  return ready;
}
