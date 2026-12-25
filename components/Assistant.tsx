"use client";
// The assistant: a sparkle in the bottom right corner that opens a small chat
// about the page it's on. It suggests changes and the admin applies them, so
// nothing moves on a typed sentence alone (lib/assistant.ts).
//
// Computers only (`lg`, where the desktop layout starts), and only when an AI is
// connected: without one this renders nothing. A page puts one of these at its
// end and hands over what it knows and how to apply a change; the conversation
// lives as long as that page does.
import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { orgHeaders } from "@/lib/api";
import type { AssistantAnswer, AssistantView, ChatTurn, Suggestion } from "@/lib/assistant";
import { useAiReady } from "./useAiReady";
import AiIcon from "./common/AiIcon";
import Button from "./common/Button";
import LoadingDots from "./common/LoadingDots";

interface Turn<A> {
  from: ChatTurn["from"];
  text: string;
  suggestions?: Suggestion<A>[];
  refused?: string[];
  /** Absent while its suggestions still wait for an answer. */
  outcome?: ChatTurn["outcome"];
  /** What applying them came to, when it wasn't simply all of them. */
  note?: string;
  failed?: boolean;
}

interface AssistantProps<A> {
  orgId: string | null | undefined;
  view: AssistantView;
  /** What the page knows that the server doesn't, read when a message is sent. */
  context?: () => Record<string, unknown>;
  /** Do it. Resolves to a sentence when some of it couldn't be done. */
  onApply: (suggestions: Suggestion<A>[]) => Promise<string | null> | string | null;
  /** Things to try, shown before the first message. */
  examples: string[];
  /** Sit above a full-size modal and clear of its footer. */
  inModal?: boolean;
}

