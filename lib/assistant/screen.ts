// Moving the screen for the assistant. Each page says what it shows and which
// moves it can make (components/assistant/useScreen.ts), and `runMove` carries
// out one ScreenAction at a time against whatever is on screen then: it goes
// to the right page first when it must, waits for that page to be ready, and
// never closes unsaved work without asking.
//
// Kept outside React on purpose. A page registers a ref, so nothing here makes
// a page render again, and the chat can stream without touching one.
import type { AppPage, PlanChange, ScreenAction, ScreenActionName } from "./protocol";

type Handler<K extends ScreenActionName> = (
  action: Extract<ScreenAction, { do: K }>
) => string | void | Promise<string | void>;

/** The moves a page can make. Each may answer with the words for what it did. */
export type Handlers = { [K in ScreenActionName]?: Handler<K> };

/** What a schedule under review lets the assistant do to it. */
export interface PlanDesk {
  /** The plan as it stands, for the question. */
  read: () => unknown;
  /** Stage these, saying for each whether it took, and how to take them back. */
  apply: (changes: PlanChange[]) => { applied: boolean[]; undo: () => boolean };
}

export interface Screen {
  /** A page, or something open over one: a set, the schedule review. */
  name: AppPage | "set" | "review";
  /** What it's called once opened: "Sunday Morning, Sun, Jan 11". */
  title?: string;
  /** False while it's still loading. */
  ready: boolean;
  /** What's on it, in a few plain lines. Read only when a question is sent. */
  about: () => string[];
  handlers: Handlers;
  /** What would be lost by leaving, in words, or null when nothing would. */
  unsaved?: () => string | null;
  /** Read everything again: something on it was just changed. */
  refresh?: () => unknown;
  plan?: PlanDesk;
}

/** A page's screen, read through a ref so it is always the latest render's. */
type ScreenRef = { current: Screen };

const PAGES: Record<AppPage, { path: string; title: string; admin?: boolean }> = {
  calendar: { path: "/calendar", title: "Calendar" },
  "my-schedule": { path: "/set-manager", title: "My Schedule" },
  availability: { path: "/schedule", title: "Availability" },
  create: { path: "/create", title: "Create", admin: true },
  team: { path: "/users", title: "Team", admin: true },
  approvals: { path: "/approvals", title: "Approvals", admin: true },
  "org-settings": { path: "/orgs", title: "Org settings" },
  profile: { path: "/profile", title: "Profile" },
};

/** Which page a path is, or null for one that isn't the assistant's. */
export function pageAt(path: string): AppPage | null {
  const names = Object.keys(PAGES) as AppPage[];
  return names.find((name) => PAGES[name].path === path) ?? null;
}

export const isAdminPage = (page: AppPage | null) => !!page && !!PAGES[page].admin;

/** Where a move is made when the page on screen can't make it. */
const HOME: Partial<Record<ScreenActionName, AppPage>> = {
  "open-set": "calendar",
  "open-person": "team",
  preview: "calendar",
};

/** Something the person reads about why a move didn't happen. */
export class CantMove extends Error {}
/** This page hasn't got it, but the move's own page may. */
export class NotHere extends CantMove {}

// ── Who's on screen ───────────────────────────────────────────────────────

/** The page first, then what is open over it, so the last one is on top. */
const screens: ScreenRef[] = [];

let reviewClosed = () => {};
/** Call this when the review goes away, and everything staged on it with it. */
export function whenReviewCloses(then: () => void): void {
  reviewClosed = then;
}

/** A page (or a layer over one) is on screen until the returned call. */
export function addScreen(ref: ScreenRef): () => void {
  // By kind, not by time: React may put a page back after what it opened.
  if (isLayer(ref.current)) screens.push(ref);
  else screens.unshift(ref);
  return () => {
    screens.splice(screens.indexOf(ref), 1);
    if (ref.current.name === "review") reviewClosed();
  };
}

const isLayer = (s: Screen) => s.name === "set" || s.name === "review";
export const topScreen = (): Screen | undefined => screens.at(-1)?.current;
const pageScreen = () => screens.map((r) => r.current).find((s) => !isLayer(s));
const layer = (name: Screen["name"]) =>
  screens.map((r) => r.current).find((s) => s.name === name && s.ready);

/** What's on screen and what it can do, for a question. */
export function describeScreen(): { about: string[]; can: ScreenActionName[]; plan?: unknown } {
  const all = screens.map((r) => r.current).filter((s) => s.ready);
  const can = new Set<ScreenActionName>(["go", "org", "point", "close"]);
  for (const s of all) {
    for (const name of Object.keys(s.handlers) as ScreenActionName[]) can.add(name);
  }
  return {
    about: all.flatMap((s) => s.about()),
    can: [...can],
    plan: all.find((s) => s.plan)?.plan?.read(),
  };
}

