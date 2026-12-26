"use client";
// The conversation itself: asking, reading the answer as it streams, moving the
// screen when it says to, and applying what the person agrees to. Its state
// lives in the assistant alone, so nothing on the page renders while it talks.
import { useCallback, useEffect, useRef, useState } from "react";
import {
  AVAILABILITY_CHANGED_EVENT,
  SWAPS_CHANGED_EVENT,
  TEAMS_CHANGED_EVENT,
} from "@/components/Navbar";
import { applyChange, send as sendCall, type ApplyScope } from "@/lib/assistant/apply";
import {
  blankAnswer,
  loadChat,
  saveChat,
  settleOpen,
  toTurns,
  withEvent,
  type AssistantMessage,
  type ChatItem,
  type Message,
  type MovePart,
} from "@/lib/assistant/chat";
import type { AssistantRequest, Change, PlanChange, ScreenAction } from "@/lib/assistant/protocol";
import {
  CantMove,
  describeMove,
  describeScreen,
  planDesk,
  refreshScreens,
  runMove,
  stagedOver,
  whenReviewCloses,
  type Shell,
} from "@/lib/assistant/screen";
import { readEvents } from "@/lib/assistant/stream";
import type { Call } from "@/lib/assistant/undo";
import { forgetPages } from "@/lib/pageCache";

const UNREACHABLE = "Couldn't reach the assistant.";
const CUT_OFF = "The answer was cut off.";

/** The latest changes applied, while they can still be taken back. */
interface Undoable {
  messageId: string;
  ids: string[];
  /** Part of it is staged on the review, and goes when that closes. */
  onPlan: boolean;
  /** Resolves to why it couldn't, or null. */
  run: () => Promise<string | null>;
}

interface ChatContext {
  /** Where this conversation is kept (lib/assistant/chat.ts chatKey). */
  storeKey: string;
  /** The org a question is about, "all" included. */
  orgId: string;
  scope: ApplyScope;
  shell: Omit<Shell, "ask">;
  /** Said to a screen reader. */
  announce: (text: string) => void;
}

const isPlan = (change: Change): change is PlanChange => change.do.startsWith("plan.");

/** The navbar's dots and the page behind both catch up with what changed. */
async function showChanges(changes: Change[]): Promise<void> {
  forgetPages();
  const events = new Set(
    changes.map((c) => {
      if (c.do.startsWith("team.")) return TEAMS_CHANGED_EVENT;
      if (/^my\.(block|free)/.test(c.do)) return AVAILABILITY_CHANGED_EVENT;
      return SWAPS_CHANGED_EVENT;
    })
  );
  for (const name of events) window.dispatchEvent(new Event(name));
  await refreshScreens();
}

