// A scripted assistant for the browser tests: it stands in for GET and POST
// /api/assistant inside the page and streams the events a test wrote, so no AI
// is called and nothing depends on a key. Everything else still reaches the
// real server.
import type { Page } from "@playwright/test";
import type { AssistantEvent, AssistantRequest } from "../../lib/assistant/protocol";

/** One answer: its events in order, with pauses in milliseconds between. */
export type Script = (AssistantEvent | { pause: number })[];

/** Every answer the page will be given, in turn. The last one repeats. */
export async function fakeAssistant(page: Page, answers: Script[], ready = true): Promise<void> {
  await page.addInitScript(
    ({ answers, ready }) => {
      const real = window.fetch.bind(window);
      const asked: unknown[] = [];
      Object.assign(window, { asked, answers });
      window.fetch = async (input, init) => {
        const url = new URL(input instanceof Request ? input.url : String(input), location.href);
        if (url.pathname !== "/api/assistant") return real(input, init);
        if (init?.method !== "POST") return Response.json({ ready });
        asked.push(JSON.parse(String(init.body)));
        const script = answers[Math.min(asked.length, answers.length) - 1];
        const encoder = new TextEncoder();
        const body = new ReadableStream({
          async start(controller) {
            // Stopping breaks the read at once, as it does on a real request.
            init.signal?.addEventListener("abort", () =>
              controller.error(new DOMException("Stopped", "AbortError"))
            );
            for (const step of script) {
              if ("pause" in step) await new Promise((done) => setTimeout(done, step.pause));
              if (init.signal?.aborted) return;
              if ("type" in step) {
                controller.enqueue(encoder.encode(`${JSON.stringify(step)}\n`));
              }
            }
            controller.close();
          },
        });
        return new Response(body, { headers: { "Content-Type": "application/x-ndjson" } });
      };
    },
    { answers, ready }
  );
}

/** What the page has sent so far. */
export const askedOf = (page: Page) =>
  page.evaluate(() => (window as unknown as { asked: AssistantRequest[] }).asked);