/** The schedule being reviewed, if one is open. */
export const planDesk = (): PlanDesk | undefined => layer("review")?.plan;

/**
 * Is something open that a saved change would land underneath: a schedule being
 * reviewed, or a set with edits of its own not saved yet?
 */
export const stagedOver = (): boolean => !!planDesk() || !!layer("set")?.unsaved?.();

/** Everything on screen reads its data again. */
export async function refreshScreens(): Promise<void> {
  await Promise.all(screens.map((r) => r.current.refresh?.()));
}

// ── Waiting ───────────────────────────────────────────────────────────────

const PAGE_MS = 12_000;
const LAYER_MS = 8_000;
const POINT_MS = 2_500;

export const pause = (ms: number) => new Promise<void>((done) => setTimeout(done, ms));

/** Wait for something to be there. Gives back null when it never is. */
export async function until<T>(
  look: () => T | null | undefined | false,
  ms: number = LAYER_MS
): Promise<T | null> {
  const end = Date.now() + ms;
  for (;;) {
    const found = look();
    if (found) return found;
    if (Date.now() > end) return null;
    await pause(40);
  }
}

/** Wait for a layer (a set, the review) to have opened. */
export async function untilLayer(name: "set" | "review", ms?: number): Promise<Screen> {
  const found = await until(() => layer(name), ms);
  if (!found) throw new CantMove("It didn't open in time.");
  return found;
}

// ── Easing and pointing ───────────────────────────────────────────────────

const RING_MS = 4_000;

const calm = () => window.matchMedia("(prefers-reduced-motion: reduce)").matches;

/** What just changed fades in, rather than jumping under the reader. */
function ease(): void {
  if (calm()) return;
  const over = topScreen();
  const box =
    over && isLayer(over)
      ? [...document.querySelectorAll('[role="dialog"]')].at(-1)
      : document.querySelector("main");
  box?.animate([{ opacity: 0.4 }, { opacity: 1 }], { duration: 240, easing: "ease-out" });
}

/** Where a set or a person is drawn, on whichever page this is. */
export function drawnAt(kind: "set" | "person", id: string): HTMLElement | null {
  const it = CSS.escape(id);
  const selector =
    kind === "set"
      ? `[data-set-id="${it}"], [data-set-row="${it}"], li:has(a[href$="set=${it}"])`
      : `#user-card-${it}, [data-user-id="${it}"]`;
  const all = [...document.querySelectorAll<HTMLElement>(selector)];
  // The phone and computer layouts can both be in the page, one of them hidden.
  return all.find((el) => el.getClientRects().length > 0) ?? null;
}

/** Ring these for a few seconds, with the first brought into view. */
async function ring(elements: HTMLElement[], pointedAt: (box: DOMRect) => void): Promise<void> {
  elements[0].scrollIntoView({
    block: "center",
    inline: "center",
    behavior: calm() ? "auto" : "smooth",
  });
  for (const el of elements) {
    el.dataset.pointed = "";
    setTimeout(() => delete el.dataset.pointed, RING_MS);
  }
  if (!calm()) await pause(350);
  pointedAt(elements[0].getBoundingClientRect());
}

// ── Making a move ─────────────────────────────────────────────────────────

/** What the chat lends to a move. */
export interface Shell {
  isAdmin: boolean;
  goTo: (path: string) => void;
  setOrg: (orgId: string | "all") => string;
  /** Ask before losing something. Resolves to whether to go on. */
  ask: (question: string) => Promise<boolean>;
  /** Something was just ringed here, so the chat can get out of its way. */
  pointedAt: (box: DOMRect) => void;
}

/** What a move is about to do, for its line in the chat while it does it. */
export function describeMove(action: ScreenAction): string {
  switch (action.do) {
    case "go":
      return `Opening ${PAGES[action.page]?.title ?? "that page"}`;
    case "org":
      return "Switching org";
    case "date":
      return "Changing the date";
    case "view":
    case "group":
      return "Changing the view";
    case "filter":
      return "Filtering";
    case "open-set":
      return "Opening the set";
    case "open-person":
      return "Finding them";
    case "point":
      return "Pointing it out";
    case "close":
      return "Closing";
    case "preview":
      return "Opening the review";
    case "auto-schedule":
      return "Filling the seats";
  }
}

/** Make one move. Resolves to what happened, or throws a CantMove. */
export async function runMove(action: ScreenAction, shell: Shell): Promise<string> {
  if (action.do === "go") return goTo(action.page, action.tab, shell);
  if (action.do === "org") {
    // The page may already be answering for the org picked on it.
    await clearTheWay(shell);
    return shell.setOrg(action.orgId);
  }
  if (action.do === "close") {
    const closed = await clearTheWay(shell);
    return closed ? "Closed it" : "Nothing was open";
  }
  // On whatever is in front: it only points, so nothing has to move for it.
  if (action.do === "point") return point(action, shell);
  try {
    return await onScreen(action, shell);
  } catch (err) {
    const home = HOME[action.do];
    if (!(err instanceof NotHere) || !home || pageScreen()?.name === home) throw err;
    await goTo(home, undefined, shell);
    return onScreen(action, shell);
  }
}

