// Shapes of the JSON our API routes return, as seen by client components.
// (Dates arrive as ISO strings over the wire.)
import type {
  AssignmentStatus,
  Instrument,
  SetHistoryEventType,
  SlotCapacityMap,
} from "./constants";
import type { AiReport } from "./aiSchedule";
import type { TeamRoleDef } from "./teamRoles";
import type { GuestRoleSpec } from "./guestTeams";

// Re-exported so client components can type a catalog without reaching past
// the Api* shapes they already import.
export type { TeamRoleDef };

// An organization (the tenant boundary). GET /api/orgs returns the caller's
// memberships in this shape.
export interface ApiOrg {
  id: string;
  name: string;
  isAdmin: boolean; // MY role in this org
  // The org's built-in icon key (lib/orgBranding.ts); the navbar's logo.
  // Optional: older callers and test fixtures build ApiOrg without it.
  appIcon?: string;
  brandColor?: string;
  appName?: string;
  loadingMessage?: string;
}

// A ministry team (e.g. "Sunday Team") within one org. Sets target one team;
// users belong to any number of them.
export interface ApiTeam {
  id: string;
  name: string;
  // Only present on GET /api/teams (other endpoints embed just {id, name}).
  orgId?: string;
  // The team's standing Slack channel for weekly summaries (per-set auto group
  // chats are configured on the set/template, not here).
  slackChannelId?: string | null;
  // This team's role catalog, in order — what roles exist HERE, how many of
  // each a set wants by default, and which are admin-only. Present wherever the
  // client needs to render roles (GET /api/teams, and each set's team);
  // absent = fall back to the built-in defaults.
  roles?: TeamRoleDef[];
}

export interface ApiUserRef {
  id: string;
  name: string;
  isMD?: boolean; // musical director (drives the "* (MD)" marker)
}

// One team a person serves on plus the roles they play ON THAT team (roles are
// per-team now). Embedded in ApiMe (their own) and ApiAdminUser (as an admin
// sees each member). `orgId` is present on ApiMe's copy so the profile page can
// group a person's teams by org.
export interface ApiTeamRole {
  id: string;
  name: string;
  orgId?: string;
  roles: Instrument[];
  // The team's own role catalog — what it offers, as opposed to `roles` above,
  // which is what THIS person plays here. Present on GET /api/me (the profile's
  // picker needs it); absent elsewhere, where the page already has the team.
  catalog?: TeamRoleDef[];
  // Whether this person is schedulable on THIS team (per-team, so someone can
  // be active on one team and inactive on another). Inactive people are never
  // auto-scheduled and read as "(inactive)" in the pick + swap lists.
  active: boolean;
}

export interface ApiAssignment {
  id: string;
  role: Instrument;
  status: AssignmentStatus;
  user: ApiUserRef;
  // Set when this seat was borrowed from a guest team — the ApiSetGuestTeam.id
  // it belongs to. Null/absent = an ordinary seat on the set's own team. Role
  // keys are only unique within a team, so this is what tells a guest CHOIR
  // seat apart from the owning team's own CHOIR seat.
  guestTeamId?: string | null;
  // While a handoff waits on an admin (status PENDING_APPROVAL) the seat shows
  // the taker above, but it still belongs to this person until the approval
  // lands — that's who the MD rules count (see lib/md.ts, lib/pendingHandoff.ts).
  // Null/absent on a settled seat, and on endpoints that don't resolve it.
  pendingFromUser?: ApiUserRef | null;
}

// One team lending its people to a set (see lib/guestTeams.ts). `roles` says
// which of THAT team's roles this set borrows and how many of each.
export interface ApiSetGuestTeam {
  id: string;
  teamId: string;
  roles: GuestRoleSpec[];
  // The guest team itself, with its own catalog — the borrowed seats are
  // labelled and filled from this, not from the owning team's roles.
  team: ApiTeam;
}

// One song in a set's setlist (see the Song model). `key` is one of SONG_KEYS
// or null (unspecified); `order` is the 0-based position in the list.
export interface ApiSong {
  id: string;
  title: string;
  key: string | null;
  order: number;
}

