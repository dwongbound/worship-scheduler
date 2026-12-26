import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  blankAnswer,
  chatKey,
  forgetChats,
  loadChat,
  saveChat,
  settleOpen,
  toTurns,
  withEvent,
  type AssistantMessage,
  type Message,
} from "@/lib/assistant/chat";
import type { AssistantEvent, Suggestion } from "@/lib/assistant/protocol";

const suggestion = (id: string): Suggestion => ({
  id,
  label: `Do ${id}`,
  change: { do: "my.free", dates: ["2027-01-10"] },
});
const answer = (...events: AssistantEvent[]) => events.reduce(withEvent, blankAnswer("a"));
const asked = (text: string): Message => ({ id: text, from: "person", text });

describe("withEvent", () => {
  it("joins words, and starts again after a move", () => {
    const begun = answer({ type: "text", text: " Here" }, { type: "text", text: " it is" });
    expect(begun.parts).toEqual([{ kind: "text", text: "Here it is" }]);
    const moved: AssistantMessage = {
      ...begun,
      parts: [...begun.parts, { kind: "move", id: "m", text: "Opened Team", state: "done" }],
    };
    expect(withEvent(moved, { type: "text", text: "Done." }).parts).toHaveLength(3);
  });

  it("drops the status once words arrive", () => {
    expect(answer({ type: "status", text: "Looking" }).status).toBe("Looking");
    expect(answer({ type: "status", text: "Looking" }, { type: "text", text: "a" }).status).toBe("");
  });

  it("keeps three prompts at most and each refusal once", () => {
    const m = answer(
      { type: "next", prompts: ["1", "2", "3", "4"] },
      { type: "refused", text: "No" },
      { type: "refused", text: "No" }
    );
    expect(m.next).toEqual(["1", "2", "3"]);
    expect(m.refused).toEqual(["No"]);
  });
});

describe("toTurns", () => {
  it("tells of the moves made and what became of each change", () => {
    const m = answer(
      { type: "text", text: "Sure." },
      { type: "change", suggestion: suggestion("x") },
      { type: "change", suggestion: suggestion("y") }
    );
    m.parts.push({ kind: "move", id: "m", text: "Opened Team", state: "done" });
    m.items[0].state = "applied";
    const turns = toTurns(settleOpen([asked("Go"), { ...m, state: "done" }, asked("And?")]));
    expect(turns).toEqual([
      { from: "person", text: "Go" },
      {
        from: "assistant",
        text: "Sure.\n[Opened Team]",
        changes: [
          { label: "Do x", outcome: "applied" },
          { label: "Do y", outcome: "dismissed" },
        ],
      },
      { from: "person", text: "And?" },
    ]);
  });

  it("leaves out an answer that failed", () => {
    expect(toTurns([asked("Go"), { ...answer({ type: "error", text: "Down" }) }])).toEqual([
      { from: "person", text: "Go" },
    ]);
  });
});

describe("keeping the conversation", () => {
  const kept = new Map<string, string>();
  beforeEach(() => {
    kept.clear();
    const store = {
      getItem: (k: string) => kept.get(k) ?? null,
      setItem: (k: string, v: string) => {
        kept.set(k, v);
        (store as Record<string, unknown>)[k] = v;
      },
      removeItem: (k: string) => {
        kept.delete(k);
        delete (store as Record<string, unknown>)[k];
      },
    };
    vi.stubGlobal("sessionStorage", store);
  });
  afterEach(() => vi.unstubAllGlobals());

  it("keeps one per person and org, and forgets them all at once", () => {
    saveChat(chatKey("ada", "one"), [asked("Hi")]);
    kept.set("other", "stays");
    expect(loadChat(chatKey("ada", "one"))).toEqual([asked("Hi")]);
    expect(loadChat(chatKey("ada", "two"))).toEqual([]);
    expect(loadChat(chatKey("bo", "one"))).toEqual([]);
    forgetChats();
    expect([...kept.keys()]).toEqual(["other"]);
  });

  it("comes back from a reload with nothing in flight", () => {
    const m = answer({ type: "change", suggestion: suggestion("x") });
    m.items[0].state = "applying";
    m.parts.push({ kind: "move", id: "m", text: "Opening Team", state: "running" });
    saveChat("assistant-chat:k", [m]);
    const [back] = loadChat("assistant-chat:k") as AssistantMessage[];
    expect(back.state).toBe("stopped");
    expect(back.items[0].state).toBe("failed");
    expect(back.parts[0]).toMatchObject({ state: "skipped" });
  });

  it("starts empty when the store can't be read", () => {
    vi.stubGlobal("sessionStorage", {
      getItem: () => {
        throw new Error("blocked");
      },
    });
    expect(loadChat("assistant-chat:k")).toEqual([]);
  });
});
