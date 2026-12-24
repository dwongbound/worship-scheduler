// E2E: phone behavior. The app swaps to a mobile layout below the `sm`/`md`/`lg`
// breakpoints — a floating bottom tab bar replaces the top strip, the calendar
// tab shows a "My sets" list instead of the dense month grid, the Availabilities
// calendar drops away, and desktop-only affordances (the .ics export) hide.
//
// This file backs the "mobile-ios" and "mobile-android" playwright projects
// (see playwright.config.ts): it runs under real device presets — iPhone 16 Pro
// and Galaxy S24 — for their mobile UA, touch, and DPR, and the desktop project
// skips it. So don't set a viewport here; each project's device owns it.
import { expect, test } from "@playwright/test";
import {
  clearBusyBlocks,
  gotoReady,
  login,
  openSetByLabel,
  pickSingleDay,
  requestAvailability,
  sectionByHeading,
} from "./helpers";

test("phone shows the bottom tab bar and navigates with it", async ({ page }) => {
  await login(page, "bob");

  // The desktop tab strip is display:none on phones (getByRole ignores hidden),
  // so only the bottom bar's copy of each tab is reachable — and it navigates.
  const setsTab = page.getByRole("link", { name: "Schedule", exact: true });
  await expect(setsTab).toHaveCount(1);
  await expect(setsTab).toBeVisible();

  // The pill floats just 0.5rem (8px) above the bottom edge plus the safe
  // area, which device emulation reports as 0.
  const bar = page.locator("nav", { has: setsTab });
  const box = await bar.boundingBox();
  const viewport = page.viewportSize();
  expect(box && viewport && Math.round(viewport.height - (box.y + box.height))).toBe(8);

  await setsTab.click();

  await expect(page).toHaveURL(/\/set-manager/);
  await expect(page.getByRole("heading", { name: "Confirmed" })).toBeVisible();
});

test("phone bottom bar: an admin's six labels each fit on one line", async ({ page }) => {
  // Six tabs share the pill; a two-word label wrapped and was cut in half.
  await login(page, "alice");
  const bar = page.locator("nav", { has: page.getByRole("link", { name: "Schedule", exact: true }) });
  await expect(bar.getByRole("link")).toHaveCount(6);
  const cut = await bar.getByRole("link").evaluateAll((links) =>
    links
      .map((link) => link.lastElementChild as HTMLElement)
      .filter((label) => label.scrollHeight > label.clientHeight + 1 || label.scrollWidth > label.clientWidth + 1)
      .map((label) => label.textContent)
  );
  expect(cut).toEqual([]);
});

test("phone calendar shows the My sets list, not the month grid", async ({ page }) => {
  // nina rather than bob: swaps.spec.ts hands bob's Sunday Morning drums to
  // kate, and the whole mobile project runs after the whole desktop one against
  // a db that global-setup seeds once per run — so by the time we get here bob
  // has no Sunday set left. Nothing mutates nina's roster; keep it that way, or
  // move this to another user no spec touches.
  await login(page, "nina");

  // The desktop month grid is hidden — its month-nav "Today" button isn't shown.
  await expect(page.getByRole("button", { name: "Today" })).toHaveCount(0);

  // Instead, the mobile "My sets" list is shown; tapping a set opens its roster.
  const setCard = page.getByText("Sunday Morning").filter({ visible: true }).first();
  await expect(setCard).toBeVisible();
  await setCard.click();

  const modal = page.getByRole("dialog");
  await expect(modal).toBeVisible();
  await expect(modal.getByText("Worship Leader")).toBeVisible();
});

test("phone calendar lists all upcoming sets by default, filterable to mine", async ({
  page,
}) => {
  // nina is on "Sunday Morning" but not "Saturday Prayer"; nothing mutates her
  // roster, so this stays valid across both device projects.
  await login(page, "nina");

  // Default shows every upcoming set — including one nina isn't on.
  await expect(
    page.getByText("Saturday Prayer").filter({ visible: true }).first()
  ).toBeVisible();
  await expect(
    page.getByText("Sunday Morning").filter({ visible: true }).first()
  ).toBeVisible();

  // "My sets" narrows to the ones she holds a slot on. Scope to visible: the
  // desktop month grid is also in the DOM here (hidden) and keeps Saturday
  // Prayer's chip, so an unscoped count would still see that hidden copy.
  // The desktop calendar's "Show sets for" control is also in the DOM (hidden
  // at phone widths) and substring-matches "Show sets"; scope to the visible
  // one, which is the mobile panel's select.
  await page
    .getByLabel("Show sets")
    .filter({ visible: true })
    .selectOption("mine");
  await expect(
    page.getByText("Saturday Prayer").filter({ visible: true })
  ).toHaveCount(0);
  await expect(
    page.getByText("Sunday Morning").filter({ visible: true }).first()
  ).toBeVisible();
});

test("phone: a private set stays hidden from a non-member", async ({ page }) => {
  // kate is neither on the seeded "Private Rehearsal" nor an admin.
  await login(page, "kate");
  const sets = (await (await page.request.get("/api/sets")).json()) as {
    label: string;
  }[];
  expect(sets.find((s) => s.label === "Private Rehearsal")).toBeFalsy();
  await expect(page.getByText("Private Rehearsal")).toHaveCount(0);
});

