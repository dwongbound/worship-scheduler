// The assistant's back and forth, with each provider's stream as it comes over
// the wire: a local server plays the provider, and the real SDK and the real
// fetch read it.
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { startConversation, type AiConversation, type AiRoundAsk } from "@/lib/aiConversation";
import type { AiCallError } from "@/lib/aiProviders";

type Answer = { status?: number; body: string };
let server: Server;
let base = "";
let answers: Answer[] = [];
/** What the provider was sent, request by request. */
let asked: any[] = [];

beforeAll(async () => {
  server = createServer(async (req, res) => {
    let raw = "";
    for await (const piece of req) raw += piece;
    asked.push(JSON.parse(raw));
    const { status = 200, body } = answers.shift() ?? { status: 500, body: "" };
    res.writeHead(status, {
      "Content-Type": status === 200 ? "text/event-stream" : "application/json",
    });
    // Cut anywhere, the way a network does.
    for (let i = 0; i < body.length; i += 37) res.write(body.slice(i, i + 37));
    res.end();
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => server.close());
beforeEach(() => {
  answers = [];
  asked = [];
  vi.stubEnv("ANTHROPIC_API_KEY", "test-key");
  vi.stubEnv("ANTHROPIC_BASE_URL", base);
});
afterEach(() => vi.unstubAllEnvs());

const OPENING = {
  system: "Rules",
  tools: [{ name: "find", description: "Find", parameters: { properties: {} } }],
  turns: [{ from: "person" as const, text: "Who?" }],
};
let words = "";
const round = (talk: AiConversation, over: Partial<AiRoundAsk> = {}) => {
  words = "";
  return talk.round({
    mayUseTools: true,
    maxTokens: 500,
    timeoutMs: 5_000,
    signal: AbortSignal.timeout(5_000),
    onText: (t) => (words += t),
    ...over,
  });
};
const failure = (p: Promise<unknown>) => p.then(() => null, (e: AiCallError) => e);

describe("Claude", () => {
  const talk = (model = "claude-sonnet-5-6") =>
    startConversation({ kind: "claude", name: "Claude", model }, OPENING);
  /** A message's events, from its content blocks and how it stopped. */
  function stream(blocks: { start: object; deltas?: object[] }[], stop_reason: string): Answer {
    const events: Record<string, unknown>[] = [
      {
        type: "message_start",
        message: {
          id: "msg_1",
          type: "message",
          role: "assistant",
          model: "claude-sonnet-5-6",
          content: [],
          stop_reason: null,
          stop_sequence: null,
          usage: { input_tokens: 10, cache_read_input_tokens: 90, output_tokens: 1 },
        },
      },
    ];
    blocks.forEach(({ start, deltas = [] }, index) => {
      events.push({ type: "content_block_start", index, content_block: start });
      for (const delta of deltas) events.push({ type: "content_block_delta", index, delta });
      events.push({ type: "content_block_stop", index });
    });
    events.push(
      { type: "message_delta", delta: { stop_reason, stop_sequence: null }, usage: { output_tokens: 20 } },
      { type: "message_stop" }
    );
    return {
      body: events.map((e) => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`).join(""),
    };
  }
  const thinking = {
    start: { type: "thinking", thinking: "", signature: "" },
    deltas: [{ type: "signature_delta", signature: "sig==" }],
  };
  const text = (...pieces: string[]) => ({
    start: { type: "text", text: "" },
    deltas: pieces.map((t) => ({ type: "text_delta", text: t })),
  });
  const tool = (id: string, ...json: string[]) => ({
    start: { type: "tool_use", id, name: "find", input: {} },
    deltas: json.map((partial_json) => ({ type: "input_json_delta", partial_json })),
  });

  it("names a stand-in for a declined question only where the model has one", async () => {
    answers = [stream([text("Hi")], "end_turn"), stream([text("Hi")], "end_turn")];
    await round(talk());
    await round(talk("claude-haiku-5-5"));
    expect(asked.map((a) => "fallbacks" in a)).toEqual([true, false]);
  });

  it("runs a tool and sends everything back as it came, thinking included", async () => {
    answers = [
      stream([thinking, text("Let me ", "look."), tool("t1", '{"na', 'me":"Kate"}'), tool("t2")], "tool_use"),
      stream([text("It's Kate.")], "end_turn"),
    ];
    const t = talk();
    const first = await round(t);
    expect(words).toBe("Let me look.");
    expect(first).toEqual({
      calls: [
        { id: "t1", name: "find", input: { name: "Kate" } },
        { id: "t2", name: "find", input: {} },
      ],
      end: "tools",
      inputTokens: 100,
      outputTokens: 20,
    });

    const results = [
      { id: "t1", content: "p1 | Kate", failed: false },
      { id: "t2", content: "Broken", failed: true },
    ];
    expect((await round(t, { results, mayUseTools: false })).end).toBe("done");
    expect(words).toBe("It's Kate.");
    const [one, two] = asked;
    expect(one).toMatchObject({
      stream: true,
      system: [{ text: "Rules", cache_control: { type: "ephemeral" } }],
      tools: [{ name: "find", eager_input_streaming: true }],
      tool_choice: { type: "auto" },
    });
    expect(two.tool_choice).toEqual({ type: "none" });
    expect(two.messages.slice(0, 1)).toEqual(one.messages);
    expect(two.messages[1].content[0]).toEqual({ type: "thinking", thinking: "", signature: "sig==" });
    expect(two.messages[1].content.map((b: { type: string }) => b.type)).toEqual([
      "thinking",
      "text",
      "tool_use",
      "tool_use",
    ]);
    expect(two.messages[2].content).toMatchObject([
      { type: "tool_result", tool_use_id: "t1", is_error: false },
      { type: "tool_result", tool_use_id: "t2", is_error: true },
    ]);
  });

  it("never offers a call from an answer that was cut off or declined", async () => {
    answers = [stream([text("I'd"), tool("t1", '{"name":"Ka')], "max_tokens")];
    const cut = await round(talk());
    expect(cut.end).toBe("cut");
    expect(cut.calls.every((c) => c.input === null)).toBe(true);
    answers = [stream([], "refusal")];
    expect((await round(talk())).end).toBe("declined");
  });

  it("keeps the marker, and not the first model's thinking or calls, when another took over", async () => {
    const fallback = {
      start: {
        type: "fallback",
        from: { model: "claude-sonnet-5-6" },
        to: { model: "claude-sonnet-5" },
      },
    };
    answers = [
      stream([thinking, text("So "), tool("old", "{}"), fallback, thinking, tool("new", "{}")], "tool_use"),
      stream([text("Done")], "end_turn"),
    ];
    const t = talk();
    expect((await round(t)).calls.map((c) => c.id)).toEqual(["new"]);
    await round(t, { results: [{ id: "new", content: "ok", failed: false }] });
    expect(asked[1].messages[1].content.map((b: { type: string }) => b.type)).toEqual([
      "text",
      "fallback",
      "thinking",
      "tool_use",
    ]);
  });

  it("says which status an error had", async () => {
    answers = [{ status: 401, body: '{"type":"error","error":{"type":"x","message":"secret"}}' }];
    expect(await failure(round(talk()))).toMatchObject({ name: "Error", status: 401, timedOut: false });
  });
});

describe("a service that speaks OpenAI's chat completions", () => {
  const talk = () =>
    startConversation(
      { kind: "compatible", name: "Other", baseUrl: `${base}/v1`, model: "m", apiKey: "k" },
      OPENING
    );
  const chunk = (delta: object, finish_reason: string | null = null) => ({
    choices: [{ index: 0, delta, finish_reason }],
  });
  const stream = (...chunks: object[]): Answer => ({
    body: [...chunks.map((c) => `data: ${JSON.stringify(c)}\n\n`), "data: [DONE]\n\n"].join(""),
  });

  it("puts a call together from its pieces and keeps the fields it doesn't know", async () => {
    answers = [
      stream(
        chunk({ role: "assistant", content: "Look" }),
        chunk({ content: "ing.", reasoning_content: "hm" }),
        chunk({ tool_calls: [{ index: 0, id: "c1", extra_content: { sig: "z" }, function: { name: "find", arguments: "" } }] }),
        chunk({ tool_calls: [{ index: 0, function: { arguments: '{"name":' } }] }),
        chunk({ tool_calls: [{ index: 0, function: { arguments: '"Kate"}' } }] }),
        chunk({ tool_calls: [{ index: 1, id: "c2", function: { name: "find", arguments: '{"na' } }] }),
        chunk({}, "tool_calls"),
        { choices: [], usage: { prompt_tokens: 7, completion_tokens: 3 } }
      ),
      stream(chunk({ content: "Kate." }), chunk({}, "stop")),
    ];
    const t = talk();
    expect(await round(t)).toEqual({
      calls: [
        { id: "c1", name: "find", input: { name: "Kate" } },
        { id: "c2", name: "find", input: null },
      ],
      end: "tools",
      inputTokens: 7,
      outputTokens: 3,
    });
    expect(words).toBe("Looking.");
    const results = [
      { id: "c1", content: "p1", failed: false },
      { id: "c2", content: "not JSON", failed: true },
    ];
    expect((await round(t, { results })).end).toBe("done");
    expect(asked[1].messages.slice(2)).toMatchObject([
      {
        role: "assistant",
        content: "Looking.",
        reasoning_content: "hm",
        tool_calls: [{ id: "c1", extra_content: { sig: "z" } }, { id: "c2" }],
      },
      { role: "tool", tool_call_id: "c1", content: "p1" },
      { role: "tool", tool_call_id: "c2", content: "not JSON" },
    ]);
  });

  it("leaves out thinking that a model says out loud", async () => {
    answers = [
      stream(...["<thi", "nk>secret", "</think>\n\nHel", "lo"].map((content) => chunk({ content })), chunk({}, "stop")),
      stream(chunk({ content: "<b" }), chunk({}, "stop")),
    ];
    await round(talk());
    expect(words).toBe("Hello");
    await round(talk());
    expect(words).toBe("<b");
  });

  it("tells declined and cut off from done", async () => {
    answers = [
      stream(chunk({}, "content_filter")),
      stream(chunk({ content: "Hal" }), chunk({}, "length")),
      stream(chunk({ content: "Hal" })),
    ];
    expect((await round(talk())).end).toBe("declined");
    expect((await round(talk())).end).toBe("cut");
    expect((await round(talk())).end).toBe("cut");
  });

  it("asks again without token counts when a service won't have them", async () => {
    answers = [{ status: 400, body: "{}" }, stream(chunk({ content: "Hi" }), chunk({}, "stop"))];
    expect((await round(talk())).end).toBe("done");
    expect(asked[0]).toHaveProperty("stream_options");
    expect(asked[1]).not.toHaveProperty("stream_options");
  });

  it("says which status an error had, and when time ran out", async () => {
    answers = [{ status: 429, body: "{}" }];
    expect(await failure(round(talk()))).toMatchObject({ status: 429 });
    const signal = AbortSignal.abort();
    expect(await failure(round(talk(), { signal }))).toMatchObject({ status: null, timedOut: true });
    answers = [stream({ error: { message: "overloaded" } })];
    expect(await failure(round(talk()))).toMatchObject({ status: null, timedOut: false });
  });
});
