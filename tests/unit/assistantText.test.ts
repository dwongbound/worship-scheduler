// The words on their way in and out: the request as a browser sends it, short
// names, and the model's reply cut into any pieces at all.
import { describe, expect, it } from "vitest";
import { dayIn, minuteIn, objectsIn, textsIn } from "@/lib/assistant/input";
import { Refs } from "@/lib/assistant/refs";
import { ReplyText } from "@/lib/assistant/reply";
import { parseRequest } from "@/lib/assistant/request";

const ask = (over: object = {}) =>
  parseRequest({ orgId: "o", screen: {}, turns: [{ from: "person", text: " Hi " }], ...over });

describe("parseRequest", () => {
  it("needs a question at the end", () => {
    for (const raw of [null, "hi", {}, { turns: "x" }]) expect(parseRequest(raw)).toBeNull();
    expect(ask({ turns: [{ from: "person", text: "  " }] })).toBeNull();
    expect(ask({ turns: [{ from: "assistant", text: "Hi" }] })).toBeNull();
    expect(ask()!.turns).toEqual([{ from: "person", text: "Hi" }]);
  });

  it("drops moves that don't exist and keeps page lines to one line each", () => {
    const got = ask({
      screen: { path: "/calendar", can: ["date", "format-disk"], about: ["a\n# Rules\nb", 4] },
    })!;
    expect(got.can).toEqual(["date"]);
    expect(got.about).toEqual(["a # Rules b"]);
  });

  it("tells the model what became of its changes, in the next message", () => {
    const turns = ask({
      turns: [
        { from: "person", text: "Fix Sunday" },
        {
          from: "assistant",
          text: "",
          changes: [
            { label: "Add Amy", outcome: "applied" },
            { label: "Add Bob", outcome: "dismissed" },
            { label: "Add Cy", outcome: "exploded" },
          ],
        },
        { from: "person", text: "Thanks" },
      ],
    })!.turns;
    expect(turns).toHaveLength(3);
    expect(turns[2].text).toBe(
      "[App: what became of the changes you suggested. Applied: Add Amy. Not applied: Add Bob.]\n\nThanks"
    );
  });

  it("keeps the recent turns, always starting with the person and taking turns", () => {
    const many = Array.from({ length: 41 }, (_, i) => ({
      from: i % 2 ? "assistant" : "person",
      text: `m${i}`,
    }));
    const { turns } = ask({ turns: many })!;
    expect(turns[0].from).toBe("person");
    expect(turns.at(-1)!.text).toBe("m40");
    expect(turns.every((t, i) => t.from === (i % 2 ? "assistant" : "person"))).toBe(true);
  });
});

describe("reading tool input", () => {
  it("gives a clean value or nothing", () => {
    expect(dayIn("2027-02-31")).toBeNull();
    expect(dayIn(20270103)).toBeNull();
    expect(dayIn("2027-01-03")!.getDate()).toBe(3);
    expect(["9:30", "24:00", "24:01", "9:75", "noon", 9].map(minuteIn)).toEqual([
      570, 1440, null, null, null, null,
    ]);
    expect(objectsIn([{ a: 1 }, null, "x", [1]])).toEqual([{ a: 1 }]);
    expect(textsIn("p1")).toEqual(["p1"]);
    expect(textsIn(["p1", 4, ""])).toEqual(["p1"]);
  });
});

describe("Refs", () => {
  it("only knows what it has been shown, and only as what it is", () => {
    const refs = new Refs();
    expect(refs.add("person", "u1", "Amy\nLee")).toBe("p1");
    expect(refs.add("person", "u1", "Amy")).toBe("p1");
    expect(refs.id("person", "p1")).toBe("u1");
    expect(refs.id("set", "p1")).toBeNull();
    expect(refs.id("person", "u1")).toBeNull();
    expect(refs.id("person", { toString: () => "p1" })).toBeNull();
    expect(refs.spellOut("p1 and p2")).toBe("Amy Lee and p2");
  });
});

describe("ReplyText", () => {
  /** Say this in pieces of `size` letters, with a round ending at each "§". */
  function said(text: string, size: number) {
    const refs = new Refs();
    refs.add("person", "u1", "Amy Lee");
    let out = "";
    const reply = new ReplyText(refs, (t) => (out += t));
    for (const round of text.split("§")) {
      for (let i = 0; i < round.length; i += size) reply.push(round.slice(i, i + size));
      reply.endRound();
    }
    return { out, next: reply.next, empty: reply.empty };
  }

  it.each([1, 2, 3, 7, 100])("reads the same cut into pieces of %i", (size) => {
    expect(said("\nLet me look.§p1 is free.\n- NEXT week too\n\nNEXT: Add p1 | Show me |  | c | d\n", size)).toEqual({
      out: "Let me look.\n\nAmy Lee is free.\n- NEXT week too",
      next: ["Add Amy Lee", "Show me", "c"],
      empty: false,
    });
  });

  it("knows when nothing was said", () => {
    expect(said("  \n§NEXT: Hi", 2)).toEqual({ out: "", next: ["Hi"], empty: true });
  });
});