test("phone: a team-scoped cover shows only to the set's team", async ({ page }) => {
  // "Prayer Cover Mobile" is jack's open keys cover on the Prayer Room team.
  // paul (Prayer Room + keys) sees it; carol (keys, Sunday-only) does not.
  await login(page, "paul");
  await page.goto("/set-manager");
  await expect(
    page
      .locator("li")
      .filter({ hasText: "Prayer Cover Mobile" })
      .filter({ hasText: "requested by Jack Jones" })
  ).toBeVisible();

  await login(page, "carol");
  await page.goto("/set-manager");
  await expect(page.getByText("Prayer Cover Mobile")).toHaveCount(0);
});

test("phone: the set modal's staged edits and sticky footer work on a phone", async ({
  page,
}) => {
  // The detail modal stages every edit behind a sticky Delete · Close · Save
  // row. On a phone that row is the only way to commit or back out — there's no
  // room for it to scroll away — so it's worth proving it's reachable and that
  // the discard guard still names what would be lost.
  await login(page, "admin");
  await page.goto("/calendar");
  await page
    .getByText("Sunday Morning")
    .filter({ visible: true })
    .first()
    .click();

  const modal = page.getByRole("dialog");
  await expect(modal).toBeVisible();
  // Nothing staged yet: Save is inert but present without scrolling.
  const save = modal.getByRole("button", { name: "Save", exact: true });
  await expect(save).toBeVisible();
  await expect(save).toBeDisabled();

  // Stage an edit reachable with one thumb: the ⋮ menu's Private toggle. (The
  // notes box isn't staged — its arrow sends immediately — so it can't stand in
  // for a pending change here.)
  await modal.getByRole("button", { name: "More actions" }).click();
  await page.getByRole("button", { name: "Private", exact: true }).click();
  await expect(modal.getByText("1 unsaved change")).toBeVisible();
  await expect(save).toBeEnabled();

  // Backing out warns, and names the change.
  await modal.getByRole("button", { name: "Close", exact: true }).click();
  const warning = page
    .getByRole("dialog")
    .filter({ hasText: "Discard your changes?" })
    .last();
  await expect(warning.getByText("Made the set private")).toBeVisible();
  await warning.getByRole("button", { name: "Discard changes" }).click();
  await expect(modal).not.toBeVisible();

  // Nothing reached the server.
  const sets = (await (await page.request.get("/api/sets")).json()) as {
    label: string | null;
    isPrivate: boolean;
  }[];
  const sunday = sets.find((s) => s.label === "Sunday Morning");
  expect(sunday?.isPrivate).toBe(false);
});

test("phone My Schedule hides the desktop-only .ics export", async ({ page }) => {
  await login(page, "bob");
  await page.goto("/set-manager");

  await expect(page.getByRole("heading", { name: "Confirmed" })).toBeVisible();
  // The export button is desktop-only (hidden sm:block) — present but not shown.
  await expect(page.getByText("Export all my sets (.ics)")).toBeHidden();
});

test("phone Availabilities blocks a day without the desktop calendar", async ({
  page,
}) => {
  await login(page, "carol");
  // Start from a clean slate: a previous run that died mid-test would have
  // left a block behind, and this test's own "it's gone again" assertion would
  // then fail on the leftover rather than on anything it did.
  await clearBusyBlocks(page);
  await gotoReady(page, "/schedule");

  // The month calendar is desktop-only (hidden below lg); the phone gets the
  // week strip instead, and the form below it still works either way. Neither
  // needs an availability request, unlike the request cards above them.
  // NB this assertion is worth nothing as a WAIT — a locator that doesn't
  // exist yet is "hidden", so before gotoReady it passed on a blank page and
  // let the clicks below start mid-render. gotoReady is the sync point.
  await expect(page.locator("[data-tour='avail-calendar']")).toBeHidden();

  const blockOutTimes = sectionByHeading(page, "Block out times");
  await blockOutTimes.getByRole("button", { name: "Specific times" }).click();
  await blockOutTimes.getByLabel("Dates to block", { exact: true }).click();
  await pickSingleDay(page);
  // No time window is ticked by default — say all day explicitly.
  await blockOutTimes.getByRole("checkbox", { name: "All day" }).click();
  await blockOutTimes.getByRole("button", { name: "Block these times" }).click();

  // It lands in the My availability list as an all-day entry.
  const blockEntry = page.getByRole("listitem").filter({ hasText: "All day" });
  await expect(blockEntry.first()).toBeVisible();

  // Clean up so the block doesn't leak into later specs.
  await page.getByRole("button", { name: "Delete" }).first().click();
  await expect(blockEntry).toHaveCount(0);
});