export interface ApiSet {
  id: string;
  label: string | null;
  startsAt: string; // ISO datetime
  durationMinutes: number;
  notes: string | null;
  requiresMD: boolean; // set needs a musical director on its team
  // Private ad-hoc set: only org admins + assigned people can see it. The
  // server never returns private sets to anyone else, so this is effectively
  // always visible-to-you when present.
  isPrivate: boolean;
  // The designated MD's userId, or null (none chosen / doesn't require one).
  // Must be an eligible assignee — see lib/md.ts.
  mdUserId: string | null;
  slotCapacities: SlotCapacityMap | null; // null = default team shape
  // Auto-create the set's private Slack channel this many days before it starts
  // (null = off). See Set.groupChatLeadDays.
  groupChatLeadDays?: number | null;
  // The team this set is for (null = open to the whole org, e.g. its team
  // was deleted). Optional because some endpoints return sets without it.
  teamId?: string | null;
  team?: ApiTeam | null;
  // The org the set belongs to (GET /api/sets and /api/swaps include it —
  // drives the org chip when viewing "All orgs").
  org?: { id: string; name: string };
  assignments: ApiAssignment[];
  // Teams lending people to this set (see lib/guestTeams.ts). Present on
  // GET /api/sets; absent on endpoints that don't include it.
  guestTeams?: ApiSetGuestTeam[];
  // The worship leader's setlist, ordered. Present on GET /api/sets; may be
  // absent (undefined) on endpoints that don't include it.
  songs?: ApiSong[];
  // This set's practices, in time order. Present on GET /api/sets and
  // /api/sets/[id]; absent on endpoints that don't include it. Never drawn on
  // the calendar — the set detail modal is the one place they appear.
  practices?: ApiSetPractice[];
  // The set's collaborative Spotify playlist, once created (null before then).
  spotifyPlaylistUrl?: string | null;
}

// My assignment with its set attached (Swaps tab).
export interface ApiMyAssignment {
  id: string;
  role: Instrument;
  status: AssignmentStatus;
  set: Omit<ApiSet, "assignments">;
  // Present only for PENDING_SWAP rows: the open proposal + whether I started
  // it (so the row can offer Cancel vs. pointing me at my Cover Requests).
  pendingSwap: { proposalId: string; isRequester: boolean } | null;
}

// One set I could trade my assignment into (GET /api/swaps/candidates). Same
// role + team as my slot, currently held by `counterparty`.
export interface ApiSwapCandidate {
  toAssignmentId: string;
  role: Instrument;
  status: AssignmentStatus; // the counterparty's current status
  counterparty: ApiUserRef;
  set: {
    id: string;
    label: string | null;
    startsAt: string;
    durationMinutes: number;
    team: { id: string; name: string } | null;
  };
  youAvailable: boolean; // I'm free for their set's date
  theyAvailable: boolean; // they're free for my set's date (any kind of block)
  theyInactive: boolean; // they're marked inactive on this set's team
  // Roles each side ALREADY holds on the other's set — empty when neither is
  // doubling up. Never a blocker (two roles on one set is legitimate), but the
  // picker says so in RED: an availability block is an intention, a seat they
  // already hold is a fact. See lib/sets.ts §5.
  theyAlsoOnYourSet: Instrument[];
  youAlsoOnTheirSet: Instrument[];
}

// A pending targeted swap awaiting MY response (GET /api/swaps/proposals/incoming).
export interface ApiIncomingSwap {
  id: string;
  role: Instrument;
  requestedBy: ApiUserRef;
  reason: string | null; // the proposer's optional note
  giveUp: SwapSetRef; // my current set (I'd give this up)
  receive: SwapSetRef; // their set (I'd take this)
}
export interface SwapSetRef {
  id: string;
  label: string | null;
  startsAt: string;
  org: { id: string; name: string };
}

// Someone else's swap request I could take.
export interface ApiSwapRequest {
  id: string;
  role: Instrument;
  user: ApiUserRef;
  reason: string | null; // the owner's optional cover note
  set: Omit<ApiSet, "assignments">;
}

