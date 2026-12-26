// The assistant in the corner. Its answers are scripted inside the page
// (fakeAssistant.ts); the moves they make and the changes they apply are real,
// against the real server. What it is told and how its changes are checked is
// the server's side, unit-tested.
import { expect, test, type Page } from "@playwright/test";
import type { AssistantEvent, Change } from "../../lib/assistant/protocol";
import type { ApiAdminUser, ApiSet, ApiTeam } from "../../lib/types";
import { askedOf, fakeAssistant, type Script } from "./fakeAssistant";
import { clearBusyBlocks, gotoReady, login } from "./helpers";

const launcher = (page: Page) => page.getByRole("button", { name: "Open assistant" });
const chat = (page: Page) => page.getByRole("region", { name: "Assistant" });
const box = (page: Page) => page.getByRole("textbox", { name: "Message the assistant" });
const button = (page: Page, name: string) =>
  chat(page).getByRole("button", { name, exact: true });

/** An answer: some events, then done. */
const says = (...events: Script): Script => [...events, { type: "done" }];
const text = (words: string): AssistantEvent => ({ type: "text", text: words });
const suggests = (id: string, label: string, change: Change, danger = false): AssistantEvent => ({
  type: "change",
  suggestion: { id, label, danger, change },
});

/** Sign in, script the answers, and open the chat on a page. */
async function openChat(page: Page, path: string, answers: Script[]) {
  await fakeAssistant(page, answers);
  await gotoReady(page, path);
  await launcher(page).click();
  await expect(box(page)).toBeFocused();
}

/** Say something and wait for the answer to end. */
async function ask(page: Page, words = "Go on") {
  await box(page).fill(words);
  await box(page).press("Enter");
  await expect(chat(page).getByText(words).last()).toBeVisible();
  await expect(button(page, "Stop")).toHaveCount(0);
}

const get = async <T>(page: Page, url: string, orgId?: string) =>
  (await (
    await page.request.get(url, { headers: orgId ? { "x-org-id": orgId } : {} })
  ).json()) as T;

/** The next set with this name. */
async function setCalled(page: Page, label: string): Promise<ApiSet> {
  const set = (await get<ApiSet[]>(page, "/api/sets")).find(
    (s) => s.label === label && Date.parse(s.startsAt) > Date.now()
  );
  expect(set, `no set called ${label}`).toBeTruthy();
  return set!;
}

/** The Sunday Team and one person on it. */
async function onSundayTeam(page: Page, name: string) {
  const team = (await get<ApiTeam[]>(page, "/api/teams")).find((t) => t.name === "Sunday Team")!;
  const find = async () =>
    (await get<ApiAdminUser[]>(page, "/api/admin/users", team.orgId!)).find(
      (u) => u.name === name
    )!;
  return { team, find, person: await find() };
}

test.describe("who gets it", () => {
  test("no key, no trace of it", async ({ page }) => {
    await login(page, "admin");
    await fakeAssistant(page, [], false);
    await gotoReady(page, "/users");
    await page.keyboard.press("Control+/");
    await expect(page.locator("[data-assistant]")).toHaveCount(0);
  });

  test("not on a phone", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await login(page, "admin");
    await fakeAssistant(page, []);
    await gotoReady(page, "/calendar");
    await expect(launcher(page)).toBeHidden();
  });

  test("a member has it, with a member's examples and a member's pages", async ({ page }) => {
    await login(page, "bob");
    await openChat(page, "/calendar", [
      says({ type: "screen", action: { do: "go", page: "team" } }, text("Hm.")),
    ]);
    await expect(chat(page).getByText("When do I serve next?")).toBeVisible();
    await ask(page);
    await expect(chat(page).getByText("Only admins can open Team.")).toBeVisible();
    await expect(page).toHaveURL(/\/calendar/);
  });
});

