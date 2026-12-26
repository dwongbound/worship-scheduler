import { describe, expect, it } from "vitest";
import { parseBlocks, parseSpans, plainText } from "@/lib/assistant/format";
import { eventSplitter, readEvents } from "@/lib/assistant/stream";
import type { AssistantEvent } from "@/lib/assistant/protocol";

/** A body that arrives in exactly these pieces. */
function bodyOf(chunks: (string | Uint8Array)[]): ReadableStream<Uint8Array> {
  return new ReadableStream({
    start(controller) {
      for (const c of chunks) {
        controller.enqueue(typeof c === "string" ? new TextEncoder().encode(c) : c);
      }
      controller.close();
    },
  });
}

describe("eventSplitter", () => {
  it("holds back a line until the rest of it comes", () => {
    const split = eventSplitter();
    expect(split('{"type":"text","te')).toEqual([]);
    expect(split('xt":"Hi"}\n{"type":"done"}\n')).toEqual([
      { type: "text", text: "Hi" },
      { type: "done" },
    ]);
  });

  it("skips blank lines and lines that aren't events", () => {
    const split = eventSplitter();
    expect(split('\n<html>\n{"no":"type"}\nnull\n{"type":"done"}\n')).toEqual([{ type: "done" }]);
  });
});

describe("readEvents", () => {
  const read = async (chunks: (string | Uint8Array)[]) => {
    const events: AssistantEvent[] = [];
    const finished = await readEvents(bodyOf(chunks), (e) => events.push(e));
    return { events, finished };
  };

  it("puts a character split between chunks back together", async () => {
    const bytes = new TextEncoder().encode('{"type":"text","text":"café"}\n');
    const at = bytes.indexOf(0xc3) + 1;
    const { events } = await read([bytes.slice(0, at), bytes.slice(at)]);
    expect(events).toEqual([{ type: "text", text: "café" }]);
  });

  it("knows an answer that finished from one that was cut off", async () => {
    expect((await read(['{"type":"text","text":"a"}\n'])).finished).toBe(false);
    expect((await read(['{"type":"text","text":"a"}\n{"type":"done"}'])).finished).toBe(true);
    expect((await read(['{"type":"error","text":"No"}\n'])).finished).toBe(true);
  });
});

describe("formatting", () => {
  it("reads bold, lists and paragraphs", () => {
    expect(parseBlocks("Two **free** people:\n- Sam\n- Ada\n\n3. Third\n4. Fourth")).toEqual([
      {
        type: "text",
        lines: [
          [
            { text: "Two ", bold: false },
            { text: "free", bold: true },
            { text: " people:", bold: false },
          ],
        ],
      },
      {
        type: "list",
        ordered: false,
        start: 1,
        items: [[{ text: "Sam", bold: false }], [{ text: "Ada", bold: false }]],
      },
      {
        type: "list",
        ordered: true,
        start: 3,
        items: [[{ text: "Third", bold: false }], [{ text: "Fourth", bold: false }]],
      },
    ]);
  });

  it("is already bold while the closing marks are still on their way", () => {
    expect(parseSpans("See **Sunday")).toEqual([
      { text: "See ", bold: false },
      { text: "Sunday", bold: true },
    ]);
  });

  it("leaves markup as the text it is", () => {
    expect(parseSpans("<b>hi</b>")).toEqual([{ text: "<b>hi</b>", bold: false }]);
  });

  it("reads out without the marks", () => {
    expect(plainText("# Next\n- **Sam**\n- Ada")).toBe("Next. Sam. Ada");
  });
});