// One line in a set's activity log (SetDetailModal's History section).
export interface ApiSetHistoryEvent {
  id: string;
  type: SetHistoryEventType;
  // Null for the set-level events (SETLIST_CHANGED, NOTES_CHANGED) — those are
  // about the songs/notes, not a slot.
  role: Instrument | null;
  // Human summary, for SETLIST_CHANGED and NOTES_CHANGED.
  detail: string | null;
  actor: ApiUserRef | null; // null = the auto-scheduler
  targetUser: ApiUserRef | null; // null if that user was later deleted
  previousUser: ApiUserRef | null;
  createdAt: string;
}

// One row of the org-wide Team Activity log (GET /api/admin/activity): a set
// history event plus which set/team it happened on.
export interface ApiActivityEvent extends ApiSetHistoryEvent {
  set: { id: string; label: string | null; startsAt: string };
  teamName: string | null;
}

export interface ApiUnavailability {
  id: string;
  type: "RECURRING" | "SPECIFIC" | "DATE_RANGE";
  dayOfWeek: number | null;
  startMinute: number | null;
  endMinute: number | null;
  startDate: string | null;
  endDate: string | null;
  // RECURRING only: dates ("YYYY-MM-DD") this weekly rule skips, one per day
  // freed on the calendar. Optional so hand-built test fixtures needn't carry
  // it; every reader goes through lib/availability.ts recurringSkips.
  exceptDates?: string[];
  // Set for SPECIFIC blocks (the request/TimeRange they belong to).
  requestId: string | null;
  note: string | null;
  // Written by "Import from Google Calendar" (lib/googleAvailability.ts).
  // Optional so hand-built test fixtures needn't carry it.
  fromGoogle?: boolean;
}

export interface ApiSetTemplate {
  id: string;
  label: string;
  dayOfWeek: number;
  startMinute: number;
  durationMinutes: number;
  requiresMD: boolean; // sets from this template need a musical director
  // Auto-create the generated set's Slack group chat this many days ahead;
  // null = off. Inherited by every set expanded from this template.
  groupChatLeadDays: number | null;
  slotCapacities: SlotCapacityMap | null; // null = default team shape
  teamId: string | null; // team the generated sets belong to
  team: ApiTeam | null;
  // The practices every set expanded from this template starts with, as a
  // weekday + window in the set's own week (see lib/practices.ts). Empty =
  // none, and its LENGTH is the "+2" badge after the time in the Create tab's
  // list.
  practices: ApiTemplatePractice[];
  // People added to the Slack group chat of every set of this recurring set,
  // on top of whoever is on the set (SetTemplateChatMember).
  chatMemberIds?: string[];
}

// One practice on a weekly set time — a weekday and a window, because a weekly
// time has no date of its own. The weekday is the one in the SET's week
// (Mon–Sun); `practiceDates` is the one resolution of that.
export interface ApiTemplatePractice {
  id: string;
  dayOfWeek: number; // 0 = Sunday, read within the set's own Mon–Sun week
  startMinute: number; // minutes from midnight on that day
  endMinute: number; // ditto — a practice is a start and an end, not a length
}

// One practice on a concrete set: an extra calendar event for the people
// already on that set. Never on the app calendar, and never a booking as far
// as the scheduler is concerned.
export interface ApiSetPractice {
  id: string;
  startsAt: string;
  endsAt: string;
}

// An admin's request for their org to submit availability over a date range.
export interface ApiAvailabilityRequest {
  id: string;
  name: string | null; // optional custom name; null → show the date range
  startDate: string; // ISO date
  endDate: string; // ISO date
  createdAt: string;
  // Present on member-facing endpoints (availability, availability-request)
  // where requests from several orgs mix and need an org chip.
  org?: { id: string; name: string };
  // Present on the admin endpoint: the teams this request was aimed at — only
  // their members are asked to fill it in. Empty = the whole org (older
  // requests, and orgs with no teams). See lib/availabilityTargets.ts.
  teams?: { id: string; name: string }[];
}

// GET /api/availability-request: each of my orgs' active request + whether I
// still owe it a response. `needsResponse` = any org still waiting (the dot).
export interface ApiAvailabilityStatus {
  items: { request: ApiAvailabilityRequest; needsResponse: boolean }[];
  needsResponse: boolean;
}

