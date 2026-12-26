import { Page, expect, test } from "@playwright/test";
import { login } from "./helpers";

// AI scheduling. The answer from the AI is mocked at our own route: the prompt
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

/** Org settings → Scheduling, with the Add rule form open. */
async function openAddRule(page: Page) {
  await page.goto("/orgs");
  await page.getByRole("button", { name: "Scheduling", exact: true }).click();
  await page.getByRole("button", { name: "+ Add rule" }).click();
  await expect(page.getByText("What kind of rule?")).toBeVisible();
}

test("a rule in your own words is added like any other, as required", async ({ page }) => {
  await mockAi(page, { status: 200, body: { edits: [], report: REPORT } });
  await openAddRule(page);
  await page.getByRole("dialog").getByRole("button", { name: /Your own words/ }).click();
  // Unique per run: the same sentence twice counts as a duplicate rule.
  const text = `Keep the drummers fresh, ${Date.now()}.`;
  await page.getByRole("textbox", { name: "Your own words" }).fill(text);
  await page.getByRole("dialog").getByText("Required", { exact: true }).click();
  await page.getByRole("button", { name: "Add rule", exact: true }).click();

  // Listed under Required, marked as an AI rule, and still there after a reload.
  await page.reload();
  await page.getByRole("button", { name: "Scheduling", exact: true }).click();
  const required = page.locator("section").filter({ hasText: /^Required/ }).last();
  const row = required.getByRole("listitem").filter({ hasText: text });
  await expect(row.getByRole("img", { name: "AI rule" })).toBeVisible();
});

test("without a key there is no sign of AI", async ({ page }) => {
  await page.route("**/api/admin/ai-schedule", (route) =>
    route.fulfill({ json: { ready: false } })
  );
  await openAddRule(page);
  await expect(page.getByRole("button", { name: /Same player/ })).toBeVisible();
  await expect(page.getByRole("button", { name: /Your own words/ })).toHaveCount(0);

  const asked: string[] = [];
  page.on("request", (r) => {
    if (r.url().includes("ai-schedule") && r.method() === "POST") asked.push(r.url());
  });
  await generate(page);
  await expect(page.getByRole("button", { name: "Apply schedule" })).toBeEnabled();
  await expect(page.getByText(/\bAI\b/)).toHaveCount(0);
  expect(asked).toEqual([]);
});
