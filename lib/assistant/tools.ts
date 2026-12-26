// The tools the AI is given: what each is called, what it takes, what it says
// it's busy with, and the code behind it. Which ones a person gets depends only
// on whether they're an admin here and whether a schedule is being reviewed, so
// each list is the same every time and the provider can cache it.
import type { AiTool, AiToolCall, AiToolResult } from "../aiConversation";
import { SONG_KEYS } from "../constants";
import {
  availabilityReplies,
  listApprovals,
  recentActivity,
  whoIsFree,
} from "./adminLookups";
import {
  changePlan,
  changeRequests,
  changeTeam,
  PLAN_ASKS,
  REQUEST_ASKS,
} from "./adminChanges";
import type { Input } from "./input";
import {
  findPeople,
  findSets,
  getPerson,
  getSet,
  myAvailability,
  mySchedule,
  openCovers,
} from "./lookups";
import { moveScreen, PAGES } from "./moves";
import { changeMine, MY_ASKS } from "./myChanges";
import { SCREEN_MOVES } from "./request";
import { changeSets, changeSongs, SET_ASKS } from "./setChanges";
import type { Session } from "./session";
import { TEAM_ASKS } from "./team";

interface Tool extends AiTool {
  /** Shown while it runs. */
  status: string;
  /** Who gets it. */
  for: "everyone" | "admins" | "review";
  run: (input: Input, s: Session) => Promise<string>;
}

// Shapes used over and over in the schemas.
const text = (description: string) => ({ type: "string", description });
const oneOf = (values: readonly string[], description?: string) => ({
  type: "string",
  enum: values,
  ...(description && { description }),
});
const list = (items: object, description?: string) => ({
  type: "array",
  items,
  ...(description && { description }),
});
const object = (properties: Record<string, object>, required: string[] = []) => ({
  type: "object",
  properties,
  required,
  additionalProperties: false,
});
const changes = (properties: Record<string, object>, required: string[]) =>
  object({ changes: list(object(properties, required)) }, ["changes"]);

const DATE = "YYYY-MM-DD";
const TIME = "HH:MM, 24-hour";
const SET = text("The set, such as c1");
const PERSON = text("The person, such as p1");
const TEAM = text("The team, such as t1");
const ROLE = text("The role's key, in capitals");