// GET /api/notifications: everything the navbar's reminder dots + banners need,
// in one request. Replaces four parallel badge fetches (swaps, availability,
// profile, teamless). `teamless` is populated only when the query names an org
// the caller administers; otherwise it's an empty list.
export interface ApiNotifications {
  swapCount: number; // open covers + trades awaiting me → the swap dot
  availability: ApiAvailabilityStatus; // the Availabilities dot + banner
  needsRoles: boolean; // no roles on any team yet → the "finish setup" dot
  teamless: { id: string; name: string; username: string }[];
  approvalCount: number; // pending cover/swap approvals in the admin org → dot
}

// One item on the admin Approvals tab (GET /api/admin/approvals). A cover-take
// or a targeted swap that's been accepted/taken and now needs admin sign-off.
export interface ApiApprovalSwap {
  kind: "swap";
  id: string; // proposal id
  role: Instrument;
  reason: string | null;
  createdAt: string;
  requester: ApiUserRef;
  recipient: ApiUserRef;
  receive: SwapSetRef; // requester's set, now the recipient's
  giveUp: SwapSetRef; // recipient's set, now the requester's
}
export interface ApiApprovalCover {
  kind: "cover";
  id: string; // assignment id
  role: Instrument;
  reason: string | null;
  createdAt: string;
  taker: ApiUserRef;
  originalOwner: ApiUserRef | null;
  set: SwapSetRef;
}
export type ApiApproval = ApiApprovalSwap | ApiApprovalCover;

// A scheduled weekly Slack reminder for one team (Org settings page). Carries
// the team's name + Slack channel so the table can flag teams with no channel.
export interface ApiWeeklyReminder {
  id: string;
  teamId: string;
  teamName: string;
  teamSlackChannelId: string | null;
  dayOfWeek: number; // 0=Sun … 6=Sat
  minute: number; // minutes from midnight (server TZ)
  lastSentAt: string | null;
}

// A user as seen by admins (Create + Users tabs): roles, admin flag, and
// whether they've finished entering availability.
export interface ApiAdminUser {
  id: string;
  name: string;
  username: string; // stable, human-readable deep-link key (?user=<username>)
  isAdmin: boolean;
  isMD: boolean; // can be a set's musical director
  // Whether this person has linked their Slack account in THIS org (drives the
  // Team page's Slack-connected badge). Per-org: they may be linked elsewhere.
  slackConnected: boolean;
  // The actual Slack member id for THIS org (null = unset). Admins can edit it
  // from the Team page; used to prefill that inline editor.
  slackUserId: string | null;
  // When true, this person is added to every Slack group chat this org creates,
  // even for sets they aren't on (per-org membership flag).
  alwaysInGroupChats: boolean;
  // Teams this person belongs to, each with the roles they play there — gates
  // which sets/roles they can be scheduled on. Roles are per-team now.
  teams: ApiTeamRole[];
  // Which availability requests this person has marked complete (one row per
  // request). Drives the Availability status panel's per-TimeRange dropdown.
  // completedAt = null → a row that's currently marked "not submitted".
  // edited → re-submitted after having been un-submitted at least once.
  availabilityResponses: {
    requestId: string;
    completedAt: string | null;
    edited: boolean;
    // Free text they left when submitting, or null. Drives the red dot beside
    // their name in the status panel.
    note: string | null;
  }[];
  // When this person can't serve — used to flag them in the assignment
  // dropdowns for a set at a conflicting time, and drawn as a read-only month
  // in the Create tab's availability modal. Dates arrive as ISO strings.
  unavailability: ApiUnavailability[];
}

// ── Staged schedule (Create tab "Generate") ──────────────────────────────
// The auto-scheduler produces a *staged plan* the admin reviews and tweaks
// before committing. Nothing here touches the DB until it's applied via
// POST /api/admin/generate/apply — so no emails/Slack fire during review.

