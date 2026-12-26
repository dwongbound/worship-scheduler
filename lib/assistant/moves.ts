// Moving the person's screen. The move is sent to their browser at once, since
// nothing is saved by it; this only checks that the page can do it, that it's
// theirs to see, and turns short names back into ids.
import { toYmd } from "../dates";
import { dayIn, textIn, textsIn, type Input } from "./input";
import type { AppPage, ScreenAction, ScreenActionName } from "./protocol";
import { SCREEN_MOVES } from "./request";
import { readSets } from "./sets";
import type { Session } from "./session";

export const PAGES: AppPage[] = [
  "calendar",
  "my-schedule",
  "availability",
  "create",
  "team",
  "approvals",
  "org-settings",
  "profile",
];
const ADMIN_PAGES: AppPage[] = ["create", "team", "approvals"];
/** The browser goes to the right page by itself for these. */
const FROM_ANYWHERE: ScreenActionName[] = ["go", "org", "open-set", "open-person", "preview"];
/** What a page may be able to do once it's been opened. Its own say is final. */
const ON_ARRIVAL: ScreenActionName[] = ["date", "view", "filter", "point"];
const IN_REVIEW: ScreenActionName[] = ["group", "filter", "auto-schedule", "close"];
const ADMIN_MOVES: ScreenActionName[] = ["open-person", "preview", "auto-schedule", "group"];

/** One move, or why it can't be made. */
export async function moveScreen(input: Input, s: Session): Promise<string> {
  const move = SCREEN_MOVES.find((m) => m === input.do);
  if (!move) return "There's no move like that.";
  if (ADMIN_MOVES.includes(move) && s.adminOrgs.length === 0) return "Only an admin can do that.";
  if (!FROM_ANYWHERE.includes(move) && !s.can.has(move)) {
    return `The page they're on can't do "${move}". It can do: ${[...s.can].join(", ") || "nothing"}. Another page may: go there first.`;
  }
  const action = await readMove(move, input, s);
  if (typeof action === "string") return action;
  if (move === "go") for (const m of ON_ARRIVAL) s.can.add(m);
  if (move === "preview") for (const m of IN_REVIEW) s.can.add(m);
  s.emit({ type: "screen", action });
  s.didSomething = true;
  // The browser has the last word, and this answer can't wait for it.
  return move === "org"
    ? "Sent to their screen. Lookups change over with their next message."
    : "Sent to their screen.";
}

/** The move with everything it names checked, or what's wrong with it. */
async function readMove(
  move: ScreenActionName,
  input: Input,
  s: Session
): Promise<ScreenAction | string> {
  switch (move) {
    case "go": {
      const page = PAGES.find((p) => p === input.page);
      if (!page) return `"page" is one of: ${PAGES.join(", ")}.`;
      if (ADMIN_PAGES.includes(page) && s.adminOrgs.length === 0) {
        return "Only an admin can open that page.";
      }
      const tab = textIn(input.view, 40);
      return { do: "go", page, ...(tab && { tab }) };
    }
    case "org": {
      if (input.org === "all") return { do: "org", orgId: "all" };
      const orgId = s.refs.id("org", input.org);
      return orgId ? { do: "org", orgId } : "That isn't one of their orgs.";
    }
    case "date": {
      const day = dayIn(input.date);
      return day ? { do: "date", date: toYmd(day) } : 'Give "date" as YYYY-MM-DD.';
    }
    case "view":
    case "group": {
      const name = textIn(input.view, 40);
      if (!name) return `Say which in "view".`;
      return move === "view" ? { do: "view", view: name } : { do: "group", by: name };
    }
    case "filter":
      return readFilter(input, s);
    case "open-set": {
      const setId = s.refs.id("set", input.set);
      if (!setId || !(await canSee(s, [setId]))) return "Look that set up with find_sets first.";
      return { do: "open-set", setId };
    }
    case "open-person": {
      const userId = s.refs.id("person", input.person);
      return userId
        ? { do: "open-person", userId }
        : "Look that person up with find_people first.";
    }
    case "point": {
      const setIds = textsIn(input.sets).flatMap((x) => s.refs.id("set", x) ?? []);
      const userIds = textsIn(input.people).flatMap((x) => s.refs.id("person", x) ?? []);
      if (setIds.length + userIds.length === 0) return "Say what to point at, by its short name.";
      if (!(await canSee(s, setIds))) return "Look those sets up with find_sets first.";
      return {
        do: "point",
        ...(setIds.length > 0 && { setIds }),
        ...(userIds.length > 0 && { userIds }),
      };
    }
    case "preview": {
      const from = dayIn(input.from);
      const to = dayIn(input.to);
      if (!from || !to || to < from) return 'Give "from" and "to" as YYYY-MM-DD.';
      return { do: "preview", from: toYmd(from), to: toYmd(to) };
    }
    case "close":
    case "auto-schedule":
      return { do: move };
  }
}

/** A field left out is left alone; "" clears it. */
function readFilter(input: Input, s: Session): ScreenAction | string {
  const teamId = input.team ? s.refs.id("team", input.team) : "";
  if (teamId === null) return "That isn't one of the teams in view.";
  const filter = {
    ...(input.text !== undefined && { text: s.refs.spellOut(textIn(input.text, 80)) }),
    ...(input.status !== undefined && { status: textIn(input.status, 40) }),
    ...(input.team !== undefined && { teamId }),
  };
  if (Object.keys(filter).length === 0) return 'Give "text", "status" or "team" to filter by.';
  return { do: "filter", ...filter };
}

/** Whether every one of these is still a set they may see. */
async function canSee(s: Session, setIds: string[]): Promise<boolean> {
  const unique = [...new Set(setIds)];
  return unique.length === 0 || (await readSets(s, { id: { in: unique } })).length === unique.length;
}