test("phone week strip blocks a day with one tap", async ({ page }) => {
  await login(page, "carol");
  // Carol's blocks are this file's shared mutable state — five tests add and
  // remove them. Clearing here (rather than trusting the previous test to have
  // tidied up) is what stops one failure from cascading into the rest: the
  // "it's gone again" assertion at the end counts ALL her blocks.
  await clearBusyBlocks(page);
  await gotoReady(page, "/schedule");

  // The strip replaces the desktop calendar below lg: today is always in the
  // week it opens on, and tapping a free day blocks it all day.
  const now = new Date();
  const pad = (n: number) => String(n).padStart(2, "0");
  const todayYmd = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(
    now.getDate()
  )}`;
  // The desktop month grid is still in the DOM (hidden by CSS at this width) and
  // renders a cell per day too, so take the one actually on screen.
  const todayCell = page.locator(`[data-date="${todayYmd}"]:visible`).first();
  await expect(todayCell).toBeVisible();
  await todayCell.click();

  // It lands in the My availability list, and the cell now reads as blocked.
  const blockEntry = page.getByRole("listitem").filter({ hasText: "All day" });
  await expect(blockEntry.first()).toBeVisible();
  await expect(todayCell).toHaveAttribute("aria-pressed", "true");

  // Tapping it again clears the day completely — the same toggle the calendar's
  // click has. (A press-and-hold, or the right-click it stands in for, frees a
  // day whatever is on it; this is the tap-twice path.)
  await todayCell.click();
  await expect(blockEntry).toHaveCount(0);
  await expect(todayCell).toHaveAttribute("aria-pressed", "false");
});

test("phone: adds and deletes a recurring weekly block via the single-panel adder", async ({
  page,
}) => {
  await login(page, "carol");
  await clearBusyBlocks(page); // own state — see the note two tests above
  await gotoReady(page, "/schedule");

  // The single "Block out times" panel does both block kinds behind a toggle;
  // it defaults to specific, so switch to the weekly mode. This is the same
  // adder the desktop test drives — here at phone width, where it stacks to one
  // column instead of the sm two-column grid.
  const blockOutTimes = sectionByHeading(page, "Block out times");
  await blockOutTimes.getByRole("button", { name: "Every week" }).click();
  // Days are a multi-select strip and times a checkbox list: Tuesday is on by
  // default, but no time window is — pick Morning.
  await expect(
    blockOutTimes.getByRole("button", { name: "Tuesday" })
  ).toHaveAttribute("aria-pressed", "true");
  await blockOutTimes.getByRole("checkbox", { name: "Morning (6am–12pm)" }).click();
  await blockOutTimes
    .getByRole("button", { name: "Add recurring block" })
    .click();

  // The row this test created, not just its text: the Delete below has to be
  // THIS row's. `page`-wide `Delete.first()` deleted whichever block happened
  // to sort first — usually but not always this one — so the assertion that
  // followed was a coin flip on what else the run had left in the list.
  const entry = page.getByRole("listitem").filter({ hasText: /Every Tuesday/ });
  await expect(entry.first()).toBeVisible();

  // Clean up.
  await entry.first().getByRole("button", { name: "Delete" }).click();
  await expect(entry).toHaveCount(0);
});

test("phone: submits an availability response and re-opens it for changes", async ({
  page,
}) => {
  await requestAvailability(page);
  await login(page, "carol");
  // Not optional here: the modal below is asserted to say carol is "available
  // the whole time", which is only true with no blocks on her. This test used
  // to inherit that state from whichever test ran before it.
  await clearBusyBlocks(page);
  await gotoReady(page, "/schedule");

  // The submit-confirmation modal is viewport-independent; make sure the whole
  // "Submit response" → confirm → "Make changes" loop works on a phone too.
  await page.getByRole("button", { name: "Submit response" }).click();
  const modal = page
    .getByRole("dialog")
    .filter({ hasText: "Submit your response?" });
  await expect(modal).toBeVisible();
  // Nothing blocked → the modal says so.
  await expect(modal.getByText(/available the whole time/)).toBeVisible();
  await modal.getByRole("button", { name: "Confirm" }).click();
  // The card reports the date it went, in place of the old status pill.
  await expect(page.getByText(/· sent /)).toBeVisible();

  // "Make changes" re-opens it (unsubmits) so the response can be edited.
  await page.getByRole("button", { name: "Make changes" }).click();
  await expect(
    page.getByRole("button", { name: "Submit response" })
  ).toBeVisible();
});

test("phone: the selected request card keeps its text whole and its actions on one row", async ({
  page,
}) => {
  await requestAvailability(page);
  await login(page, "carol");
  // Two buttons, the case that crushed the card: the import only shows where
  // Google is configured, which the test environment isn't — so say it is.
  await page.route("**/api/availability", async (route) => {
    if (route.request().method() !== "GET") return route.continue();
    const res = await route.fetch();
    const body = await res.json();
    await route.fulfill({ response: res, json: { ...body, googleImport: true } });
  });
  await gotoReady(page, "/schedule");

  const actions = page.getByTestId("request-actions");
  await expect(actions).toBeVisible();
  const importBtn = actions.getByTestId("import-google");
  const submit = actions.getByRole("button", { name: "Submit response" });
  const card = actions.locator("xpath=../..");
  const text = actions.locator("xpath=preceding-sibling::div[1]");
  const [cardBox, textBox, rowBox, importBox, submitBox, eyeBox] = await Promise.all([
    card.boundingBox(),
    text.boundingBox(),
    actions.boundingBox(),
    importBtn.boundingBox(),
    submit.boundingBox(),
    card.getByText("Shown on the calendar below").boundingBox(),
  ]);
  // The text gets the card's full width rather than a sliver beside the
  // buttons, its calendar note reads on one line, and the actions sit BELOW.
  expect(textBox!.width).toBeGreaterThan(cardBox!.width * 0.8);
  expect(eyeBox!.height).toBeLessThan(30);
  expect(rowBox!.y).toBeGreaterThanOrEqual(textBox!.y + textBox!.height - 1);
  // One full-width row of 44px buttons, sharing a height, confirm on the right.
  expect(rowBox!.width).toBeGreaterThan(cardBox!.width * 0.8);
  expect(Math.round(importBox!.height)).toBe(Math.round(submitBox!.height));
  expect(submitBox!.height).toBeGreaterThanOrEqual(44);
  expect(Math.abs(importBox!.y - submitBox!.y)).toBeLessThan(1);
  expect(submitBox!.x).toBeGreaterThan(importBox!.x);
});

test("phone: confirmation modal lists a blocked day, and the date picker marks it", async ({
  page,
}) => {
  await requestAvailability(page);
  await login(page, "carol");
  await clearBusyBlocks(page); // see the note in the test above
  await gotoReady(page, "/schedule");

  // No calendar on a phone, so the general "Block out times" form is the only
  // way to block a day inside the active request's window.
  const blockOutTimes = sectionByHeading(page, "Block out times");
  await blockOutTimes.getByRole("button", { name: "Specific times" }).click();
  await blockOutTimes.getByLabel("Dates to block", { exact: true }).click();
  await pickSingleDay(page);
  // No time window is ticked by default — say all day explicitly.
  await blockOutTimes.getByRole("checkbox", { name: "All day" }).click();
  await blockOutTimes.getByRole("button", { name: "Block these times" }).click();

  // Re-opening the picker shows a red "full day" dot on today (the dayMarker).
  await blockOutTimes.getByLabel("Dates to block", { exact: true }).click();
  const todayCell = page
    .getByRole("dialog")
    .getByRole("button", { name: String(new Date().getDate()), exact: true });
  await expect(todayCell.locator(".bg-rose-500")).toBeVisible();
  await page.keyboard.press("Escape");

  // The submit-confirmation modal breaks the blocked day out instead of
  // claiming full availability.
  await page.getByRole("button", { name: "Submit response" }).click();
  const modal = page
    .getByRole("dialog")
    .filter({ hasText: "Submit your response?" });
  await expect(modal).toBeVisible();
  await expect(modal.getByText(/available the whole time/)).toHaveCount(0);
  await expect(modal.getByText("All day")).toBeVisible();
  await modal.getByRole("button", { name: "Modify" }).click();
  await expect(modal).not.toBeVisible();

  // Clean up the block so it doesn't leak into later specs — and WAIT for it to
  // go. Firing the click and ending the test can close the context before the
  // DELETE lands, leaving a stray "All day" block that trips the next spec's
  // "no blocks left" check.
  await page.getByRole("button", { name: "Delete" }).first().click();
  await expect(
    page.getByRole("listitem").filter({ hasText: "All day" })
  ).toHaveCount(0);
});

// ── Covers / Swaps: accepting / rejecting a targeted swap by TAP. ──────────
// Reported symptom: on a phone, tapping "Accept" appeared to freeze the page.
// These use page.tap() rather than .click() on purpose — a tap dispatches real
// touch events, which is the only way SwipePager's window-level touchstart /
// touchmove / touchend handlers (components/SwipePager.tsx) get exercised. A
// mouse click would sail straight past the very code most likely to eat the
// gesture, so it could never reproduce the bug.

/**
 * Sets up a targeted swap proposed TO `toName` by `fromUsername`, entirely over
 * the API so it doesn't depend on which sets earlier specs have already traded.
 *
 * IDEMPOTENT, and that is the point. Proposing is a write, so an attempt that
 * dies anywhere AFTER the POST — a slow login, a slow first render, anything
 * that trips the 30s test timeout — leaves the proposal PENDING. That ties up
 * the proposer's slot, so on the retry `toName` is no longer a swap CANDIDATE
 * and the setup used to fail with a different error than the one that started
 * it ("no swap candidate named …"), taking both retries and the next spec down
 * with it. One transient miss became four hard failures. So when no candidate
 * is on offer, check whether that is because the proposal this helper wants
 * already exists, and treat it as the setup already done.
 *
 * `toUsername` is the recipient's login, needed only for that check: the
 * pending proposal is visible to the person being asked, not the asker.
 */
async function proposeSwapTo(
  page: import("@playwright/test").Page,
  fromUsername: string,
  toName: string,
  toUsername: string
) {
  await login(page, fromUsername);

  // My display name, which is how the recipient's incoming list identifies me.
  const me = (await (await page.request.get("/api/me")).json()) as {
    name: string;
  };

  // Every assignment of mine, newest API shape: { id, role, set: {...} }.
  const mine = (await (await page.request.get("/api/assignments")).json()) as {
    id: string;
    role: string;
    set: { startsAt: string };
  }[];
  expect(mine.length, `${fromUsername} has no assignments`).toBeGreaterThan(0);

  // Find the first of my slots that has `toName` as a swap candidate.
  let fromAssignmentId: string | undefined;
  let toAssignmentId: string | undefined;
  for (const a of mine) {
    const res = await page.request.get(
      `/api/swaps/candidates?assignmentId=${a.id}`
    );
    if (!res.ok()) continue;
    // GET /api/swaps/candidates → { items: [{ toAssignmentId, counterparty }] }
    const body = (await res.json()) as {
      items: { toAssignmentId: string; counterparty: { name: string } }[];
    };
    const hit = (body.items ?? []).find((c) => c.counterparty.name === toName);
    if (hit) {
      fromAssignmentId = a.id;
      toAssignmentId = hit.toAssignmentId;
      break;
    }
  }
  if (!fromAssignmentId) {
    // No candidate on offer. Either a previous attempt already proposed this
    // very trade (see the note above), in which case the setup is done, or the
    // seed genuinely can't make it.
    await login(page, toUsername);
    const incoming = (await (
      await page.request.get("/api/swaps/proposals/incoming")
    ).json()) as { requestedBy: { name: string } }[];
    const already = (incoming ?? []).some(
      (p) => p.requestedBy.name === me.name
    );
    expect(
      already,
      `no swap candidate named "${toName}" for ${fromUsername}, and no pending proposal from ${me.name} either`
    ).toBeTruthy();
    return;
  }

  const proposed = await page.request.post("/api/swaps/propose", {
    data: { fromAssignmentId, toAssignmentId },
  });
  expect(proposed.ok(), `propose failed: ${proposed.status()}`).toBeTruthy();
}

test("phone: tapping Accept on a Cover Request resolves it (no freeze)", async ({
  page,
}) => {
  await proposeSwapTo(page, "erin", "Omar Osei", "omar");

  await login(page, "omar");
  await page.goto("/set-manager");

  const card = page.locator("li").filter({ hasText: "Erin Evans" }).first();
  await expect(card).toBeVisible();

  const accept = card.getByRole("button", { name: "Accept" });
  await expect(accept).toBeVisible();
  await accept.tap();

  // The whole point of the test: the tap must actually resolve. If the page
  // "freezes" (the busy spinner never clears, a stray swipe navigates away, or
  // the full-screen loader latches on) this is what fails.
  await expect(card).toHaveCount(0, { timeout: 15_000 });
  await expect(page).toHaveURL(/\/set-manager/);
  // The accepted slot is now omar's, awaiting an admin's sign-off.
  await expect(page.getByText("Pending approval").first()).toBeVisible();
});

test("phone: tapping Reject on a Cover Request dismisses it (no freeze)", async ({
  page,
}) => {
  await proposeSwapTo(page, "erin", "Omar Osei", "omar");

  await login(page, "omar");
  await page.goto("/set-manager");

  const card = page.locator("li").filter({ hasText: "Erin Evans" }).first();
  await expect(card).toBeVisible();
  await card.getByRole("button", { name: "Reject" }).tap();

  // Reject now opens the decline modal (with an optional note) rather than
  // declining on the spot — so the phone path has to get through the dialog
  // too. Skipping the note is the common case and the one to keep covered
  // here; the note itself is swap-decline.spec.ts's job.
  const modal = page.getByRole("dialog");
  await expect(
    modal.getByRole("heading", { name: "Decline this swap" })
  ).toBeVisible();
  await modal.getByRole("button", { name: "Decline", exact: true }).tap();

  await expect(card).toHaveCount(0, { timeout: 15_000 });
  await expect(page).toHaveURL(/\/set-manager/);
});

// The roster-health dot is a phone-only addition to the "My sets" list: on
// desktop it rides on the month grid's set chips, and the phone has no grid to
// carry it, so the list row is the only place the information can live. Read
// only — safe for both device projects to run.
test("phone My sets rows carry the roster-health dot the month grid can't", async ({
  page,
}) => {
  // nina for the same reason the list test above uses her: nothing mutates her
  // roster, and the mobile project runs against a db the desktop one has
  // already worked over.
  await login(page, "nina");

  // Prove we're on the phone path — the month grid (and its "Today" nav) is
  // gone, so any dot we find belongs to the list.
  await expect(page.getByRole("button", { name: "Today" })).toHaveCount(0);

  // Every dot names its own state, since colour alone can't say which red it
  // is (see components/StatusDot.tsx).
  const dots = page.getByLabel(
    /^(Cover requested|Needs people — open slots|Waiting on confirmations|Fully confirmed)$/
  );
  await expect(dots.first()).toBeVisible();
});

// The notes composer on a phone: the arrow sends on tap (no keyboard needed for
// a one-line note) and the note appears as a bubble under the box. Sending is
// immediate — it is NOT part of the staged Save, which the staged-edits test
// above relies on.
test("phone: sending a note posts it immediately and shows it in the log", async ({
  page,
}, testInfo) => {
  await login(page, "admin");

  // Both device projects run this file against the same seeded db, so the note
  // carries its project's name — the second run then asserts on its OWN bubble
  // rather than tripping over the first's.
  const note = `Phone note from ${testInfo.project.name}`;

  await page.getByText("Wednesday Night").filter({ visible: true }).first().click();
  const modal = page.getByRole("dialog");
  await expect(modal).toBeVisible();

  const box = modal.getByPlaceholder("e.g. Communion Sunday");
  const send = modal.getByRole("button", { name: "Send note" });
  await expect(send).toBeDisabled(); // nothing to send yet

  await box.fill(note);
  await expect(send).toBeEnabled();
  await send.click();

  // Sent, not staged: the box empties and the newest bubble is this note.
  await expect(box).toHaveValue("");
  await expect(modal.getByTestId("note-entry").first()).toContainText(note);

  // It really reached the server — reopening the set (a fresh fetch) still
  // shows it, and the composer comes back empty rather than pre-filled.
  await modal.getByRole("button", { name: "Close", exact: true }).click();
  await expect(modal).not.toBeVisible();
  await page.getByText("Wednesday Night").filter({ visible: true }).first().click();
  await expect(
    page.getByRole("dialog").getByTestId("note-entry").first()
  ).toContainText(note);
  await expect(
    page.getByRole("dialog").getByPlaceholder("e.g. Communion Sunday")
  ).toHaveValue("");
});

test("phone calendar hides the desktop-only Preview Mode button", async ({
  page,
}) => {
  await login(page, "admin");
  await page.goto("/calendar");

  // Preview Mode lives in the month grid's toolbar, and the whole month grid
  // is desktop-only — the phone gets My Schedule instead. It's in the DOM (the
  // wrapper is `hidden md:block`) but never shown.
  await expect(page.getByRole("button", { name: "Preview Mode" })).toBeHidden();
});

// Drag a finger straight down from the top of the page and report whether the
// pull-to-refresh spinner came out, checked BEFORE letting go. CDP touch input,
// so Chromium only — the WebKit project skips the tests that use it.
async function pullDownShowsSpinner(page: import("@playwright/test").Page) {
  const cdp = await page.context().newCDPSession(page);
  const x = 200;
  const touch = (type: "touchStart" | "touchMove" | "touchEnd", y: number) =>
    cdp.send("Input.dispatchTouchEvent", {
      type,
      touchPoints: type === "touchEnd" ? [] : [{ x, y }],
    });
  await touch("touchStart", 260);
  for (let y = 270; y <= 460; y += 15) await touch("touchMove", y);
  const shown = await page.getByTestId("pull-indicator").count();
  await touch("touchEnd", 460);
  return shown > 0;
}

test("phone: pull-to-refresh only on pages with live data", async ({
  page,
  browserName,
}) => {
  test.skip(browserName !== "chromium", "CDP touch input is Chromium-only");
  await login(page, "bob");

  // The calendar's sets come straight from the db: pulling refreshes them.
  await gotoReady(page, "/calendar");
  expect(await pullDownShowsSpinner(page)).toBe(true);

  // A profile has nothing a pull would update, so the gesture doesn't engage —
  // and in particular doesn't full-reload the page through the splash screen.
  await gotoReady(page, "/profile");
  await page.evaluate(() => ((window as unknown as { __kept: boolean }).__kept = true));
  expect(await pullDownShowsSpinner(page)).toBe(false);
  await page.waitForTimeout(800);
  expect(
    await page.evaluate(() => (window as unknown as { __kept?: boolean }).__kept)
  ).toBe(true);
});

test("phone My Schedule: a pending card's buttons share one height", async ({ page }) => {
  // On a narrow phone "Request cover" wraps to two lines; Swap and Confirm
  // must grow with it rather than sit shorter, centred beside it.
  await login(page, "henry");
  await page.goto("/set-manager");
  const cover = page.getByRole("button", { name: "Request cover" }).first();
  await expect(cover).toBeVisible();
  const row = cover.locator("xpath=..");
  const heights = await Promise.all(
    ["Request cover", "Swap", "Confirm"].map(async (name) =>
      Math.round((await row.getByRole("button", { name, exact: true }).boundingBox())!.height)
    )
  );
  expect(new Set(heights).size).toBe(1);
});

test("phone availability: the week view fits the screen", async ({ page }) => {
  await login(page, "carol");
  await page.goto("/schedule");
  await page.getByRole("button", { name: "Week", exact: true }).click();
  const week = page.getByTestId("availability-week-view");
  await expect(week).toBeVisible();
  // Seven day columns and no sideways scroll on a phone.
  const box = (await week.boundingBox())!;
  const viewport = page.viewportSize()!;
  expect(box.x + box.width).toBeLessThanOrEqual(viewport.width);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
    viewport.width
  );
});

test("phone turns away a Preview Mode draft link", async ({ page }) => {
  // The Preview Mode button isn't rendered at this width, so a ?draft= link
  // is the only way the review workspace could be reached on a phone — and
  // it's the form of it made to be pasted into a message. It has to say why
  // it won't open rather than look broken.
  await login(page, "admin");
  await page.goto("/calendar?draft=some-saved-plan");

  await expect(
    page.getByText(/too wide for a phone screen/i)
  ).toBeVisible();
  // And nothing of the workspace itself: no dialog, and no sign it tried.
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(page.getByText(/doesn't match a saved plan/i)).toHaveCount(0);
});

test("the set modal's overflow menu opens fully inside the screen", async ({
  page,
}) => {
  // The bug this guards: the action bar used to carry a 176px load-window
  // picker, which on a phone took the first row by itself and wrapped the
  // "⋮" onto a second row at the FAR LEFT. Its menu hangs leftward from its
  // trigger, so the panel's left edge landed ~86px off the side of the screen
  // and five rows lost their first letters. Two things keep it on screen now —
  // the picker is gone, so the bar is one row again, and lib/dropdownPosition
  // clamps the panel into the viewport whatever the trigger's position.
  await login(page, "paul"); // admin, so the menu has its full set of rows
  const modal = await openSetByLabel(page, "Sunday Morning");

  const viewport = page.viewportSize()!;
  const bar = modal.getByRole("button", { name: "Auto schedule" });
  await expect(bar).toBeVisible();

  await modal.getByRole("button", { name: "More actions" }).click();

  // The menu is portaled to document.body, so it is looked up on the page.
  const item = page.getByRole("button", { name: "Change Roles" });
  await expect(item).toBeVisible();
  const menu = page.locator("div.fixed.z-\\[60\\]").filter({ has: item });
  const box = (await menu.boundingBox())!;

  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(viewport.width);
  expect(box.y + box.height).toBeLessThanOrEqual(viewport.height);

  // And the rows really are readable, not merely in the box.
  const itemBox = (await item.boundingBox())!;
  expect(itemBox.x).toBeGreaterThanOrEqual(0);
});

test("the set modal's overflow trigger stays at the right edge", async ({
  page,
}) => {
  // Not "one row": at 360px the four controls are about ten pixels too wide to
  // share one, and that is fine. What matters is that the group they wrap into
  // is pinned RIGHT. Left-aligned — which is what the parent's justify-between
  // gave it — the "\u22ee" sat near the left of the screen, and a menu that hangs
  // leftward from its trigger had nowhere to go.
  await login(page, "paul");
  const modal = await openSetByLabel(page, "Sunday Morning");

  const more = (await modal
    .getByRole("button", { name: "More actions" })
    .boundingBox())!;
  const bar = (await modal
    .locator("div.mb-3.flex.flex-wrap")
    .first()
    .boundingBox())!;

  // Its right edge sits on the bar's, give or take the border.
  expect(Math.abs(bar.x + bar.width - (more.x + more.width))).toBeLessThan(4);

  // And the group chat button now says what it does.
  await expect(
    modal.getByRole("button", { name: "Create Group" })
  ).toBeVisible();
});

test("the weekly set time form fits a phone: one row of days, a footer in reach", async ({
  page,
}) => {
  // The Create tab's "weekly set time" form was the densest screen on a phone:
  // seven full-word day checkboxes wrapped into three ragged rows of 16px
  // targets, and its Close/Save buttons sat at the end of the scrolling body
  // rather than in the pinned footer. Both are layout facts worth pinning —
  // they only go wrong at this width, where nobody looks.
  await login(page, "admin");
  await gotoReady(page, "/create");
  await page.getByRole("button", { name: "Add weekly set time" }).click();
  const modal = page.getByRole("dialog");
  await expect(modal).toBeVisible();

  // Exactly the seven days, named in full for anyone who can't see the two
  // letters on the button. (Anchored, or "Sunday" would also match the
  // "Sunday Team" chip.)
  const days = modal.getByRole("checkbox", {
    name: /^(Sun|Mon|Tues|Wednes|Thurs|Fri|Satur)day$/,
  });
  await expect(days).toHaveCount(7);

  const boxes = [];
  for (let i = 0; i < 7; i++) boxes.push((await days.nth(i).boundingBox())!);
  const viewport = page.viewportSize()!;

  // One row: every day shares a top edge, and the last one ends on screen.
  const tops = boxes.map((b) => Math.round(b.y));
  expect(new Set(tops).size).toBe(1);
  expect(boxes[0].x).toBeGreaterThanOrEqual(0);
  const last = boxes[6];
  expect(last.x + last.width).toBeLessThanOrEqual(viewport.width);

  // Apple's 44px minimum — a day is a tap target here, not a 16px tick.
  for (const [i, b] of boxes.entries()) {
    expect({ i, tall: b.height >= 44 }).toEqual({ i, tall: true });
  }

  // The actions are in the modal's pinned footer, so they're reachable
  // without scrolling the form to its end, and they carry the phone row's
  // full height.
  const submit = page.locator(".modal-footer").getByRole("button", {
    name: "Add template",
  });
  await expect(submit).toBeVisible();
  expect((await submit.boundingBox())!.height).toBeGreaterThanOrEqual(44);

  // The Slack-channel number and the team chips share one row, half each:
  // a two-digit number and a few short names don't each need a full row, and
  // on a phone a row saved is a row of scrolling saved.
  const lead = modal.getByLabel("Auto Create Slack Channel");
  const team = modal.getByLabel("Team");
  const leadBox = (await lead.boundingBox())!;
  const teamBox = (await team.boundingBox())!;
  // Side by side, not stacked.
  expect(teamBox.x).toBeGreaterThan(leadBox.x + leadBox.width - 1);
  // Neither column takes much over half the form's width.
  expect(leadBox.width).toBeLessThan(viewport.width * 0.55);

  // The two time fields are STACKED here, each the full width of the form:
  // a `type="time"` control has a wide intrinsic size (Safari won't draw one
  // narrower than its own "09:00 AM"), so two of them in half a phone's width
  // is what ran off the side of the modal. They go back side by side at `sm`,
  // which tablet.spec.ts checks.
  const start = (await modal.getByLabel("Start time").boundingBox())!;
  const end = (await modal.getByLabel("End time").boundingBox())!;
  expect(end.y).toBeGreaterThan(start.y + start.height - 1);
  expect(Math.round(end.width)).toBe(Math.round(start.width));

  // And nothing in the form runs off the side of the modal.
  const overflowing = await modal.evaluate((dialog: HTMLElement) => {
    const right = dialog.getBoundingClientRect().right;
    return [...dialog.querySelectorAll("input, select")]
      .filter((el) => el.getBoundingClientRect().right > right + 1)
      .map((el) => (el as HTMLElement).getAttribute("type") ?? el.tagName);
  });
  expect(overflowing).toEqual([]);
});

test("the weekly set time form's times and team shape line up on a phone", async ({
  page,
}) => {
  // On an iPhone the Start/End time boxes ran past the modal's right edge
  // (iOS draws a native time field wider than its box), which also let the
  // whole dialog body be dragged sideways. And the team-shape number boxes
  // were ragged: a long role name ("Worship Leader") squeezed its box, so no
  // two boxes in a column started at the same x.
  await login(page, "admin");
  await gotoReady(page, "/create");
  await page.getByRole("button", { name: "Add weekly set time" }).click();
  const modal = page.getByRole("dialog");
  await expect(modal).toBeVisible();
  await modal.getByRole("button", { name: "Customize team shape" }).click();

  // The time fields sit inside the form's own width, not just the modal's:
  // they end where the Label field ends.
  const labelBox = (await modal.getByLabel("Label").boundingBox())!;
  for (const name of ["Start time", "End time"]) {
    const box = (await modal.getByLabel(name).boundingBox())!;
    expect({ name, right: Math.round(box.x + box.width) }).toEqual({
      name,
      right: Math.round(labelBox.x + labelBox.width),
    });
  }

  // The dialog body never scrolls sideways.
  const body = modal.locator(".overflow-y-auto").first();
  expect(
    await body.evaluate((el) => getComputedStyle(el).overflowX)
  ).toBe("hidden");
  expect(
    await body.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)
  ).toBe(true);

  // Team shape: every number box is the same width, and the boxes form two
  // clean columns — one left edge per column, whatever the label beside it.
  // (The Slack-channel lead days is a number field too, higher up the form;
  // it isn't part of the shape, so only boxes below the times count.)
  const below = (await modal.getByLabel("End time").boundingBox())!;
  const shape = modal.getByRole("spinbutton");
  const boxes = [];
  for (let i = 0; i < (await shape.count()); i++) {
    const b = (await shape.nth(i).boundingBox())!;
    if (b.y > below.y + below.height) boxes.push(b);
  }
  expect(boxes.length).toBeGreaterThan(3);
  const widths = new Set(boxes.map((b) => Math.round(b.width)));
  expect(widths.size).toBe(1);
  const lefts = new Set(boxes.map((b) => Math.round(b.x)));
  expect(lefts.size).toBe(2);
});

test("phone profile: the access keys card fits, with full-width 44px controls", async ({ page }) => {
  // Making a key, its once-only panel and a listed row, all on a phone.
  await login(page, "tess");
  await page.goto("/profile");
  const card = page.getByTestId("access-keys");
  await card.getByLabel("Name for a new key").fill("Phone e2e");
  const create = card.getByRole("button", { name: "Create key" });
  await create.click();
  await expect(card.getByTestId("new-access-key")).toBeVisible();

  const viewport = page.viewportSize()!;
  const box = (await card.boundingBox())!;
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(viewport.width + 1);
  // The long key wraps instead of pushing the page sideways.
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(viewport.width);

  for (const name of ["Copy key", "Create key", "Revoke"]) {
    const control = card.getByRole("button", { name, exact: true });
    expect(Math.round((await control.boundingBox())!.height)).toBeGreaterThanOrEqual(44);
  }

  // Tidy up so the desktop spec starts from an empty card.
  const keys = (await (await page.request.get("/api/access-keys")).json()) as { id: string }[];
  for (const k of keys) await page.request.delete(`/api/access-keys/${k.id}`);
});