// One proposed person-in-a-role. Names are looked up client-side from the
// admin user list, so only the ids/role travel in the plan.
export interface StagedAssignment {
  userId: string;
  role: Instrument;
  // The real Assignment row this seat came from. Only the calendar's Preview
  // Mode sets it (it stages sets that already exist); a generated plan's seats
  // have no row yet. It's what lets a preview SAVE diff into updates and
  // deletes rather than blind inserts — a seat that keeps its id is the same
  // seat, so swapping its person is an update and keeps its history.
  assignmentId?: string;
  // True when an admin hand-picked this person for this slot in the review
  // modal. Locked slots are HARD constraints for a re-run of "Auto schedule"
  // (they ride along as scheduler `preAssigned`); everything else is thrown
  // away and re-proposed. Clearing the slot (picking "None") drops the lock
  // with the assignment. Never persisted — apply only reads userId/role.
  locked?: boolean;
  // Set when this seat is mid-handoff: the person it still belongs to until an
  // admin approves the cover/swap that moved it (see lib/pendingHandoff.ts).
  // Only Preview Mode sets it, and only the MD rules read it — the seat itself
  // is the taker's (userId above), as the calendar already shows.
  pendingFromUserId?: string | null;
}

// A set the generator would create (or fill), with its proposed roster.
export interface StagedSet {
  // Sets are keyed by their start time (unique per occurrence). New sets have
  // no DB id yet, so `startsAt` is the staging identity used by the editor
  // and by apply to match/create the row.
  startsAt: string; // ISO datetime
  // Overrides `startsAt` as the editor's identity for this row. A generated
  // plan never sets it (one occurrence per template per time), but the
  // calendar's Preview Mode stages sets that ALREADY exist, where two of them
  // — a service and a prayer meeting — can start at the same instant. Never
  // persisted: apply reads startsAt/label to match the row.
  stagingId?: string;
  label: string | null;
  durationMinutes: number;
  requiresMD: boolean; // set needs a musical director on its team
  // The proposed MD's userId (from lib/md.ts defaultMDId), or null if none.
  mdUserId: string | null;
  slotCapacities: SlotCapacityMap | null; // null = default team shape
  // Per-set auto group-chat lead time inherited from the template (days before
  // start; null = off). Baked onto the created set at apply time.
  groupChatLeadDays?: number | null;
  // Team the set belongs to (see ApiSet.teamId). Optional so older plans and
  // test fixtures without a team keep working (= open to everyone).
  teamId?: string | null;
  // Which recurring set (SetTemplate) this occurrence was expanded from. Used
  // by the review modal to tint a set type's cards with the colour picked in
  // the options dialog; apply ignores it. Optional for the same reason teamId
  // is — older plans and fixtures predate it.
  templateId?: string | null;
  // True if an (empty) Set row already exists at this time — apply fills it
  // rather than creating a new one. False = apply creates the set.
  existing: boolean;
  // That existing row's id, so a scheduling rule naming a specific set can
  // find it. Apply ignores it (it matches by startsAt/label). Preview Mode's
  // sets carry their id as `stagingId` instead.
  setId?: string | null;
  assignments: StagedAssignment[];
  // People already on this set in a seat the card does NOT show: a role
  // borrowed from a guest team, which belongs to the LENDING team's catalog
  // and so has no column here (lib/calendarPreview.ts toStagedSet). They are
  // still on the set, so the pick lists leave them out and Auto schedule
  // counts them as taken — otherwise the same person could be seated in a role
  // they already hold as a guest, which the db refuses outright.
  guestSeats?: { userId: string; role: string }[];
}

