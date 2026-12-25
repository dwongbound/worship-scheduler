// Which AI "brain" the env picks (lib/aiScheduleClient.ts resolveAiConfig),
// and the OpenAI-compatible adapter's request + answer handling
// (lib/aiProviders). No network: pure pieces, plus the adapter with fetch stubbed.
import { afterEach, describe, expect, it, vi } from "vitest";
import { resolveAiConfig } from "@/lib/aiScheduleClient";
import {
  callOpenAiCompatible,
  chatBody,
  isFormatRejection,
} from "@/lib/aiProviders/openaiCompatible";
import { parseJsonAnswer } from "@/lib/aiProviders/types";

describe("resolveAiConfig", () => {
  it("is off with nothing set", () => {
    expect(resolveAiConfig({}).provider).toBeNull();
  });

  it("picks Anthropic from its key, with the default model", () => {
    expect(resolveAiConfig({ ANTHROPIC_API_KEY: "k" })).toEqual({
      provider: "anthropic",
      model: "claude-opus-5-6",
    });
    expect(resolveAiConfig({ ANTHROPIC_API_KEY: "k", AI_SCHEDULE_MODEL: "claude-sonnet-5-6" })).toMatchObject({
      model: "claude-sonnet-5-6",
    });
  });

  it("picks an OpenAI-compatible provider from AI_API_KEY + AI_MODEL", () => {
    expect(resolveAiConfig({ AI_API_KEY: "k", AI_MODEL: "some-model" })).toEqual({
      provider: "openai",
      model: "some-model",
      baseUrl: "https://api.openai.com/v1",
      apiKey: "k",
    });
  });

  it("needs a model name for any provider but Anthropic", () => {
    expect(resolveAiConfig({ AI_API_KEY: "k" }).provider).toBeNull();
  });

  it("allows a keyless local server, but not keyless OpenAI", () => {
    expect(
      resolveAiConfig({ AI_PROVIDER: "ollama", AI_BASE_URL: "http://localhost:11434/v1", AI_MODEL: "llama" })
    ).toMatchObject({ provider: "openai", apiKey: null });
    expect(resolveAiConfig({ AI_PROVIDER: "openai", AI_MODEL: "m" }).provider).toBeNull();
  });

  it("lets AI_PROVIDER override which key wins", () => {
    const env = { ANTHROPIC_API_KEY: "a", AI_API_KEY: "o", AI_MODEL: "m", AI_PROVIDER: "openai" };
    expect(resolveAiConfig(env).provider).toBe("openai");
    expect(resolveAiConfig({ ...env, AI_PROVIDER: "anthropic" }).provider).toBe("anthropic");
  });
});

const req = {
  system: "SYS",
  messages: [{ role: "user" as const, content: "PLAN" }],
  schema: { type: "object" },
  schemaName: "schedule",
  tooLongHint: "Try a shorter window.",
};

describe("chatBody", () => {
  it("asks for strict JSON Schema first", () => {
    const b = chatBody(req, "m", "json_schema");
    expect(b.response_format).toEqual({
      type: "json_schema",
      json_schema: { name: "schedule", strict: true, schema: { type: "object" } },
    });
    expect(b.messages[0].content).toBe("SYS");
  });

  it("spells the schema out in the instructions once it steps down", () => {
    const loose = chatBody(req, "m", "json_object");
    expect(loose.response_format).toEqual({ type: "json_object" });
    expect(loose.messages[0].content).toContain('{"type":"object"}');
    expect("response_format" in chatBody(req, "m", "none")).toBe(false);
  });
});

describe("isFormatRejection", () => {
  it("only retries a 400 about the output format", () => {
    expect(isFormatRejection(400, "Invalid parameter: response_format")).toBe(true);
    expect(isFormatRejection(400, "messages too long")).toBe(false);
    expect(isFormatRejection(401, "response_format")).toBe(false);
  });
});

describe("parseJsonAnswer", () => {
  it("reads plain JSON and JSON in a code fence, and gives up on prose", () => {
    expect(parseJsonAnswer('{"a":1}')).toEqual({ a: 1 });
    expect(parseJsonAnswer('```json\n{"a":1}\n```')).toEqual({ a: 1 });
    expect(parseJsonAnswer("Sure! Here you go")).toBeUndefined();
  });
});

describe("callOpenAiCompatible (fetch stubbed)", () => {
  afterEach(() => vi.unstubAllGlobals());
  const config = { baseUrl: "http://local/v1/", apiKey: null, model: "m" };
  const ok = (content: string, finish = "stop") =>
    new Response(
      JSON.stringify({
        model: "m-1",
        choices: [{ finish_reason: finish, message: { content } }],
        usage: { prompt_tokens: 10, completion_tokens: 5 },
      }),
      { status: 200 }
    );

  it("steps down from json_schema when the provider rejects it", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(new Response("response_format json_schema not supported", { status: 400 }))
      .mockResolvedValueOnce(ok('{"sets":[],"considerations":[]}'));
    vi.stubGlobal("fetch", fetchMock);
    const r = await callOpenAiCompatible(req, config);
    expect(r).toEqual({
      ok: true,
      output: { sets: [], considerations: [] },
      model: "m-1",
      usage: { inputTokens: 10, outputTokens: 5 },
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock.mock.calls[0][0]).toBe("http://local/v1/chat/completions");
    expect(JSON.parse(fetchMock.mock.calls[1][1].body).response_format).toEqual({ type: "json_object" });
  });

  it("turns a cut-off or unauthorised answer into a reason", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(ok("{", "length")));
    expect(await callOpenAiCompatible(req, config)).toMatchObject({ ok: false, reason: expect.stringMatching(/cut off.*shorter window/) });
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("nope", { status: 401 })));
    expect(await callOpenAiCompatible(req, config)).toMatchObject({ ok: false, reason: expect.stringMatching(/AI_API_KEY/) });
  });
});