test.describe("the panel", () => {
  test("shortcut opens it, Escape closes it, and the focus goes back", async ({ page }) => {
    await login(page, "admin");
    await fakeAssistant(page, []);
    await gotoReady(page, "/calendar");
    await expect(launcher(page)).toBeVisible();
    const tab = page.getByRole("link", { name: "Availabilities" });
    await tab.focus();
    await page.keyboard.press("Control+/");
    await expect(box(page)).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(chat(page)).toHaveCount(0);
    await expect(tab).toBeFocused();
  });

  test("formats lightly and never draws HTML from the model", async ({ page }) => {
    await login(page, "admin");
    await openChat(page, "/calendar", [
      says(text("**Two** are free:\n- Bob\n- Kate <img src=x onerror=alert(1)>")),
    ]);
    await ask(page);
    await expect(chat(page).locator("strong")).toHaveText("Two");
    await expect(chat(page).getByRole("listitem")).toHaveText([
      "Bob",
      "Kate <img src=x onerror=alert(1)>",
    ]);
    await expect(chat(page).locator("img")).toHaveCount(0);
  });

  test("lies over the page: nothing moves for it, and it can be dragged", async ({ page }) => {
    await login(page, "admin");
    const set = await setCalled(page, "Sunday Morning");
    await fakeAssistant(page, []);
    await gotoReady(page, `/calendar?set=${set.id}`);
    const dialog = page.getByRole("dialog");
    await expect(dialog.getByRole("heading", { name: "Sunday Morning" })).toBeVisible();
    const before = await dialog.boundingBox();
    await launcher(page).click();
    await expect(box(page)).toBeFocused();
    // Long enough for anything that would slide to have slid.
    await page.waitForTimeout(400);
    expect(await dialog.boundingBox()).toEqual(before);

    const was = (await chat(page).boundingBox())!;
    await page.mouse.move(was.x + 100, was.y + 15);
    await page.mouse.down();
    await page.mouse.move(was.x - 200, was.y - 5000, { steps: 4 });
    await page.mouse.up();
    // Follows the pointer, and stops short of the window's edge.
    await expect
      .poll(async () => (await chat(page).boundingBox())!)
      .toMatchObject({ x: was.x - 300, y: 8 });
    expect(await dialog.boundingBox()).toEqual(before);
  });

  test("Stop keeps what was said, and Retry asks again", async ({ page }) => {
    await login(page, "admin");
    await openChat(page, "/calendar", [
      says(text("I was going"), { pause: 60_000 }, text(" on and on")),
      [text("Hal"), { type: "error", text: "AI is busy." }],
      says(text("All done.")),
    ]);
    await box(page).fill("Tell me");
    await box(page).press("Enter");
    await expect(chat(page).getByText("I was going")).toBeVisible();
    await button(page, "Stop").click();
    await expect(chat(page).getByText("Stopped")).toBeVisible();
    await button(page, "Retry").click();
    await expect(chat(page).getByText("AI is busy.")).toBeVisible();
    await button(page, "Retry").click();
    await expect(chat(page).getByText("All done.")).toBeVisible();
    expect((await askedOf(page)).map((a) => a.turns.length)).toEqual([1, 1, 1]);
  });

  test("a next prompt is one press, and a new chat is empty", async ({ page }) => {
    await login(page, "admin");
    await openChat(page, "/calendar", [
      says(text("Hello."), { type: "next", prompts: ["Show February"] }),
      says(text("Here it is.")),
    ]);
    await ask(page, "Hi");
    await button(page, "Show February").click();
    await expect(chat(page).getByText("Here it is.")).toBeVisible();
    await button(page, "New chat").click();
    await expect(chat(page).getByText("Hello.")).toHaveCount(0);
  });

  test("the conversation outlives a page, a closed panel and a reload, not a sign out", async ({
    page,
  }) => {
    await login(page, "bob");
    await openChat(page, "/calendar", [says(text("I'm still here."))]);
    await ask(page);
    const answer = chat(page).getByText("I'm still here.");
    await page.getByRole("link", { name: "My Schedule" }).first().click();
    await expect(page).toHaveURL(/set-manager/);
    await expect(answer).toBeVisible();
    await button(page, "Close assistant").click();
    await launcher(page).click();
    await expect(answer).toBeVisible();
    await page.reload();
    await launcher(page).click();
    await expect(answer).toBeVisible();

    const kept = () =>
      page.evaluate(() => Object.values(sessionStorage).some((v) => v.includes("still here")));
    expect(await kept()).toBe(true);
    await button(page, "Close assistant").click();
    await page.getByRole("button", { name: /Bob Baker/ }).click();
    await page.getByRole("button", { name: /Sign out|Log out/ }).click();
    await expect(page).toHaveURL(/localhost:\d+\/(login)?$/);
    await expect.poll(kept).toBe(false);
  });
});