// The full proposal returned by the preview and posted back to apply.
export interface StagedPlan {
  sets: StagedSet[];
  // Sets in the window we left untouched because they're already staffed.
  skipped: number;
  // Fresh from the generator with an AI to hand it to: the review modal runs
  // the AI pass over it on arrival. Never saved with a draft, or reopening one
  // would pay for the same answer again.
  aiPending?: boolean;
  // What the AI weighed up the last time it ran on this plan. Rides along in a
  // saved draft, so the reasons are still there when it's reopened.
  ai?: AiReport;
  // The balancing state the server's fill started from, shipped so the review
  // modal's "Auto schedule all" can re-run the SAME pure algorithm over the
  // SAME inputs (see lib/scheduler.ts). Without it a client-side re-fill would
  // start every tally at zero and quietly undo the load balancing.
  // Optional so older plans and test fixtures keep type-checking.
  baseline?: {
    // userId → assignments already on the books (upcoming, cross-org).
    counts: Record<string, number>;
    // teamKey(userId, teamId) → the same, split by team.
    teamCounts: Record<string, number>;
    // Dates people are already booked on, for the spacing rule. `teamId` is
    // which team's set it was — only a team-scoped LIMIT reads it.
    booked: {
      userId: string;
      startsAt: string;
      teamId?: string | null;
      setId?: string | null;
    }[];
    // teamId ("" for a team-less set) → who MD'd that team's last set BEFORE
    // this window. Seeds the "don't lead two running" rotation so the modal's
    // re-run starts where the server's did, rather than handing set one back to
    // last week's director.
    previousMDByTeam?: Record<string, string | null>;
    // Real sets around the window, for SAME_PLAYER rules (lib/schedulingRules)
    // whose partner set isn't in the plan.
    fixedSets?: {
      setId?: string | null;
      templateId?: string | null;
      startsAt: string;
      assignments: { userId: string; role: string }[];
    }[];
    // A month either side of bookings, counted only by LIMIT rules.
    periodBookings?: {
      userId: string;
      startsAt: string;
      teamId?: string | null;
      // Which set the booking is, so a PREVIEW of those same sets doesn't
      // count its own staged copy and the db row behind it as two.
      setId?: string | null;
    }[];
  };
}

// One membership row as GET /api/me returns it — the per-org fields the
// profile/org-settings pages read (Slack link status, admin flag). Distinct
// from ApiOrg: this is the shape hung off the current user, not the org list.
export interface ApiMeMembership {
  orgId: string;
  orgName: string;
  isAdmin: boolean;
  slackUserId: string | null;
  // Whether the ORG has connected Slack (bot installed).
  orgSlackConnected: boolean;
  slackTeamName: string | null;
  // Whether the ORG has connected its shared Spotify account, + the account's
  // display name (cosmetic, shown on the org settings page).
  orgSpotifyConnected: boolean;
  spotifyDisplayName: string | null;
  // The connected account's Spotify user id — the label's fallback when the
  // account has no display_name set.
  spotifyUserId: string | null;
  // Whether the ORG has connected Google Calendar (set events + invites). The
  // account itself is admin-only, on /api/google-calendar/status.
  orgGoogleCalendarConnected: boolean;
  // The org's look in the iPhone app (lib/orgBranding.ts): a built-in icon key
  // and an accent colour, defaults already filled in.
  appIcon: string;
  brandColor: string;
  appName: string;
  loadingMessage: string;
}

// The current user's own profile — GET /api/me. Fetched once by AuthGate and
// shared via MeProvider so the profile/org-settings pages don't refetch it.
export interface ApiMe {
  username: string;
  name: string;
  email: string | null;
  // Whether a usable password hash exists (OAuth-only accounts have none).
  hasPassword: boolean;
  // Opt-in (default on) to the daily 6:30 AM Slack digest — see lib/digest.ts.
  dailyDigest: boolean;
  // Opt-in (default on) to being a guest on their sets' Google Calendar
  // events. Off keeps them off the guest list only — see lib/calendarEvent.ts.
  calendarInvites: boolean;
  // Opt-in (default on) to Google EMAILING them about those events, as
  // opposed to just putting them on the calendar. Off is honoured where a
  // per-request parameter allows — lib/calendarEvent.ts notifyForUpdate.
  calendarInviteEmails: boolean;
  // Where those invites are sent instead of `email` — usually a secondary
  // calendar's own address, so the sets land on their own calendar. Null =
  // use `email` (lib/calendarEvent.ts inviteAddress).
  calendarInviteEmail: string | null;
  memberships: ApiMeMembership[];
  // Teams this person serves on, each with the roles they've picked there and
  // the owning org (roles are per-team; the profile page edits them).
  teams: ApiTeamRole[];
}

// A personal access key as /profile lists it (GET /api/access-keys): its label
// and dates, never any part of the key or its hash.
export interface ApiAccessKey {
  id: string;
  name: string;
  // Made "can act for me": may confirm, ask for cover, withdraw it, take covers.
  canWrite: boolean;
  createdAt: string;
  lastUsedAt: string | null;
}

// The one answer that carries the key itself: POST /api/access-keys, once.
export interface ApiNewAccessKey extends ApiAccessKey {
  key: string;
}
