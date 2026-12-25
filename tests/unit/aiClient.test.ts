// The one door to AI: off without a key, capped per org, and every way it
// can fail comes back as a sentence rather than a crash.
import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";

const { stream, runs } = vi.hoisted(() => ({
  stream: vi.fn(),
  runs: { create: vi.fn(), count: vi.fn(), delete: vi.fn(), update: vi.fn() },
}));
vi.mock("@/lib/prisma", () => ({ prisma: { aiRun: runs } }));
vi.mock("@anthropic-ai/sdk", async (original) => {
  const real = (await original()) as { default: object };
  // The real error classes, with only the network call replaced.
  class Fake {
    beta = { messages: { stream } };
  }
  Object.setPrototypeOf(Fake, real.default);
  return { ...real, default: Fake };
});

import Anthropic from "@anthropic-ai/sdk";
import { aiConfigured, aiDailyLimit, askAi } from "@/lib/aiClient";

const ask = () => askAi({ orgId: "o1", kind: "schedule", system: "s", prompt: "p", schema: {} });
const reply = (over: object = {}) =>
  stream.mockReturnValue({
    finalMessage: async () => ({
      stop_reason: "end_turn",
      usage: { input_tokens: 10, output_tokens: 20 },
      content: [{ type: "thinking", thinking: "" }, { type: "text", text: "{}" }],
      ...over,
    }),
  });

beforeEach(() => {
  vi.resetAllMocks();
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.stubEnv("ANTHROPIC_API_KEY", "test-key");
  runs.create.mockResolvedValue({ id: "r1" });
  runs.count.mockResolvedValue(1);
});
afterEach(() => vi.unstubAllEnvs());

describe("askAi", () => {
  it("does nothing at all without a key", async () => {
    vi.stubEnv("ANTHROPIC_API_KEY", " ");
    expect(aiConfigured()).toBe(false);
    expect(await ask()).toEqual({ ok: false, error: "AI isn't connected yet." });
    expect(runs.create).not.toHaveBeenCalled();
    expect(stream).not.toHaveBeenCalled();
  });

  it("returns the answer and records what it used", async () => {
    reply();
    expect(await ask()).toEqual({ ok: true, text: "{}" });
    expect(runs.update).toHaveBeenCalledWith({
      where: { id: "r1" },
      data: { inputTokens: 10, outputTokens: 20 },
    });
  });

  it("stops at the daily limit without calling, and gives the claim back", async () => {
    vi.stubEnv("AI_DAILY_LIMIT", "3");
    runs.count.mockResolvedValue(4);
    const result = await ask();
    expect(result).toMatchObject({ ok: false, error: expect.stringContaining("3 times") });
    expect(runs.delete).toHaveBeenCalled();
    expect(stream).not.toHaveBeenCalled();
  });

  it("reads the limit, falling back when it isn't a number", () => {
    vi.stubEnv("AI_DAILY_LIMIT", "0");
    expect(aiDailyLimit()).toBe(0);
    vi.stubEnv("AI_DAILY_LIMIT", "lots");
    expect(aiDailyLimit()).toBe(30);
  });

  it.each(["refusal", "max_tokens", "schema_enforcement_failed"])(
    "never uses an answer that ended with %s",
    async (stop_reason) => {
      reply({ stop_reason });
      expect((await ask()).ok).toBe(false);
    }
  );

  it.each([
    [401, "key was refused"],
    [429, "busy right now"],
    [400, "credit and settings"],
    [404, "wasn't found"],
    [500, "couldn't be reached"],
  ])("puts a %i into words", async (status, words) => {
    const err = Anthropic.APIError.generate(status, {}, "secret detail", new Headers());
    stream.mockReturnValue({ finalMessage: () => Promise.reject(err) });
    const result = await ask();
    expect(result).toMatchObject({ ok: false, error: expect.stringContaining(words) });
    expect(JSON.stringify(result)).not.toContain("secret detail");
  });
});