test.describe("moving the screen", () => {
  test("to a page, then a month, then a set, in order", async ({ page }) => {
    await login(page, "admin");
    const set = await setCalled(page, "Wednesday Night");
    await openChat(page, "/profile", [
      says(
        { type: "screen", action: { do: "go", page: "calendar" } },
        { type: "screen", action: { do: "date", date: set.startsAt.slice(0, 10) } },
        { type: "screen", action: { do: "point", setIds: [set.id] } },
        { type: "screen", action: { do: "open-set", setId: set.id } },
        text("There it is.")
      ),
    ]);
    await ask(page);
    await expect(chat(page).getByText("Opened Calendar")).toBeVisible();
    await expect(chat(page).getByText("Pointed it out")).toBeVisible();
    await expect(chat(page).getByText(/^Opened Wednesday Night/)).toBeVisible();
    await expect(page).toHaveURL(new RegExp(`set=${set.id}`));
    await expect(
      page.getByRole("dialog").getByRole("heading", { name: "Wednesday Night" })
    ).toBeVisible();
    await expect(box(page)).toBeFocused();
    // The next question says what is open now.
    await ask(page, "And this?");
    const { screen } = (await askedOf(page))[1];
    expect(screen.about.join(" ")).toContain(`[set:${set.id}]`);
    expect(screen.can).toEqual(expect.arrayContaining(["go", "date", "filter", "open-set", "close"]));
  });

  test("filters, views and tabs, each on its own page", async ({ page }) => {
    await login(page, "admin");
    await openChat(page, "/calendar", [
      says({ type: "screen", action: { do: "filter", text: "Bob" } }),
      says(
        { type: "screen", action: { do: "go", page: "org-settings", tab: "Teams" } },
        { type: "screen", action: { do: "go", page: "my-schedule" } }
      ),
      says({ type: "screen", action: { do: "view", view: "nonsense" } }),
    ]);
    await ask(page, "Only Bob");
    await expect(chat(page).getByText("Showing Bob Baker")).toBeVisible();
    await ask(page, "Teams");
    await expect(chat(page).getByText("Opened Org settings · Teams")).toBeVisible();
    await expect(page).toHaveURL(/set-manager/);
    await ask(page, "Nonsense");
    await expect(chat(page).getByText(/^Pick one of: /)).toBeVisible();
  });

  test("switches org, turns the availability calendar, and closes a set", async ({ page }) => {
    await login(page, "admin");
    const set = await setCalled(page, "Sunday Morning");
    await openChat(page, "/calendar", [
      says(
        { type: "screen", action: { do: "open-set", setId: set.id } },
        { type: "screen", action: { do: "close" } },
        { type: "screen", action: { do: "org", orgId: set.org!.id } },
        { type: "screen", action: { do: "go", page: "availability", tab: "Week" } },
        { type: "screen", action: { do: "date", date: "2027-02-10" } }
      ),
    ]);
    await ask(page);
    const lines = chat(page).getByRole("log").getByText(/^(Opened|Closed|Switched|Showing)/);
    await expect(lines).toHaveCount(5);
    await expect(lines.nth(1)).toHaveText("Closed it");
    await expect(lines.nth(2)).toHaveText("Switched to Sunday Church");
    await expect(lines.nth(3)).toHaveText("Opened Availability · Week");
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await expect(page.locator("main").getByText(/Feb.*2027/).first()).toBeVisible();
  });

  test("to a person, who is ringed on the Team page", async ({ page }) => {
    await login(page, "admin");
    const { person } = await onSundayTeam(page, "Grace Gao");
    await openChat(page, "/calendar", [
      says({ type: "screen", action: { do: "open-person", userId: person.id } }),
    ]);
    await ask(page);
    await expect(page).toHaveURL(/\/users/);
    await expect(page.locator(`#user-card-${person.id}[data-pointed]`)).toBeInViewport();
  });

  test("never throws away a set's unsaved edits", async ({ page }) => {
    await login(page, "admin");
    const set = await setCalled(page, "Sunday Morning");
    const leave: Script = says({ type: "screen", action: { do: "go", page: "profile" } });
    await openChat(page, `/calendar?set=${set.id}`, [leave]);
    const modal = page.getByRole("dialog");
    await modal.getByLabel("More actions").hover();
    await page.getByRole("button", { name: "Private", exact: true }).click();

    await box(page).fill("My profile");
    await box(page).press("Enter");
    await expect(chat(page).getByText("Leave this set without saving its changes?")).toBeVisible();
    await button(page, "Stay").click();
    await expect(modal.getByRole("heading", { name: "Sunday Morning" })).toBeVisible();
    await expect(page).toHaveURL(new RegExp(set.id));

    await box(page).fill("My profile now");
    await box(page).press("Enter");
    await button(page, "Leave").click();
    await expect(page).toHaveURL(/\/profile/);
    expect((await get<ApiSet>(page, `/api/sets/${set.id}`)).isPrivate).toBe(set.isPrivate);
  });
});

