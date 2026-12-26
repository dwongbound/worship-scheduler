// The conversation in the assistant's panel, as data: what a message holds,
// what each piece of an answer does to it, what the server is told about it,
// and where it is kept. Pure apart from sessionStorage, so it is unit-tested.
import type { AssistantEvent, ChatTurn, Suggestion } from "./protocol";

/** What became of one suggested change. */
export type ItemState = "open" | "applying" | "applied" | "failed" | "dismissed" | "undone";

export interface ChatItem {
  suggestion: Suggestion;
  state: ItemState;
  /** Why it failed. */
  note?: string;
}

/** A move of the screen, as the small line that tells of it. */
export interface MovePart {
  kind: "move";
  id: string;
  text: string;
  state: "running" | "asking" | "done" | "failed" | "skipped";
}

export type Part = { kind: "text"; text: string } | MovePart;

export interface PersonMessage {
  id: string;
  from: "person";
  text: string;
}

export interface AssistantMessage {
  id: string;
  from: "assistant";
  /** Words and moves, in the order they came. */
  parts: Part[];
  items: ChatItem[];
  refused: string[];
  next: string[];
  /** What it's busy with, until the words arrive. */
  status: string;
  state: "answering" | "done" | "stopped" | "failed";
  /** Why it failed, in words for the person. */
  error?: string;
}

export type Message = PersonMessage | AssistantMessage;

/** An answer with nothing in it yet. */
export function blankAnswer(id: string): AssistantMessage {
  return {
    id,
    from: "assistant",
    parts: [],
    items: [],
    refused: [],
    next: [],
    status: "",
    state: "answering",
  };
}

/** The answer after one more event. Moves and endings are the caller's. */
export function withEvent(m: AssistantMessage, event: AssistantEvent): AssistantMessage {
  switch (event.type) {
    case "text": {
      const last = m.parts.at(-1);
      const parts: Part[] =
        last?.kind === "text"
          ? [...m.parts.slice(0, -1), { kind: "text", text: last.text + event.text }]
          : [...m.parts, { kind: "text", text: event.text.trimStart() }];
      return { ...m, parts, status: "" };
    }
    case "status":
      return { ...m, status: event.text };
    case "change":
      return { ...m, items: [...m.items, { suggestion: event.suggestion, state: "open" }] };
    case "refused":
      return m.refused.includes(event.text) ? m : { ...m, refused: [...m.refused, event.text] };
    case "next":
      return { ...m, next: event.prompts.slice(0, 3) };
    case "error":
      return { ...m, state: "failed", error: event.text };
    default:
      return m;
  }
}

/** Changes nobody answered are a no once the conversation moves on. */
export function settleOpen(messages: Message[]): Message[] {
  return messages.map((m) => {
    if (m.from === "person" || !m.items.some((i) => i.state === "open")) return m;
    return {
      ...m,
      items: m.items.map((i) => (i.state === "open" ? { ...i, state: "dismissed" as const } : i)),
    };
  });
}

/** How many past messages go along with a question. */
const TURNS_SENT = 24;

/** The conversation as the server reads it. */
export function toTurns(messages: Message[]): ChatTurn[] {
  return messages.slice(-TURNS_SENT).flatMap((m): ChatTurn[] => {
    if (m.from === "person") return [{ from: "person", text: m.text }];
    if (m.state === "failed" && m.items.length === 0) return [];
    const text = m.parts
      .map((p) => (p.kind === "text" ? p.text.trim() : `[${p.text}]`))
      .filter(Boolean)
      .join("\n");
    const changes = m.items.flatMap(({ suggestion, state }) =>
      state === "applied" || state === "dismissed" || state === "failed" || state === "undone"
        ? [{ label: suggestion.label, outcome: state }]
        : []
    );
    if (!text && changes.length === 0) return [];
    return [{ from: "assistant", text, ...(changes.length > 0 && { changes }) }];
  });
}

// ── Keeping it ────────────────────────────────────────────────────────────

const PREFIX = "assistant-chat:";
/** Enough to scroll back through without filling the tab's storage. */
const KEPT = 60;

/** One conversation per person and org. */
export const chatKey = (userId: string, orgId: string) => `${PREFIX}${userId}:${orgId}`;

/** The kept conversation, or none. Whatever a reload cut short is stopped. */
export function loadChat(key: string): Message[] {
  try {
    const kept = JSON.parse(sessionStorage.getItem(key) ?? "[]") as Message[];
    return kept.map((m) => (m.from === "assistant" ? unfreeze(m) : m));
  } catch {
    return [];
  }
}

/** An answer the page was reloaded under, with nothing left in flight. */
function unfreeze(m: AssistantMessage): AssistantMessage {
  return {
    ...m,
    state: m.state === "answering" ? "stopped" : m.state,
    parts: m.parts.map((p) =>
      p.kind === "move" && (p.state === "running" || p.state === "asking")
        ? { ...p, state: "skipped" }
        : p
    ),
    // It may or may not have landed, and only the page can say.
    items: m.items.map((i) =>
      i.state === "applying"
        ? { ...i, state: "failed", note: "Interrupted. Check the page." }
        : i
    ),
  };
}

/** Keep the conversation for this tab. A full or blocked store is no loss. */
export function saveChat(key: string, messages: Message[]): void {
  try {
    if (messages.length === 0) sessionStorage.removeItem(key);
    else sessionStorage.setItem(key, JSON.stringify(messages.slice(-KEPT)));
  } catch {
    // Private mode, or no room: the conversation lives as long as the page.
  }
}

/** Signing out: nobody's conversation is left behind. */
export function forgetChats(): void {
  try {
    for (const key of Object.keys(sessionStorage)) {
      if (key.startsWith(PREFIX)) sessionStorage.removeItem(key);
    }
  } catch {
    // Nothing could have been kept either.
  }
}
