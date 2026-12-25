import { Page, expect, test } from "@playwright/test";
import { login } from "./helpers";

// The assistant in the corner. Its answers are mocked at our own route: what it
// is told and how its changes are checked is unit-tested
// (tests/unit/assistant.test.ts), and no test should bill anyone.

type Body = { view: string; sets?: { key: string; seats: { userId: string; role: string }[] }[] };

/** Pretend a key is set, and answer each message with `reply`. */
async function mockAssistant(page: Page, reply: (body: Body) => unknown) {
  await page.route("**/api/admin/ai-schedule", (route) => route.fulfill({ json: { ready: true } }));
  await page.route("**/api/admin/assistant", (route) =>
    route.fulfill({ json: reply(route.request().postDataJSON()) })
  );
}

async function ask(page: Page, text: string) {
  const box = page.getByRole("textbox", { name: "Message the assistant" });
  await box.fill(text);
  await box.press("Enter");
}

const launcher = (page: Page) => page.getByRole("button", { name: "Open assistant" });

test.beforeEach(async ({ page }) => {
  await login(page, "admin");
});

test("without a key there is no assistant", async ({ page }) => {
  await page.route("**/api/admin/ai-schedule", (route) =>
    route.fulfill({ json: { ready: false } })
  );
  const asked = page.waitForResponse("**/api/admin/ai-schedule");
  await page.goto("/users");
  await asked;
  await expect(launcher(page)).toHaveCount(0);
});

test("on a phone there is no assistant", async ({ page }) => {
  await mockAssistant(page, () => ({}));
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/users");
  await expect(launcher(page)).toBeHidden();
});

test("a team change waits for Apply, then goes through the member's own route", async ({ page }) => {
  await mockAssistant(page, () => ({
    reply: "I can take them out of the organization.",
    suggestions: [
      {
        label: "Remove Sam from the organization",
        warning: "on 2 upcoming sets, which will open up",
        danger: true,
        action: { do: "remove", userId: "someone" },
      },
    ],
    refused: [],
  }));
  // Mocked too, so the seeded team is left as it was.
  const calls: string[] = [];
  await page.route("**/api/admin/users/someone", (route) => {
    calls.push(route.request().method());
    return route.fulfill({ json: { ok: true } });
  });
  await page.goto("/users");
  await launcher(page).click();
  await ask(page, "Remove Sam");

  const chat = page.getByRole("region", { name: "Assistant" });
  await expect(chat.getByText("Remove Sam from the organization")).toBeVisible();
  expect(calls).toEqual([]);
  await chat.getByRole("button", { name: "Apply" }).click();
  await expect(chat.getByText("Applied", { exact: true })).toBeVisible();
  expect(calls).toEqual(["DELETE"]);
});

test("a change to the plan is staged on the card, and Escape keeps the plan open", async ({
  page,
}) => {
  await mockAssistant(page, (body) => {
    const set = body.sets!.find((s) => s.seats.length > 0)!;
    return {
      reply: "I'd take them off that set.",
      suggestions: [
        {
          label: "Take one person out",
          action: {
            do: "seat",
            key: set.key,
            role: set.seats[0].role,
            outUserId: set.seats[0].userId,
            inUserId: null,
          },
        },
      ],
      refused: [],
    };
  });
  await page.addInitScript(() => localStorage.setItem("schedule-tour-seen:generate", "1"));
  await page.goto("/create");
  await page.getByRole("button", { name: "Generate New Schedule" }).click();
  await page.getByRole("spinbutton", { name: "Weeks ahead" }).fill("4");
  await page.getByRole("button", { name: "Generate preview" }).click();
  await expect(page.getByRole("button", { name: "Apply schedule" })).toBeVisible();

  const seats = async () => {
    const request = page.waitForRequest("**/api/admin/assistant");
    await ask(page, "Take someone out");
    const body = (await request).postDataJSON() as Body;
    return body.sets!.reduce((n, s) => n + s.seats.length, 0);
  };
  await launcher(page).click();
  const before = await seats();
  await page.getByRole("button", { name: "Apply", exact: true }).click();
  await expect(page.getByText("Applied", { exact: true })).toBeVisible();
  expect(await seats()).toBe(before - 1);

  await page.getByRole("textbox", { name: "Message the assistant" }).press("Escape");
  await expect(launcher(page)).toBeVisible();
  await expect(page.getByRole("button", { name: "Apply schedule" })).toBeVisible();
});