export function useChat(context: ChatContext) {
  const { storeKey } = context;
  const [messages, setMessages] = useState<Message[]>(() => loadChat(storeKey));
  const [answering, setAnswering] = useState(false);
  const [applying, setApplying] = useState(false);
  const [undoable, setUndoable] = useState<Undoable | null>(null);

  // What async work reads: the state of now, not of the render it began in.
  const latest = useRef(context);
  latest.current = context;
  const shown = useRef(messages);
  const request = useRef<AbortController | null>(null);
  const reply = useRef<((yes: boolean) => void) | null>(null);
  const busy = useRef(false);

  const show = useCallback((next: Message[]) => {
    shown.current = next;
    setMessages(next);
  }, []);
  /** Change one answer. */
  const edit = useCallback(
    (id: string, change: (m: AssistantMessage) => AssistantMessage) =>
      show(shown.current.map((m) => (m.id === id && m.from === "assistant" ? change(m) : m))),
    [show]
  );

  // Another org has a conversation of its own. One that is still going when
  // the org changes caused that, so it comes along.
  const keptUnder = useRef(storeKey);
  useEffect(() => {
    if (keptUnder.current === storeKey) return;
    keptUnder.current = storeKey;
    if (busy.current) return;
    setUndoable(null);
    show(loadChat(storeKey));
  }, [storeKey, show]);
  // Kept once things settle, not on every word.
  useEffect(() => {
    if (!answering && !applying) saveChat(keptUnder.current, messages);
  }, [messages, answering, applying]);
  // A reload or a tab closed in the middle of an answer keeps what there is.
  useEffect(() => {
    const keep = () => saveChat(keptUnder.current, shown.current);
    window.addEventListener("pagehide", keep);
    return () => {
      window.removeEventListener("pagehide", keep);
      request.current?.abort();
    };
  }, []);

  useEffect(
    () => whenReviewCloses(() => setUndoable((was) => (was?.onPlan ? null : was))),
    []
  );

  /** Carry out one move and keep its line in the chat true. */
  async function move(answerId: string, partId: string, action: ScreenAction): Promise<boolean> {
    const line = (change: Partial<MovePart>) =>
      edit(answerId, (m) => ({
        ...m,
        parts: m.parts.map((p) => (p.kind === "move" && p.id === partId ? { ...p, ...change } : p)),
      }));
    const doing = describeMove(action);
    const ask = (question: string) => {
      line({ state: "asking", text: question });
      latest.current.announce(question);
      return new Promise<boolean>((resolve) => {
        reply.current = (yes) => {
          reply.current = null;
          line({ state: "running", text: doing });
          resolve(yes);
        };
      });
    };
    try {
      const text = await runMove(action, { ...latest.current.shell, ask });
      line({ state: "done", text });
      return true;
    } catch (err) {
      if (!(err instanceof CantMove)) console.error("The assistant couldn't move the screen", err);
      line({ state: "failed", text: err instanceof CantMove ? err.message : "That didn't work." });
      return false;
    }
  }

  /** Ask about the conversation so far, and fill in the answer as it comes. */
  async function answer(history: Message[]): Promise<void> {
    const id = crypto.randomUUID();
    show([...history, blankAnswer(id)]);
    busy.current = true;
    setAnswering(true);
    const abort = new AbortController();
    request.current = abort;
    const { signal } = abort;

    // Words are gathered and drawn once a frame, however fast they come.
    let waiting = "";
    let frame = 0;
    const flush = () => {
      cancelAnimationFrame(frame);
      frame = 0;
      if (!waiting) return;
      const text = waiting;
      waiting = "";
      edit(id, (m) => withEvent(m, { type: "text", text }));
    };

    // One move at a time, each on the screen the last one left. When one can't
    // be made, those after it were meant for a screen that isn't there.
    let moves = Promise.resolve(true);
    const queueMove = (action: ScreenAction) => {
      const part: MovePart = {
        kind: "move",
        id: crypto.randomUUID(),
        text: describeMove(action),
        state: "running",
      };
      edit(id, (m) => ({ ...m, status: "", parts: [...m.parts, part] }));
      moves = moves.then((ok) => {
        if (ok && !signal.aborted) return move(id, part.id, action);
        edit(id, (m) => ({
          ...m,
          parts: m.parts.map((p) => (p === part ? { ...part, state: "skipped" } : p)),
        }));
        return false;
      });
    };

    let failure = "";
    try {
      const { orgId } = latest.current;
      const res = await fetch("/api/assistant", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          orgId,
          screen: { path: window.location.pathname, ...describeScreen() },
          turns: toTurns(history),
        } satisfies AssistantRequest),
        signal,
      });
      if (!res.ok || !res.body) {
        failure = (await res.json().catch(() => null))?.error ?? UNREACHABLE;
      } else {
        const finished = await readEvents(res.body, (event) => {
          if (event.type === "text") {
            waiting += event.text;
            frame ||= requestAnimationFrame(flush);
            return;
          }
          flush();
          if (event.type === "screen") queueMove(event.action);
          else if (event.type === "error") failure = event.text;
          else edit(id, (m) => withEvent(m, event));
        });
        if (!finished) failure = CUT_OFF;
      }
    } catch {
      failure = UNREACHABLE;
    }
    flush();
    await moves;

    edit(id, (m) => {
      if (signal.aborted) return { ...m, status: "", state: "stopped" };
      if (failure) return { ...m, status: "", state: "failed", error: failure };
      return { ...m, status: "", state: "done" };
    });
    busy.current = false;
    setAnswering(false);
    latest.current.announce(signal.aborted ? "Stopped" : failure || spoken(id));
  }

  /** A finished answer in one breath, for a screen reader. */
  function spoken(id: string): string {
    const m = shown.current.find((x) => x.id === id);
    if (m?.from !== "assistant") return "";
    const words = m.parts.map((p) => p.text.replace(/\*\*|^\s*[-*] /gm, ""));
    if (m.items.length > 0) words.push(`${m.items.length} suggested, waiting for you.`);
    return words.join(" ");
  }

  function send(text: string): void {
    if (busy.current || !text.trim()) return;
    void answer([
      ...settleOpen(shown.current),
      { id: crypto.randomUUID(), from: "person", text: text.trim() },
    ]);
  }

  /** The last question again, in place of the answer it got. */
  function retry(): void {
    if (busy.current) return;
    const at = shown.current.findLastIndex((m) => m.from === "person");
    if (at >= 0) void answer(shown.current.slice(0, at + 1));
  }

  function stop(): void {
    request.current?.abort();
    reply.current?.(false);
  }

  function clear(): void {
    stop();
    setUndoable(null);
    show([]);
  }

  const setItems = (messageId: string, ids: string[], change: Partial<ChatItem>) =>
    edit(messageId, (m) => ({
      ...m,
      items: m.items.map((i) => (ids.includes(i.suggestion.id) ? { ...i, ...change } : i)),
    }));

  /** Do these, one after another, and say how each one went. */
  async function apply(messageId: string, ids: string[]): Promise<void> {
    const message = shown.current.find((m) => m.id === messageId);
    if (message?.from !== "assistant" || busy.current) return;
    const picked = message.items.map((i) => i.suggestion).filter((s) => ids.includes(s.id));
    busy.current = true;
    setApplying(true);
    setUndoable(null);
    setItems(messageId, ids, { state: "applying", note: undefined });

    const saved: { change: Change; back: Call[] }[] = [];
    const undoIds: string[] = [];
    const undoPlan = applyPlan(messageId, picked, undoIds);
    let failed = 0;
    for (const { id, change } of picked) {
      if (isPlan(change)) continue;
      try {
        if (change.do.startsWith("set.") && stagedOver()) {
          throw new Error("Save or close what's open first.");
        }
        const back = await applyChange(change, latest.current.scope);
        saved.push({ change, back });
        if (back.length > 0) undoIds.push(id);
        setItems(messageId, [id], { state: "applied" });
      } catch (err) {
        failed++;
        const note = err instanceof Error ? err.message : "That didn't go through.";
        setItems(messageId, [id], { state: "failed", note });
      }
    }
    if (saved.length > 0) await showChanges(saved.map((s) => s.change));
    if (undoIds.length > 0) {
      setUndoable({
        messageId,
        ids: undoIds,
        onPlan: !!undoPlan,
        run: async () => {
          if (undoPlan && !undoPlan()) return "The plan has changed since.";
          return takeBack(saved);
        },
      });
    }
    busy.current = false;
    setApplying(false);
    latest.current.announce(failed > 0 ? `${failed} didn't go through` : "Applied");
  }

  /** Stage the plan's share of a card in the review, as one step to undo. */
  function applyPlan(
    messageId: string,
    picked: ChatItem["suggestion"][],
    undoIds: string[]
  ): (() => boolean) | null {
    const mine = picked.flatMap((s) => (isPlan(s.change) ? [{ id: s.id, change: s.change }] : []));
    if (mine.length === 0) return null;
    const desk = planDesk();
    const result = desk?.apply(mine.map((s) => s.change));
    mine.forEach(({ id }, i) => {
      if (result?.applied[i]) {
        undoIds.push(id);
        setItems(messageId, [id], { state: "applied" });
      } else {
        const note = desk ? "The plan has changed since." : "The review isn't open any more.";
        setItems(messageId, [id], { state: "failed", note });
      }
    });
    return result && undoIds.length > 0 ? result.undo : null;
  }

  /** Put saved changes back, the last one first. */
  async function takeBack(saved: { change: Change; back: Call[] }[]): Promise<string | null> {
    let problem: string | null = null;
    try {
      for (const { back } of [...saved].reverse()) for (const call of back) await sendCall(call);
    } catch (err) {
      problem = err instanceof Error ? err.message : "That didn't go through.";
    }
    if (saved.length > 0) await showChanges(saved.map((s) => s.change));
    return problem;
  }

  async function undo(): Promise<void> {
    if (!undoable || busy.current) return;
    const { messageId, ids, run } = undoable;
    busy.current = true;
    setApplying(true);
    const problem = await run();
    setUndoable(null);
    setItems(
      messageId,
      ids,
      problem ? { note: `Couldn't undo. ${problem}` } : { state: "undone", note: undefined }
    );
    busy.current = false;
    setApplying(false);
    latest.current.announce(problem ? "Couldn't undo" : "Undone");
  }

  return {
    messages,
    answering,
    applying,
    undoable,
    send,
    retry,
    stop,
    clear,
    apply,
    dismiss: (messageId: string, ids: string[]) =>
      setItems(messageId, ids, { state: "dismissed" }),
    undo,
    /** Answer the question a move is waiting on. */
    answerAsk: (yes: boolean) => reply.current?.(yes),
  };
}

export type Chat = ReturnType<typeof useChat>;