const TOOLS: Tool[] = [
  {
    name: "find_sets",
    description:
      "Sets on the calendar, one line each. Without dates: from today, 31 days on. Give person for the sets someone is on.",
    parameters: object({
      from: text(DATE),
      to: text(DATE),
      person: PERSON,
      team: TEAM,
      name: text("Part of the set's name"),
      status: oneOf(
        ["understaffed", "unconfirmed", "confirmed", "cover"],
        "understaffed = has open seats, unconfirmed = someone hasn't confirmed, cover = someone asked for cover"
      ),
    }),
    status: "Looking through the calendar",
    for: "everyone",
    run: findSets,
  },
  {
    name: "get_set",
    description: "One set in full: every seat and who is in it, songs with keys, practices.",
    parameters: object({ set: SET }, ["set"]),
    status: "Opening that set",
    for: "everyone",
    run: getSet,
  },
  {
    name: "find_people",
    description:
      "People by any part of their name, by team or by role. Leave a field out to not filter by it.",
    parameters: object({ name: text("Any part of their name"), team: TEAM, role: ROLE }),
    status: "Looking for people",
    for: "everyone",
    run: findPeople,
  },
  {
    name: "get_person",
    description:
      "One person: the sets they're on (90 days on unless you give dates) and how many they've done lately.",
    parameters: object({ person: PERSON, from: text(DATE), to: text(DATE) }, ["person"]),
    status: "Checking their schedule",
    for: "everyone",
    run: getPerson,
  },
  {
    name: "my_schedule",
    description:
      "The seats of the person you're talking to, each with a short name (a1) and whether it's confirmed.",
    parameters: object({ from: text(DATE), to: text(DATE) }),
    status: "Checking your schedule",
    for: "everyone",
    run: mySchedule,
  },
  {
    name: "open_covers",
    description: "Seats other people need covered that the person you're talking to could take.",
    parameters: object({}),
    status: "Checking who needs cover",
    for: "everyone",
    run: openCovers,
  },
  {
    name: "my_availability",
    description:
      "When the person you're talking to has said they can't play, and requests for their availability they still owe.",
    parameters: object({}),
    status: "Checking your availability",
    for: "everyone",
    run: myAvailability,
  },
  {
    name: "who_is_free",
    description:
      "Who can play at a time and who said they can't, with how busy each is. Give a set, or a date with start and end.",
    parameters: object({
      set: SET,
      date: text(DATE),
      start: text(TIME),
      end: text(TIME),
      role: ROLE,
      team: TEAM,
    }),
    status: "Checking who's free",
    for: "admins",
    run: whoIsFree,
  },
  {
    name: "list_approvals",
    description: "Covers and swaps waiting for an admin's approval, each with a short name (v1).",
    parameters: object({}),
    status: "Checking approvals",
    for: "admins",
    run: listApprovals,
  },
  {
    name: "availability_replies",
    description:
      "The latest request for availability (r1): who has answered and who still hasn't.",
    parameters: object({}),
    status: "Checking who has answered",
    for: "admins",
    run: availabilityReplies,
  },
  {
    name: "recent_activity",
    description:
      "What changed lately: seats, confirmations, covers, swaps, songs. The last 7 days unless you say otherwise.",
    parameters: object({ days: { type: "integer" }, person: PERSON, set: SET }),
    status: "Reading recent activity",
    for: "admins",
    run: recentActivity,
  },
  {
    name: "move_screen",
    description: `Move the person's screen. It happens at once and saves nothing. One move a call; several calls run in order.
- go: open "page". org-settings takes a tab in "view": general, teams, scheduling, integrations, notifications or customize.
- org: switch to "org", or "all".
- date: show the month or week holding "date".
- view: switch to "view": month or week on availability; 3 months, 6 months or year on my-schedule.
- filter: narrow what's listed. "" clears one. The calendar takes "text" (a person's name, or me), "status" (understaffed, confirmed, unconfirmed, cover or all) and "team". Availability takes "status" (todo or all). Team takes "team". The review takes "text" (a person's name).
- open-set: open "set". open-person: open "person" on the Team page.
- point: ring "sets" or "people" on the page for a few seconds.
- close: close what's open over the page.
- preview: open the schedule review for "from" to "to". On create it makes a new schedule for those dates; from anywhere else it opens the sets already on the calendar. Nothing in it is saved.
- group: in the review, group by "view": type, week or date. auto-schedule: in the review, fill its open seats.`,
    parameters: object(
      {
        do: oneOf(SCREEN_MOVES),
        page: oneOf(PAGES),
        view: text("A tab, view or grouping"),
        org: text("The org, such as o1, or all"),
        date: text(DATE),
        text: text("What to filter by"),
        status: text("One of the words above"),
        team: TEAM,
        set: SET,
        person: PERSON,
        sets: list(SET),
        people: list(PERSON),
        from: text(DATE),
        to: text(DATE),
      },
      ["do"]
    ),
    status: "Moving the screen",
    for: "everyone",
    run: moveScreen,
  },
  {
    name: "change_mine",
    description: `Suggest changes to the person's own seats and availability.
- confirm: say yes to "seats".
- ask_for_cover: ask others to take the one seat in "seats", with a short "reason" if they gave one.
- cancel_cover: take that back. take_cover: take someone else's seat, from open_covers.
- block_days: say they can't play on "dates", or every day "from" one "to" another. All day unless "start" and "end" are given.
- block_weekly: the same every week on "weekdays", until "until" if given.
- free_days: clear what's blocked on those days.`,
    parameters: changes(
      {
        do: oneOf(MY_ASKS),
        seats: list(text("A seat, such as a1")),
        reason: text("In their own words"),
        dates: list(text(DATE)),
        from: text(DATE),
        to: text(DATE),
        weekdays: list(text("Such as Sunday")),
        start: text(TIME),
        end: text(TIME),
        until: text(DATE),
      },
      ["do"]
    ),
    status: "Preparing that",
    for: "everyone",
    run: changeMine,
  },
  {
    name: "change_songs",
    description:
      "Suggest a set's songs. Give the whole list as it should end up, in order, so read the set first.",
    parameters: object(
      {
        set: SET,
        songs: list(
          object({ title: text("The song"), key: oneOf(SONG_KEYS, "Left out if unknown") }, ["title"])
        ),
      },
      ["set", "songs"]
    ),
    status: "Preparing the songs",
    for: "everyone",
    run: changeSongs,
  },
  {
    name: "change_sets",
    description: `Suggest changes to sets on the calendar. Give changes that belong together in one call.
- create: a new one-off set for "team" on "date" from "start" to "end", with a "name" if they gave one.
- edit: a new "date", "start", "end" or "name". Leave out what stays.
- delete: only when they clearly mean the whole set.
- seat: put "in" into "role" in place of "out". Leave out "out" for an open seat, or "in" to open the seat up. Swapping two people is two of these.
- add_practice: on "date" from "start" to "end". remove_practice: cancel "practice".`,
    parameters: changes(
      {
        do: oneOf(SET_ASKS),
        set: SET,
        team: TEAM,
        date: text(DATE),
        start: text(TIME),
        end: text(TIME),
        name: text("The set's name"),
        role: ROLE,
        out: text("Who comes out, such as p1"),
        in: text("Who goes in, such as p2"),
        practice: text("The practice, such as x1"),
      },
      ["do"]
    ),
    status: "Preparing the changes",
    for: "admins",
    run: changeSets,
  },
  {
    name: "change_team",
    description: `Suggest changes to who is on a team and what they do.
- join: add "person" to "team" with "roles". leave: take them off it; they stay in the org.
- add_roles, remove_roles: change which "roles" they have on "team".
- pause, unpause: stop or restart Auto schedule using them on "team". They keep their roles.
- can_lead, cannot_lead: whether they can be a musical director.
- rename: change their name to "name", everywhere.
- remove: out of the organization. Only when they clearly mean that and not one team.`,
    parameters: changes(
      {
        do: oneOf(TEAM_ASKS),
        person: PERSON,
        team: TEAM,
        roles: list(ROLE),
        name: text("Their new name"),
      },
      ["do", "person"]
    ),
    status: "Preparing the changes",
    for: "admins",
    run: changeTeam,
  },
  {
    name: "change_requests",
    description: `Suggest answers to approvals, and asking for availability.
- approve, turn_down: "approval" from list_approvals.
- ask_availability: ask "teams" (everyone if left out) for "from" to "to", with a "name" if they gave one.
- remind: send "request" from availability_replies again.`,
    parameters: changes(
      {
        do: oneOf(REQUEST_ASKS),
        approval: text("Such as v1"),
        request: text("Such as r1"),
        teams: list(TEAM),
        from: text(DATE),
        to: text(DATE),
        name: text("What to call the request"),
      },
      ["do"]
    ),
    status: "Preparing that",
    for: "admins",
    run: changeRequests,
  },
  {
    name: "change_plan",
    description: `Suggest changes to the schedule being reviewed, which isn't saved yet. Its sets are called s1, s2 and so on. Give changes that belong together in one call.
- seat: put "in" into "role" in place of "out". Leave out "out" for an empty seat, or "in" to leave it empty. Swapping two people is two of these.
- lead: make "in" the musical director. They must be on that set.
- lock, unlock: keep Auto schedule from moving "out" in "role", or let it. Leave both out for everyone on the set.`,
    parameters: changes(
      {
        do: oneOf(PLAN_ASKS),
        set: text("The set, such as s1"),
        role: ROLE,
        out: text("Such as p1"),
        in: text("Such as p2"),
      },
      ["do", "set"]
    ),
    status: "Working on the schedule",
    for: "review",
    run: changePlan,
  },
];