export default function Assistant<A>({
  orgId,
  view,
  context,
  onApply,
  examples,
  inModal = false,
}: AssistantProps<A>) {
  const ready = useAiReady(orgId);
  const [open, setOpen] = useState(false);
  const [turns, setTurns] = useState<Turn<A>[]>([]);
  const [draft, setDraft] = useState("");
  const [thinking, setThinking] = useState(false);
  const [applying, setApplying] = useState(false);
  const abort = useRef<AbortController | null>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const log = useRef<HTMLDivElement>(null);

  // Leaving the page, or switching org, ends the conversation it was about.
  useEffect(() => {
    setTurns([]);
    setThinking(false);
    return () => abort.current?.abort();
  }, [orgId]);
  useEffect(() => {
    if (open) input.current?.focus();
  }, [open]);
  useEffect(() => {
    log.current?.scrollTo({ top: log.current.scrollHeight });
  }, [turns, thinking, open]);

  if (!ready || !orgId) return null;
  const busy = thinking || applying;

  async function send(message: string) {
    const text = message.trim();
    if (!text || busy || !orgId) return;
    // Moving on without applying the last suggestions is a no to them: they
    // were about the page as it was then.
    const history: Turn<A>[] = [
      ...turns.map((t) => (t.suggestions && !t.outcome ? { ...t, outcome: "dismissed" as const } : t)),
      { from: "admin", text },
    ];
    setTurns(history);
    setDraft("");
    setThinking(true);
    const request = new AbortController();
    abort.current = request;
    let answer: Turn<A>;
    try {
      const res = await fetch("/api/admin/assistant", {
        method: "POST",
        headers: { "Content-Type": "application/json", ...orgHeaders(orgId) },
        body: JSON.stringify({
          view,
          ...context?.(),
          turns: history
            .filter((t) => !t.failed)
            .map((t) => ({
              from: t.from,
              text: t.text,
              suggested: t.suggestions?.map((s) => s.label),
              outcome: t.outcome,
            })),
        }),
        signal: request.signal,
      });
      const data: (AssistantAnswer<A> & { error?: string }) | null = await res
        .json()
        .catch(() => null);
      if (!res.ok || !data?.reply) throw new Error(data?.error);
      answer = {
        from: "assistant",
        text: data.reply,
        suggestions: data.suggestions.length > 0 ? data.suggestions : undefined,
        refused: data.refused,
      };
    } catch (err) {
      if (request.signal.aborted) return;
      const why = err instanceof Error && err.name === "Error" ? err.message : "";
      answer = {
        from: "assistant",
        text: why || "The assistant couldn't be reached. Try again in a minute.",
        failed: true,
      };
    }
    setTurns([...history, answer]);
    setThinking(false);
  }

  const settle = (at: number, change: Partial<Turn<A>>) =>
    setTurns((all) => all.map((t, i) => (i === at ? { ...t, ...change } : t)));

  async function apply(at: number, suggestions: Suggestion<A>[]) {
    setApplying(true);
    let note: string | null;
    try {
      note = await onApply(suggestions);
    } catch {
      note = "Something went wrong. Check the page before trying again.";
    }
    settle(at, { outcome: "applied", note: note ?? undefined });
    setApplying(false);
    input.current?.focus();
  }

  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key !== "Escape") return;
    // Every Modal closes on Escape too, and one may be underneath.
    e.stopPropagation();
    setOpen(false);
  };

  // Modals live at the end of <body>, so to sit on top of one this has to too.
  const place = (node: ReactNode) => (inModal ? createPortal(node, document.body) : node);

  const corner = `fixed right-6 hidden ${inModal ? "bottom-24 z-50" : "bottom-6 z-40"}`;

  if (!open) {
    return place(
      <button
        type="button"
        data-assistant
        aria-label="Open assistant"
        title="Ask, or change something on this page"
        onClick={() => setOpen(true)}
        className={`${corner} h-12 w-12 items-center justify-center rounded-full bg-indigo-600 text-white shadow-lg ring-1 ring-black/10 hover:bg-indigo-700 lg:flex`}
      >
        <AiIcon className="h-6 w-6" />
      </button>
    );
  }

  return place(
    <section
      data-assistant
      aria-label="Assistant"
      onKeyDown={onKeyDown}
      className={`${corner} h-[34rem] max-h-[calc(100dvh-9rem)] w-96 flex-col overflow-hidden rounded-xl border border-gray-200 bg-white shadow-2xl dark:border-gray-700 dark:bg-gray-800 lg:flex`}
    >
      <header className="flex items-center gap-2 border-b border-gray-200 px-4 py-2 dark:border-gray-700">
        <AiIcon className="h-4 w-4 text-indigo-600 dark:text-indigo-400" />
        <h2 className="font-semibold">Assistant</h2>
        <button
          type="button"
          aria-label="Close assistant"
          onClick={() => setOpen(false)}
          className="-mr-2 ml-auto flex h-9 w-9 items-center justify-center rounded-lg text-gray-600 hover:bg-gray-100 dark:text-gray-300 dark:hover:bg-gray-700"
        >
          <svg viewBox="0 0 24 24" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth={2.25} strokeLinecap="round" aria-hidden="true">
            <path d="M6 6l12 12M18 6L6 18" />
          </svg>
        </button>
      </header>

      <div ref={log} role="log" className="min-h-0 flex-1 space-y-3 overflow-y-auto overscroll-contain p-4 text-sm">
        {turns.length === 0 && (
          <>
            <p className="text-gray-600 dark:text-gray-400">
              Ask about this page, or say what to change. You approve every change.
            </p>
            {examples.map((example) => (
              <button
                key={example}
                type="button"
                onClick={() => send(example)}
                className="block w-full rounded-lg border border-gray-200 px-3 py-2 text-left hover:bg-gray-50 dark:border-gray-700 dark:hover:bg-gray-700/50"
              >
                {example}
              </button>
            ))}
          </>
        )}
        {turns.map((turn, i) =>
          turn.from === "admin" ? (
            <p key={i} className="ml-10 w-fit max-w-full justify-self-end whitespace-pre-wrap break-words rounded-2xl rounded-br-sm bg-indigo-600 px-3 py-2 text-white">
              {turn.text}
            </p>
          ) : (
            <div key={i} className="space-y-2">
              <p
                className={`mr-6 w-fit max-w-full whitespace-pre-wrap break-words rounded-2xl rounded-bl-sm px-3 py-2 ${
                  turn.failed
                    ? "bg-amber-50 text-amber-800 dark:bg-amber-900/30 dark:text-amber-200"
                    : "bg-gray-100 dark:bg-gray-700"
                }`}
              >
                {turn.text}
              </p>
              {turn.refused && turn.refused.length > 0 && (
                <ul className="space-y-1 px-1 text-xs text-amber-700 dark:text-amber-300">
                  {turn.refused.map((r) => (
                    <li key={r}>{r}</li>
                  ))}
                </ul>
              )}
              {turn.suggestions && (
                <Suggestions
                  suggestions={turn.suggestions}
                  outcome={turn.outcome}
                  note={turn.note}
                  applying={applying}
                  onApply={() => apply(i, turn.suggestions!)}
                  onDismiss={() => settle(i, { outcome: "dismissed" })}
                />
              )}
            </div>
          )
        )}
        {thinking && <LoadingDots size="sm" label="Thinking" className="px-2 text-gray-500" />}
      </div>

      <form
        onSubmit={(e) => {
          e.preventDefault();
          void send(draft);
        }}
        className="flex items-end gap-2 border-t border-gray-200 p-3 dark:border-gray-700"
      >
        <textarea
          ref={input}
          rows={2}
          maxLength={2000}
          value={draft}
          aria-label="Message the assistant"
          placeholder="Ask or change something"
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            // Enter sends, Shift+Enter is a new line. Not while an input
            // method is still composing a character: that Enter picks it.
            if (e.key !== "Enter" || e.shiftKey || e.nativeEvent.isComposing) return;
            e.preventDefault();
            void send(draft);
          }}
          className="min-w-0 flex-1 resize-none rounded-lg border border-gray-300 bg-white px-3 py-2 text-sm dark:border-gray-600 dark:bg-gray-900"
        />
        <Button type="submit" disabled={busy || !draft.trim()}>
          Send
        </Button>
      </form>
    </section>
  );
}