test.describe("changes", () => {
  test("wait for Apply; a danger one waits to be ticked; Undo puts it back", async ({ page }) => {
    await login(page, "admin");
    const { team, find, person } = await onSundayTeam(page, "Omar Osei");
    await openChat(page, "/users", [
      says(
        text("Here's what I'd do."),
        suggests("1", "Pause Omar Osei on Sunday Team", {
          do: "team.active",
          userId: person.id,
          teamId: team.id,
          active: false,
        }),
        suggests("2", "Omar Osei can be musical director", {
          do: "team.director",
          userId: person.id,
          on: true,
        }),
        suggests(
          "3",
          "Remove Omar Osei from the organization",
          { do: "team.remove", userId: person.id },
          true
        )
      ),
    ]);
    await ask(page);
    await expect(chat(page).getByRole("checkbox", { checked: true })).toHaveCount(2);
    expect(await find()).toEqual(person);

    await button(page, "Apply 2").click();
    await expect(button(page, "Undo")).toBeEnabled();
    const after = await find();
    expect(after.isMD).toBe(true);
    expect(after.teams.find((t) => t.id === team.id)?.active).toBe(false);

    await button(page, "Undo").click();
    await expect(chat(page).getByText(", Undone")).toHaveCount(2);
    expect(await find()).toEqual(person);

    await button(page, "Dismiss").click();
    await expect(button(page, "Apply")).toHaveCount(0);
    await ask(page, "Thanks");
    const outcomes = (await askedOf(page))[1].turns.flatMap((t) => t.changes ?? []);
    expect(outcomes.map((c) => c.outcome)).toEqual(["undone", "undone", "dismissed"]);
  });

  test("a member blocks days, sees them at once, and takes them back", async ({ page }) => {
    await login(page, "kate");
    await clearBusyBlocks(page);
    const day = new Date();
    day.setDate(day.getDate() + 2);
    const date = day.toLocaleDateString("en-CA");
    await openChat(page, "/schedule", [
      says(
        suggests("1", `Block ${date}, all day`, {
          do: "my.block",
          dates: [date],
          startMinute: 0,
          endMinute: 1440,
        })
      ),
    ]);
    await ask(page);
    const blocks = async () =>
      (await get<{ entries: unknown[] }>(page, "/api/availability")).entries.length;
    await button(page, "Apply").click();
    await expect(button(page, "Undo")).toBeEnabled();
    expect(await blocks()).toBe(1);
    await button(page, "Undo").click();
    await expect(chat(page).getByText(", Undone")).toBeVisible();
    expect(await blocks()).toBe(0);
  });

  test("a set can be added and undone; what the server refuses is said", async ({ page }) => {
    await login(page, "admin");
    const { team } = await onSundayTeam(page, "Omar Osei");
    const startsAt = new Date(Date.now() + 9 * 86_400_000).toISOString();
    await openChat(page, "/calendar", [
      says(
        suggests("1", "Add Vespers", {
          do: "set.create",
          orgId: team.orgId!,
          teamId: team.id,
          startsAt,
          durationMinutes: 60,
          label: "Vespers",
        }),
        suggests("2", "Delete a set that's gone", { do: "set.delete", setId: "gone" })
      ),
    ]);
    const vespers = async () =>
      (await get<ApiSet[]>(page, "/api/sets")).filter((s) => s.label === "Vespers").length;
    const before = await vespers();
    await ask(page);
    await button(page, "Apply all").click();
    await expect(chat(page).getByText(/not found/i)).toBeVisible();
    expect(await vespers()).toBe(before + 1);
    await button(page, "Undo").click();
    await expect(chat(page).getByText(", Undone")).toBeVisible();
    expect(await vespers()).toBe(before);
  });
});

