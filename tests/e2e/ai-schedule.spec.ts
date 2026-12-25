import { Page, expect, test } from "@playwright/test";
import { login } from "./helpers";

// AI scheduling. The answer from Claude is mocked at our own route: the prompt
// and the checks on every edit are unit-tested (tests/unit/aiSchedule.test.ts),
// and no test should bill anyone.

const REPORT = {
  summary: "Everyone plays about as often.",
  notes: [
    { kind: "followed", text: "The guitarists are spread out." },
    { kind: "compromise", text: "Dave plays twice in one month." },
  ],
  changes: [],
  refused: [],
};

/** Pretend a key is set, and answer (or fail) the AI's look over a plan. */
async function mockAi(page: Page, answer: { status: number; body: unknown }) {
  await page.route("**/api/admin/ai-schedule", (route) =>
    route.request().method() === "GET"
      ? route.fulfill({ json: { ready: true } })
      : route.fulfill({ status: answer.status, json: answer.body })
  );
  // The key lives on the server, so the plan's "send me to the AI" flag is
  // added here too.
  await page.route("**/api/admin/generate", async (route) => {
    const response = await route.fetch();
    await route.fulfill({ response, json: { ...(await response.json()), aiPending: true } });
  });
}

/** Open the review page on a four-week plan. */
async function generate(page: Page) {
  await page.addInitScript(() =>
    localStorage.setItem("schedule-tour-seen:generate", "1")
  );
  await page.goto("/create");
  await page.getByRole("button", { name: "Generate New Schedule" }).click();
  await page.getByRole("spinbutton", { name: "Weeks ahead" }).fill("4");
  await page.getByRole("button", { name: "Generate preview" }).click();
}

test.beforeEach(async ({ page }) => {
  await login(page, "admin");
});

test("a new plan goes to the AI, and the page says what it considered", async ({ page }) => {
  await mockAi(page, { status: 200, body: { edits: [], report: REPORT } });
  await generate(page);

  const panel = page.getByRole("button", { name: /What AI considered/ });
  await expect(panel).toBeVisible();
  await expect(page.getByText("Dave plays twice in one month.")).toBeHidden();
  await panel.click();
  await expect(page.getByText("Dave plays twice in one month.")).toBeVisible();
});

test("when the AI fails, the plan is still there to use", async ({ page }) => {
  await mockAi(page, { status: 502, body: { error: "AI is busy. Try again soon." } });
  await generate(page);

  await expect(page.getByText(/AI is busy/)).toBeVisible();
  await expect(page.getByRole("button", { name: "Apply schedule" })).toBeEnabled();
  await expect(page.getByRole("button", { name: /What AI considered/ })).toHaveCount(0);
});

test("an AI rule is typed in plain words and listed under AI", async ({ page }) => {
  await page.goto("/orgs");
  await page.getByRole("button", { name: "Scheduling", exact: true }).click();
  await page.getByRole("button", { name: "+ Add AI rule" }).click();
  const text = "Keep the drummers fresh over Easter.";
  await page.getByLabel("AI rule").fill(text);
  await page.getByRole("button", { name: "Add rule", exact: true }).click();
  await expect(page.getByText(text)).toBeVisible();

  // Saved, not just drawn.
  await page.reload();
  await page.getByRole("button", { name: "Scheduling", exact: true }).click();
  await expect(page.getByText(text)).toBeVisible();
});