/** The tools for this person on this page. */
export function toolsFor(s: Session): Tool[] {
  const isAdmin = s.adminOrgs.length > 0;
  return TOOLS.filter(
    (t) => t.for === "everyone" || (t.for === "admins" ? isAdmin : s.plan !== null)
  );
}

/** One answer from a tool is cut here: it is read, and paid for, every round after. */
const MAX_RESULT = 12_000;

/**
 * Run what the model asked for, in its order. Whatever goes wrong is told to
 * the model in words, so it can put it right or say so. Only this person's own
 * tools can be called, whatever name it uses.
 */
export async function runTools(calls: AiToolCall[], s: Session): Promise<AiToolResult[]> {
  const tools = toolsFor(s);
  const results: AiToolResult[] = [];
  let status = "";
  for (const call of calls) {
    const tool = tools.find((t) => t.name === call.name);
    let content = "";
    let failed = true;
    if (!tool) content = "There's no tool by that name.";
    else if (!call.input) content = "That wasn't valid JSON. Send it again.";
    else {
      if (tool.status !== status) s.emit({ type: "status", text: tool.status });
      status = tool.status;
      try {
        content = await tool.run(call.input, s);
        failed = false;
      } catch (err) {
        console.error(`[assistant] ${tool.name} failed`, err);
        content = "That didn't work just now.";
      }
    }
    const cut = content.length > MAX_RESULT;
    results.push({
      id: call.id,
      content: cut ? `${content.slice(0, MAX_RESULT)}\n(Cut short. Narrow it down.)` : content,
      failed,
    });
  }
  return results;
}