test("over the schedule review: opens it, stages a change, and undoes it", async ({ page }) => {
  await login(page, "admin");
  const set = await setCalled(page, "Sunday Morning");
  const seat = set.assignments[0];
  const day = (ahead: number) =>
    new Date(Date.now() + ahead * 86_400_000).toLocaleDateString("en-CA");
  await openChat(page, "/profile", [
    says({ type: "screen", action: { do: "preview", from: day(0), to: day(21) } }),
    says({ type: "screen", action: { do: "auto-schedule" } }),
    says(
      { type: "screen", action: { do: "group", by: "week" } },
      suggests("1", `Take out ${seat.user.name}`, {
        do: "plan.seat",
        key: set.id,
        role: seat.role,
        outUserId: seat.user.id,
        inUserId: null,
      })
    ),
    says(text("Counted.")),
  ]);
  await ask(page, "Preview");
  const save = page.getByRole("button", { name: "Save Changes" });
  await expect(save).toBeVisible();

  await ask(page, "Fill the rest");
  await expect(chat(page).getByText("Filled the open seats")).toBeVisible();
  await ask(page, "Take one out");
  await expect(chat(page).getByText("Grouped by week")).toBeVisible();
  await button(page, "Apply").click();
  await expect(button(page, "Undo")).toBeEnabled();
  await ask(page, "How many now?");
  const seatsSent = (await askedOf(page)).map((a) =>
    ((a.screen.plan as { sets: { seats: unknown[] }[] } | undefined)?.sets ?? []).reduce(
      (n, s) => n + s.seats.length,
      0
    )
  );
  expect(seatsSent[3]).toBe(seatsSent[2] - 1);

  await button(page, "Undo").click();
  await expect(chat(page).getByText(", Undone")).toBeVisible();
  // Staged and taken back: nobody's real seat moved.
  expect((await get<ApiSet>(page, `/api/sets/${set.id}`)).assignments).toHaveLength(
    set.assignments.length
  );
  await box(page).press("Escape");
  await expect(launcher(page)).toBeVisible();
  await expect(save).toBeVisible();
});
