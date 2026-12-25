// Which AI is in use, and the OpenAI-compatible half against a real local
// server (the Claude half is covered through askAi in aiClient.test.ts).
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { AiCallError, aiSettings, askProvider } from "@/lib/aiProviders";

interface Seen {
  url?: string;
  auth?: string;
  body: Record<string, unknown> & { messages: { content: string }[] };
}
let server: Server;
let base = "";
let seen: Seen[] = [];
let answers: { status?: number; body?: unknown }[] = [];

beforeAll(async () => {
  server = createServer((req, res) => {
    let raw = "";
    req.on("data", (c) => (raw += c));
    req.on("end", () => {
      seen.push({ url: req.url, auth: req.headers.authorization, body: JSON.parse(raw) });
      const next = answers.shift();
      if (!next) return; // Never answers: the timeout case.
      res.writeHead(next.status ?? 200, { "Content-Type": "application/json" });
      res.end(JSON.stringify(next.body ?? {}));
    });
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`;
});
afterAll(() => {
  server.closeAllConnections();
  server.close();
});

beforeEach(() => {
  seen = [];
  answers = [];
  vi.spyOn(console, "warn").mockImplementation(() => {});
  for (const k of ["ANTHROPIC_API_KEY", "AI_BASE_URL", "AI_API_KEY", "AI_MODEL", "AI_CHAT_MODEL", "AI_PROVIDER_NAME"])
    vi.stubEnv(k, "");
});
afterEach(() => vi.unstubAllEnvs());

describe("aiSettings", () => {
  it("is off with nothing set", () => expect(aiSettings()).toBeNull());

  it("is Claude with just a Claude key", () => {
    vi.stubEnv("ANTHROPIC_API_KEY", "k");
    expect(aiSettings()).toEqual({ kind: "claude", name: "Anthropic", model: "claude-opus-5-6" });
  });

  it("gives chat its own cheaper model, whatever scheduling uses", () => {
    vi.stubEnv("ANTHROPIC_API_KEY", "k");
    vi.stubEnv("AI_MODEL", "big");
    expect(aiSettings()?.model).toBe("big");
    expect(aiSettings("chat")?.model).toBe("claude-sonnet-5-6");
    vi.stubEnv("AI_BASE_URL", "https://ai.example.com/v1");
    expect(aiSettings("chat")?.model).toBe("big");
    vi.stubEnv("AI_CHAT_MODEL", "small");
    expect(aiSettings("chat")?.model).toBe("small");
  });

  it("is the other service when both are set", () => {
    vi.stubEnv("ANTHROPIC_API_KEY", "k");
    vi.stubEnv("AI_BASE_URL", "https://ai.example.com/v1/");
    vi.stubEnv("AI_MODEL", "m");
    expect(aiSettings()).toMatchObject({
      kind: "compatible",
      name: "ai.example.com",
      baseUrl: "https://ai.example.com/v1",
      apiKey: null,
    });
    vi.stubEnv("AI_PROVIDER_NAME", "Example AI");
    expect(aiSettings()?.name).toBe("Example AI");
  });

  it("is off, never Claude, when the other service is half set up", () => {
    vi.stubEnv("ANTHROPIC_API_KEY", "k");
    vi.stubEnv("AI_BASE_URL", "https://ai.example.com/v1");
    expect(aiSettings()).toBeNull();
    vi.stubEnv("AI_MODEL", "m");
    vi.stubEnv("AI_BASE_URL", "ai.example.com");
    expect(aiSettings()).toBeNull();
  });
});

describe("an OpenAI-compatible service", () => {
  const schema = { type: "object" };
  const ask = (signal = AbortSignal.timeout(5000), apiKey: string | null = "secret") =>
    askProvider(
      { kind: "compatible", name: "x", model: "m1", baseUrl: base, apiKey },
      { system: "sys", prompt: "hello", schema, signal, timeoutMs: 5000, maxTokens: 32000 }
    );
  const said = (content: string | null, over: object = {}) => ({
    body: {
      choices: [{ finish_reason: "stop", message: { content }, ...over }],
      usage: { prompt_tokens: 7, completion_tokens: 8 },
    },
  });

  it("asks in that format and reads the answer and its cost", async () => {
    answers = [said('{"a":1}')];
    expect(await ask()).toEqual({ text: '{"a":1}', end: "done", inputTokens: 7, outputTokens: 8 });
    expect(seen[0]).toMatchObject({
      url: "/v1/chat/completions",
      auth: "Bearer secret",
      body: {
        model: "m1",
        max_tokens: 32000,
        response_format: { type: "json_schema", json_schema: { strict: true, schema } },
      },
    });
    expect(seen[0].body.messages[0].content).toContain(JSON.stringify(schema));
    expect(seen[0].body.messages[1].content).toBe("hello");
  });

  it("sends no key to a server that has none", async () => {
    answers = [said("{}")];
    await ask(undefined, null);
    expect(seen[0].auth).toBeUndefined();
  });

  it("asks again without the enforced shape when the model can't do it", async () => {
    answers = [{ status: 400 }, said("{}")];
    expect((await ask()).end).toBe("done");
    expect(seen).toHaveLength(2);
    expect(seen[1].body.response_format).toBeUndefined();
  });

  it("finds the JSON inside thinking and a code fence", async () => {
    answers = [said('<think>maybe {this}</think>Here:\n```json\n{"a":1}\n```')];
    expect((await ask()).text).toBe('{"a":1}');
  });

  it("tells a refusal and a cut-off answer from a finished one", async () => {
    answers = [
      said(null, { message: { content: null, refusal: "no" } }),
      said("", { finish_reason: "content_filter" }),
      said('{"a":', { finish_reason: "length" }),
      { body: {} },
    ];
    expect((await ask()).end).toBe("declined");
    expect((await ask()).end).toBe("declined");
    expect((await ask()).end).toBe("cut");
    expect((await ask()).end).toBe("cut");
  });

  it("fails with the status, or as a timeout", async () => {
    answers = [{ status: 401, body: { error: "quoted request" } }];
    const refused = await ask().catch((e) => e);
    expect(refused).toBeInstanceOf(AiCallError);
    expect(refused).toMatchObject({ status: 401, timedOut: false });
    expect(refused.message).not.toContain("quoted");
    await expect(ask(AbortSignal.timeout(50))).rejects.toMatchObject({ timedOut: true });
  });
});