/** Hand a move to what's on screen, getting anything in front out of the way. */
async function onScreen(action: ScreenAction, shell: Shell): Promise<string> {
  let screen = topScreen();
  if (!screen?.handlers[action.do]) {
    screen = pageScreen();
    if (!screen?.handlers[action.do]) throw new NotHere("That can't be done on this page.");
    await clearTheWay(shell);
  }
  // Looked up again: closing something, or loading, renders the page anew.
  const handler = topScreen()?.handlers[action.do] as
    | ((a: ScreenAction) => string | void | Promise<string | void>)
    | undefined;
  const said = await handler?.(action);
  // React has the change by now; give it a frame to be on screen.
  await pause(60);
  if (action.do !== "open-set" && action.do !== "open-person") ease();
  if (action.do === "open-person") await pointAt([drawnAt("person", action.userId)], shell);
  return said || "Done";
}

/** Ring what was named, if any of it is on screen. */
async function point(
  { setIds = [], userIds = [] }: Extract<ScreenAction, { do: "point" }>,
  shell: Shell
): Promise<string> {
  const look = () => [
    ...setIds.map((id) => drawnAt("set", id)),
    ...userIds.map((id) => drawnAt("person", id)),
  ];
  // A month just turned to may still be fetching its sets.
  await until(() => look().some(Boolean), POINT_MS);
  const count = await pointAt(look(), shell);
  if (count === 0) throw new CantMove("I couldn't find that on this page.");
  return count === 1 ? "Pointed it out" : `Pointed out ${count}`;
}

/** Ring whichever of these are really there, and say how many. */
async function pointAt(found: (HTMLElement | null)[], shell: Shell): Promise<number> {
  const there = found.filter((el): el is HTMLElement => el !== null);
  if (there.length > 0) await ring(there, shell.pointedAt);
  return there.length;
}

/** Open a page, and one of its tabs. Waits until it can be used. */
async function goTo(page: AppPage, tab: string | undefined, shell: Shell): Promise<string> {
  const target = PAGES[page];
  if (!target) throw new CantMove("There's no page like that.");
  if (target.admin && !shell.isAdmin) throw new CantMove(`Only admins can open ${target.title}.`);
  await clearTheWay(shell);
  if (pageScreen()?.name !== page) {
    const risk = pageScreen()?.unsaved?.();
    if (risk && !(await shell.ask(risk))) throw new CantMove("Stayed here");
    shell.goTo(target.path);
  }
  const there = await until(() => {
    const screen = pageScreen();
    return screen?.name === page && screen.ready && screen;
  }, PAGE_MS);
  if (!there) throw new CantMove(`${target.title} didn't open in time.`);
  if (!tab || !there.handlers.view) return `Opened ${target.title}`;
  try {
    return `Opened ${target.title} · ${await there.handlers.view({ do: "view", view: tab })}`;
  } catch (err) {
    // The page did open, so say so: only the tab wasn't there.
    if (!(err instanceof CantMove)) throw err;
    return `Opened ${target.title}. There's no "${tab}" on it`;
  }
}

/**
 * Close whatever is open over the page, asking first when that would lose
 * something. Says whether anything was.
 */
async function clearTheWay(shell: Shell): Promise<boolean> {
  let closed = false;
  // Dialogs no screen speaks for: a form, a list. Bounded, in case one stays.
  for (let tries = 0; tries < 4; tries++) {
    const dialogs = [...document.querySelectorAll('[role="dialog"]')];
    if (dialogs.length <= screens.filter((r) => isLayer(r.current)).length) break;
    const dialog = dialogs.at(-1);
    const hasFields = dialog?.querySelector("input, textarea, select");
    const question = "A window is open. Close it? Anything not saved in it is lost.";
    if (hasFields && !(await shell.ask(question))) throw new CantMove("Left it open");
    dialog?.querySelector<HTMLElement>('[aria-label="Close dialog"]')?.click();
    closed = true;
    await pause(60);
  }
  for (let top = topScreen(); top && isLayer(top); top = topScreen()) {
    const { name } = top;
    const risk = top.unsaved?.();
    if (risk && !(await shell.ask(risk))) throw new CantMove("Left it open");
    await top.handlers.close?.({ do: "close" });
    if (!(await until(() => topScreen()?.name !== name))) throw new CantMove("It wouldn't close.");
    closed = true;
  }
  return closed;
}