/** The changes under an answer, and the two buttons that settle them. */
function Suggestions({
  suggestions,
  outcome,
  note,
  applying,
  onApply,
  onDismiss,
}: {
  suggestions: Suggestion<unknown>[];
  outcome?: ChatTurn["outcome"];
  note?: string;
  applying: boolean;
  onApply: () => void;
  onDismiss: () => void;
}) {
  const danger = suggestions.some((s) => s.danger);
  return (
    <div
      className={`rounded-lg border p-3 ${
        danger && !outcome
          ? "border-red-300 dark:border-red-500/50"
          : "border-indigo-200 dark:border-indigo-500/40"
      } ${outcome === "dismissed" ? "opacity-60" : ""}`}
    >
      <ul className="max-h-48 space-y-1.5 overflow-y-auto">
        {suggestions.map((s, i) => (
          <li key={i}>
            {s.label}
            {s.warning && (
              <span className="block text-xs text-amber-700 dark:text-amber-300">⚠ {s.warning}</span>
            )}
          </li>
        ))}
      </ul>
      {outcome ? (
        <p role="status" className="mt-2 text-xs font-medium text-gray-600 dark:text-gray-400">
          {outcome === "applied" ? (note ?? "Applied") : "Not applied"}
        </p>
      ) : (
        <div className="mt-3 flex justify-end gap-2">
          <Button size="sm" variant="secondary" onClick={onDismiss} disabled={applying}>
            Dismiss
          </Button>
          <Button size="sm" variant={danger ? "danger" : "primary"} onClick={onApply} loading={applying}>
            {suggestions.length > 1 ? "Apply all" : "Apply"}
          </Button>
        </div>
      )}
    </div>
  );
}
