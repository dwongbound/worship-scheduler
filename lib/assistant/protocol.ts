// What the assistant's two halves say to each other: the panel in the browser
// (and later the iPhone app) and POST /api/assistant. Types and names only.
//
// THREE KINDS OF THING IT CAN DO, and the line between them is the bargain:
//   • look something up: the server, as this person, in their own orgs;
//   • move the screen (ScreenAction): runs at once, since nothing is saved;
//   • change something (Change): only ever a SUGGESTION. The person reads our
//     own words for it and presses Apply, and it then goes through the same
//     routes the buttons use, which check everything again.
// Granting admin rights, billing, org keys and deleting an account are in none
// of them on purpose.

// ── The request ───────────────────────────────────────────────────────────

export interface AssistantRequest {
  /** The org in view, or "all". Never trusted: clamped to the caller's own. */
  orgId: string;
  screen: ScreenState;
  turns: ChatTurn[];
}

export interface ScreenState {
  /** Where they are: "/calendar", "/set-manager"… */
  path: string;
  /** What's on it in a few plain lines, written by the page. Data, not orders. */
  about: string[];
  /** Which screen moves this page can do right now, beyond going elsewhere. */
  can: ScreenActionName[];
  /** The review workspace's unsaved plan, when it is open. */
  plan?: unknown;
}

export interface ChatTurn {
  from: "person" | "assistant";
  text: string;
  /** Labels of the changes that came with an assistant turn, and their fate. */
  changes?: { label: string; outcome: "applied" | "dismissed" | "failed" | "undone" }[];
}

// ── Moving the screen ─────────────────────────────────────────────────────

export type AppPage =
  | "calendar"
  | "my-schedule"
  | "availability"
  | "create"
  | "team"
  | "approvals"
  | "org-settings"
  | "profile";

export type ScreenAction =
  | { do: "go"; page: AppPage; tab?: string }
  | { do: "org"; orgId: string | "all" }
  /** "YYYY-MM-DD": the calendar or availability month (or week) holding it. */
  | { do: "date"; date: string }
  | { do: "view"; view: string }
  /** Narrow what's listed. A field left out is left alone, "" clears it. */
  | { do: "filter"; text?: string; status?: string; teamId?: string }
  | { do: "open-set"; setId: string }
  | { do: "open-person"; userId: string }
  /** Ring these for a few seconds and bring the first into view. */
  | { do: "point"; setIds?: string[]; userIds?: string[] }
  | { do: "close" }
  /** The review workspace. Everything here is staged, nothing is saved. */
  | { do: "preview"; from: string; to: string }
  | { do: "group"; by: string }
  | { do: "auto-schedule" };

export type ScreenActionName = ScreenAction["do"];

// ── Changing something ────────────────────────────────────────────────────

/** An edit to the plan being reviewed. Staged, like a hand edit. */
export type PlanChange =
  | { do: "plan.seat"; key: string; role: string; outUserId: string | null; inUserId: string | null }
  | { do: "plan.lead"; key: string; userId: string }
  // No role = everyone on the set.
  | { do: "plan.lock"; key: string; locked: boolean; role: string | null; userId: string | null };

/** The Team page's edits. Admins only. */
export type TeamChange =
  | { do: "team.remove"; userId: string }
  | { do: "team.join"; userId: string; teamId: string; roles: string[] }
  | { do: "team.leave"; userId: string; teamId: string }
  | { do: "team.roles"; userId: string; teamId: string; add: string[]; remove: string[] }
  | { do: "team.active"; userId: string; teamId: string; active: boolean }
  | { do: "team.director"; userId: string; on: boolean }
  | { do: "team.rename"; userId: string; name: string };

/** Sets as they are on the calendar, saved. Admins only, songs aside. */
export type SetChange =
  | { do: "set.create"; orgId: string; teamId: string | null; startsAt: string; durationMinutes: number; label: string | null }
  | { do: "set.edit"; setId: string; startsAt?: string; durationMinutes?: number; label?: string | null }
  | { do: "set.delete"; setId: string }
  | { do: "set.seat"; setId: string; role: string; outUserId: string | null; inUserId: string | null }
  | { do: "set.practice"; setId: string; startsAt: string; endsAt: string }
  | { do: "set.practice-delete"; setId: string; practiceId: string }
  /** The whole list as it should end up, in order. */
  | { do: "set.songs"; setId: string; songs: { title: string; key: string | null }[] };

/** The person's own seats and availability. Anyone. */
export type MyChange =
  | { do: "my.confirm"; assignmentIds: string[] }
  | { do: "my.cover"; assignmentId: string; reason: string }
  | { do: "my.cover-cancel"; assignmentId: string }
  | { do: "my.take"; assignmentId: string }
  | { do: "my.block"; dates: string[]; startMinute: number; endMinute: number }
  | { do: "my.block-weekly"; daysOfWeek: number[]; startMinute: number; endMinute: number; until: string | null }
  | { do: "my.free"; dates: string[] };

/** Admins: approvals and asking for availability. */
export type AdminChange =
  | { do: "admin.decide"; kind: "cover" | "swap"; id: string; approve: boolean }
  | { do: "admin.request"; orgId: string; name: string; startDate: string; endDate: string; teamIds: string[] }
  | { do: "admin.remind"; requestId: string };

export type Change = PlanChange | TeamChange | SetChange | MyChange | AdminChange;

export interface Suggestion {
  /** Unique within the conversation. */
  id: string;
  /** What Apply does, in OUR words, never the model's. */
  label: string;
  /** Worth knowing first: "isn't free that day", "messages 6 people". */
  warning?: string;
  /** Can't be taken back with another click, or messages other people. */
  danger?: boolean;
  change: Change;
}

// ── The answer: one JSON object per line (NDJSON), in this order-free mix ─

export type AssistantEvent =
  /** The next piece of the reply. */
  | { type: "text"; text: string }
  /** What it's busy with, in a few words: "Checking who's free". */
  | { type: "status"; text: string }
  | { type: "screen"; action: ScreenAction }
  | { type: "change"; suggestion: Suggestion }
  /** Something it tried that can't be done, and why. */
  | { type: "refused"; text: string }
  /** Up to three things worth asking next. */
  | { type: "next"; prompts: string[] }
  /** Always last, unless the connection drops. */
  | { type: "done" }
  | { type: "error"; text: string };
