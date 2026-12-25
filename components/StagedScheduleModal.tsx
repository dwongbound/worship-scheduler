"use client";
// Review step for the Create tab's "Generate" flow. The scheduler proposes a
// plan (POST /api/admin/generate, a dry run); this modal lets the admin move
// people around before committing. Every edit here is LOCAL state — nothing
// is saved (and no emails/Slack fire) until "Apply schedule" posts the final
// plan to /api/admin/generate/apply.
//
// Layout: a near-full-screen workspace. A "Team load" panel across the top
// shows who is playing how often (so the admin can spot over/under-used
// people at a glance); below it, the occurrence cards, grouped either way by
// the toggle in the modal's header (left of the ✕, so scrolling the cards
// can't take it away — and a size up in preview mode, where re-reading the
// season a different way is the main thing you came to do):
//   • By set type — one horizontally-scrolling row per recurring set, so you
//     read one set type's rotation across the weeks.
//   • Chronological (week) — one row per WEEK, weeks running down the page, so
//     you read the calendar as it actually happens: everything in that week
//     side by side (Tuesday morning, Tuesday evening, Thursday…), then the
//     next week below. The date axis pivots from "across the weeks" to "down
//     the weeks".
//   • Chronological (linear) — the same date order with the week breaks taken
//     out: ONE row holding every set in the plan, scrolled end to end. The
//     view for sweeping across a season without a heading every seven days.
//
// FILTERING BY PERSON: clicking names in the Team load panel narrows the
// cards below to the sets those people are on (click a name again to drop it,
// or the banner's Clear to drop them all). Several names are a UNION — every
// set at least one of them is on — so two people picked together read as one
// combined calendar rather than only the sets they share. Grouping is
// untouched, which is how "what does December look like for Steven and John?"
// gets answered without reading every card.
// Every roster dropdown is availability-aware — people who can't serve at a
// set's time are flagged and sorted last (same PlayerSelect the calendar's
// SetDetailModal uses).
//
// LOCKING: picking someone by hand LOCKS them into that slot (indigo box + a
// 🔒 marker). Re-running "Auto schedule" keeps every locked slot exactly as it
// is and re-proposes only the rest, so the admin can pin the two or three
// people they care about and let the algorithm redo the rest around them.
// Clearing a slot (picking "None") — or clicking its 🔒 — releases the lock.
//
// COLOURS: the options dialog can tint each recurring set; those tints arrive
// as `colors` (templateId → hex) and paint the matching cards at half strength,
// so one set type reads as a block however the cards are grouped. Purely a
// reading aid for this review — nothing about it is saved.
//
// PREVIEW MODE (`mode="preview"`): the calendar's admin-only "Preview Mode"
// opens this same workspace over the sets that ALREADY exist, so a whole
// season's rosters read and edit as one screen. Same layout, same cards, same
// load panel, same staged-until-you-commit rule — the differences are:
//   • the footer is Close / Save Draft / Save Changes, and Save first CONFIRMS the batch
//     (how many seat and MD changes across how many sets), then hands the
//     edited sets back for the caller to diff (lib/calendarPreview.previewSaves)
//     and save in one PUT /api/admin/sets/roster;
//   • a preview opens as an exact mirror of the calendar, so it only asks
//     before you leave once something has actually changed;
//   • every real seat opens LOCKED (toStagedSet), so the plan-wide Auto
//     schedule fills only the gaps until the admin unlocks seats — one at a
//     time with a card's 🔒, or all at once with Unlock all (Lock all puts
//     them back);
//   • "Already exists" on every card would be noise, so that badge sits out;
//   • a draft parked here holds one roster per EXISTING set, so it is kept
//     apart from the generate flow's drafts (its own five slots, its own
//     recovery slot) and is reopened by laying it back over the calendar as
//     it stands — see lib/calendarPreview.applyDraftSets.
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from "react";
import Modal from "./common/Modal";
import InfoTooltip from "./common/InfoTooltip";
import AiConsidered from "./AiConsidered";
import Assistant from "./Assistant";
import AiWorking from "./AiWorking";
import OrgRules from "./OrgRules";
import ScheduleHelpModal from "./ScheduleHelpModal";
import { useAiReady } from "./useAiReady";
import AiIcon from "./common/AiIcon";
import Button from "./common/Button";
import Input from "./common/Input";
import Badge from "./common/Badge";
import LoadingDots from "./common/LoadingDots";
import ScrollRow from "./common/ScrollRow";
import PlayerSelect, { type PlayerOption } from "./PlayerSelect";
import { useOrgs } from "./OrgProvider";
import { orgHeaders } from "@/lib/api";
import { tintVars } from "@/lib/colors";
import Select from "./common/Select";
import {
  type Instrument,
} from "@/lib/constants";
import { formatDay, formatTime, startOfWeekMonday } from "@/lib/dates";
import {
  defaultMDId,
  eligibleMDIds,
  isValidMD,
  type MDAssignment,
} from "@/lib/md";
import { buildPlayerOptions } from "@/lib/playerOptions";
import { schedulableRolesByTeam } from "@/lib/roster";
import {
  buildSchedule,
  teamKey,
  type FixedSet,
  type ScheduleOptions,
  type UnavailabilityRule,
} from "@/lib/scheduler";
import {
  ruleSentence,
  type RuleNames,
  type SchedulingRule,
} from "@/lib/schedulingRules";
import {
  conflictedUserIds,
  countAssignments,
  isActiveForSet,
  loadRows,
  lockedCounts,
  copySet,
  designateMDs,
  HOVER_HIGHLIGHT_DELAY_MS,
  maxLoad,
  pasteSet,
  popUndo,
  previousMDForTeam,
  pushUndo,
  type PasteUndo,
  type SetClipboard,
  totalConflicts,
  totalLocked,
  planFixedSets,
  totalRuleHeld,
  totalUnfillable,
  unfillableRoles,
  ruleHeldRoles,
} from "@/lib/stagedPlan";
import {
  AUTOSAVE_INTERVAL_MS,
  draftLabel,
  MAX_DRAFTS,
  type DraftSummary,
} from "@/lib/drafts";
import { hasSeenTour, markTourSeen, scheduleTourKey } from "@/lib/tourSeen";
import {
  DEFAULT_PLAN_METRIC,
  type LoadMetric,
  metricLabel,
  metricToParam,
  parseLoadMetric,
  PLAN_LOAD_METRICS,
} from "@/lib/loadMetrics";
import {
  DEFAULT_TEAM_ROLES,
  roleLabel,
  slottedRoles,
  resolveTeamCapacities,
  teamSupportsMD,
  type TeamRoleDef,
} from "@/lib/teamRoles";
import { describePreviewSaves, previewSaves } from "@/lib/calendarPreview";
import {
  describeSeatWarning,
  ruleWarnings,
  seatKey,
  warningTierLabel,
  type SeatWarning,
} from "@/lib/ruleWarnings";
import { withAiEdits, type AiReport, type AiSet } from "@/lib/aiSchedule";
import { applyPlanActions, type PlanAction, type Suggestion } from "@/lib/assistant";
import { requestAiSchedule } from "@/lib/aiScheduleClient";
import { setLabel, templateLabel, type RuleOptions } from "@/lib/ruleNames";
import type { ApiAdminUser, ApiTeam, StagedPlan, StagedSet } from "@/lib/types";

interface StagedScheduleModalProps {
  plan: StagedPlan | null; // null = closed
  users: ApiAdminUser[]; // for the reassignment dropdowns + name lookups
  // Every team in scope, each carrying its role catalog — a plan spans teams,
  // and each set's roster is drawn from ITS team's roles.
  teams: ApiTeam[];
  // Preview tints from the options dialog, keyed by the recurring set a card
  // came from. Empty (the default) = every card keeps the plain background.
  colors?: Record<string, string>;
  busy: boolean; // an apply is in flight
  // "generate" (the default) is the Create tab's reviewable proposal;
  // "preview" is the calendar's read-only lens over the real schedule.
  mode?: "generate" | "preview";
  // The org the Team load panel's windows are counted in. Defaults to the
  // admin tabs' org, which is the one the Create tab generates under.
  orgId?: string;
  // Commit: "Apply schedule" in the generate flow, "Save Changes" in a
  // Save this plan as a draft, in either workspace. `name` is null for the
  // once-a-minute autosave and for a deliberate save left unnamed; `silent` marks
  // the autosave, which must never surface an error or a spinner.
  // Resolves to whether the plan actually reached the server — the autosave
  // swallows its own failures, so this is the only way the "last saved" stamp
  // can avoid reporting a save that never happened.
  onSaveDraft?: (
    plan: StagedPlan,
    name: string | null,
    silent: boolean
  ) => Promise<boolean>;
  // The draft this preview was opened FROM, if any: its name prefills the save
  // dialog, and the autosave writes back into it rather than the recovery slot.
  openedDraft?: { id: string; name: string | null } | null;
  // A plan is being generated right now. The workspace opens straight away and
  // wears a skeleton until it lands, rather than leaving the options dialog up
  // and then swapping one modal for another.
  loading?: boolean;
  // The org's saved drafts, and a way to remove one. Used only when a save is
  // refused for want of a slot: "delete one first" is the whole remedy, so it
  // has to be doable right there rather than somewhere else.
  drafts?: DraftSummary[];
  onDeleteDraft?: (id: string) => Promise<void>;
  // preview (where the caller diffs the returned sets against what it opened
  // the preview with).
  onApply: (sets: StagedSet[]) => void;
  // Preview only: why the last Save was refused. Shown in the batch confirm,
  // which stays open so the admin can retry or back out.
  applyError?: string;
  onClose: () => void; // discard the staged plan
}

/**
 * The week a set falls in, as a heading: "Week of Aug 24". Weeks run MON–SUN,
 * the way a week is planned: the midweek rehearsals group with the Sunday
 * service they lead up to, rather than that Sunday opening the next block.
 */
function weekLabel(startsAt: string): string {
  const monday = startOfWeekMonday(new Date(startsAt));
  return `Week of ${monday.toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
  })}`;
}

/**
 * The heading over the one group the linear view makes. It still gets a band
 * — the band is what carries the set count and the "filtered to X" pill — but
 * there is only ever one of them, so nothing is being divided up.
 */
const LINEAR_GROUP = "In date order";

/**
 * The picked names as one phrase: "Ada", "Ada or Bo", "Ada, Bo or Cy". "or"
 * rather than "and" because the filter is a union — a shown set has at least
 * one of these people on it, not all of them.
 */
function joinNames(names: string[]): string {
  if (names.length <= 1) return names[0] ?? "";
  return `${names.slice(0, -1).join(", ")} or ${names[names.length - 1]}`;
}

/**
 * The editor's identity for a staged set. Normally its start time (one
 * occurrence per time in a generated plan); Preview Mode stages real calendar
 * sets, where two can share an instant, so those carry an explicit id.
 */
function stagingKey(set: StagedSet): string {
  return set.stagingId ?? set.startsAt;
}

// "09/29/26 11:47 PM" — the viewer's own wall clock, since the only question a
// last-saved stamp answers is "how long ago was that, for me?". The locale is
// pinned to en-US so the order stays mm/dd/yy rather than following the
// browser's, which would make the same string mean two different dates.
function draftStamp(d: Date): string {
  const date = d.toLocaleDateString("en-US", {
    month: "2-digit",
    day: "2-digit",
    year: "2-digit",
  });
  const time = d.toLocaleTimeString("en-US", {
    hour: "numeric",
    minute: "2-digit",
    hour12: true,
  });
  return `${date} ${time}`;
}

// Shared "nothing held" answer, so a plan with no required rules doesn't
// allocate an empty Map per card per render.
const EMPTY_HELD = new Map<Instrument, SchedulingRule[]>();
// The rules holding a seat open, in the exact words the rules editor shows —
// nothing added. The mark beside it already says it's held; what the reader
// needs from the (i) is WHICH rule to go and change.
/**
 * The (!) tooltip on a seat that breaks a rule. It names the rule and then says
 * outright that saving is still fine: a yellow mark that looked like a refusal
 * would have admins hunting for a way round something that was never in the
 * way.
 */
function warnReason(list: SeatWarning[], names: RuleNames): string {
  const reasons = list.map((w) => describeSeatWarning(w, names)).join("; ");
  return `${
    list.length === 1 ? "Breaks a rule you set" : "Breaks rules you set"
  }: ${reasons}. You can still save — rules only steer Auto schedule.`;
}

function heldReason(held: SchedulingRule[], names: RuleNames): string {
  return held.map((r) => ruleSentence(r.params, names)).join("; ");
}

export default function StagedScheduleModal({
  plan,
  users,
  teams,
  colors = {},
  busy,
  mode = "generate",
  orgId: orgIdProp,
  onApply,
  applyError = "",
  onSaveDraft,
  openedDraft,
  loading = false,
  drafts = [],
  onDeleteDraft,
  onClose,
}: StagedScheduleModalProps) {
  const preview = mode === "preview";
  // Which org's numbers the Team load panel asks for. The caller can name it
  // (Preview Mode follows the calendar's org); otherwise it's the admin tabs'
  // org, the one the Create tab generated this plan under.
  const { adminOrgId } = useOrgs();
  const orgId = orgIdProp ?? adminOrgId;
  // Editable copy of the proposal — reset whenever a fresh plan arrives (see the
  // render-phase adoption below). Seeded from the plan rather than from [], so a
  // mount that already HAS one is correct on its very first render instead of
  // painting an empty workspace and filling it in afterwards.
  const [sets, setSets] = useState<StagedSet[]>(plan?.sets ?? []);
  // Who the pointer is resting on, so every OTHER slot holding that person
  // lights up too. A plan is a wall of names across many cards, and the question
  // you keep asking is "where else is this person playing?" — this answers it
  // for a name you can see, and for a candidate you're considering in an open
  // dropdown, before you commit to them. Desktop-only: the styling is gated
  // behind `lg:` in PlayerSelect, since it needs a pointer and a screen wide
  // enough to show several sets at once.
  const [hoveredUserId, setHoveredUserId] = useState<string | null>(null);
  // The highlight waits for the pointer to SETTLE (HOVER_HIGHLIGHT_DELAY_MS).
  // Arriving on a name starts the clock and clears whoever was lit, so the
  // grid can't flicker through every name the cursor crosses on its way
  // somewhere else; leaving (null) clears immediately and cancels the clock.
  const hoverTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const hoverUser = useCallback((userId: string | null) => {
    if (hoverTimer.current) clearTimeout(hoverTimer.current);
    setHoveredUserId(null);
    if (!userId) return;
    hoverTimer.current = setTimeout(
      () => setHoveredUserId(userId),
      HOVER_HIGHLIGHT_DELAY_MS
    );
  }, []);
  // A pending highlight outliving the modal would set state on a dead tree.
  useEffect(
    () => () => {
      if (hoverTimer.current) clearTimeout(hoverTimer.current);
    },
    []
  );
  // Copy/paste: which card is selected, and what's on the clipboard. Selection
  // is by index into `sets` — the same handle every edit here already uses.
  const [selectedIdx, setSelectedIdx] = useState<number | null>(null);
  const [clipboard, setClipboard] = useState<SetClipboard | null>(null);
  // The "Copied!" / "Pasted!" / undo pill currently playing over a card.
  // `seq` only exists to key the element: without it React reuses the node and
  // a second copy onto the same card would never replay the animation.
  const [flash, setFlash] = useState<{
    idx: number;
    kind: "copied" | "pasted" | "undone";
    seq: number;
  } | null>(null);
  const showFlash = useCallback(
    (idx: number, kind: "copied" | "pasted" | "undone") =>
      setFlash((prev) => ({ idx, kind, seq: (prev?.seq ?? 0) + 1 })),
    []
  );
  // Snapshots taken immediately before each paste, oldest first. The rules for
  // pushing and popping this live in lib/stagedPlan.ts — see PasteUndo.
  const [undoStack, setUndoStack] = useState<PasteUndo[]>([]);
  // The guided tour. It is the ONLY explanation of this screen — the paragraph
  // of instructions that used to sit at the top, and the shortcut hint under
  // it, are gone — so it runs unasked the first time a browser gets here.
  // Per mode: the generate flow and Preview Mode are different screens.
  const [helpOpen, setHelpOpen] = useState(false);
  const tourKey = scheduleTourKey(preview ? "preview" : "generate");
  useEffect(() => {
    if (!plan || hasSeenTour(tourKey)) return;
    setHelpOpen(true);
  }, [plan, tourKey]);
  const closeHelp = useCallback(() => {
    markTourSeen(tourKey);
    setHelpOpen(false);
  }, [tourKey]);
  // The Save Draft dialog, and the name being typed into it. Prefilled from the
  // draft this preview came from, so re-saving keeps its name unless you change
  // it. Seeded on open rather than held in sync, or typing would fight the prop.
  const [savingDraft, setSavingDraft] = useState(false);
  const [draftName, setDraftName] = useState("");
  const [draftBusy, setDraftBusy] = useState(false);
  const [draftError, setDraftError] = useState<string | null>(null);
  // Which draft the in-dialog trash is asking about. A second click confirms —
  // deleting is irreversible, but stacking a third modal over the save prompt
  // just to ask would be worse than asking in place.
  const [confirmingDraftId, setConfirmingDraftId] = useState<string | null>(null);
  const [deletingDraftId, setDeletingDraftId] = useState<string | null>(null);
  // When the plan last actually reached the server, autosaves included. A
  // historical fact rather than a freshness claim, so it is never cleared by a
  // later edit — the next autosave, a minute out at most, moves it on.
  const [draftSavedAt, setDraftSavedAt] = useState<string | null>(null);
  // How the cards are grouped (see the header comment). Per-session, not
  // persisted — it's a reading preference for this one review.
  const [view, setView] = useState<"type" | "chrono" | "linear">("type");
  // Narrow the cards to these people's sets; empty = the whole plan. Set by
  // clicking rows in the Team load panel — that list is already "who is
  // carrying how much", so it's the natural place to ask "carrying what?".
  //
  // Several names are a UNION, not an intersection: picking two people shows
  // every set either of them is on. The question being asked here is "what do
  // these two have coming up", and sets they happen to share are the rare
  // case — an intersection would usually come back empty.
  const [filterUserIds, setFilterUserIds] = useState<string[]>([]);
  const toggleFilterUser = useCallback(
    (userId: string) =>
      setFilterUserIds((current) =>
        current.includes(userId)
          ? current.filter((id) => id !== userId)
          : [...current, userId]
      ),
    []
  );
  // A card the filter has hidden must not stay selected, or ⌘/Ctrl+V would
  // paste onto something that isn't on screen. Written as an effect because
  // the selection can go out of view two ways: changing who is picked, and
  // editing the last filtered person off the card that was selected.
  useEffect(() => {
    if (filterUserIds.length === 0 || selectedIdx === null) return;
    const set = sets[selectedIdx];
    if (!set?.assignments.some((a) => filterUserIds.includes(a.userId))) {
      setSelectedIdx(null);
    }
  }, [filterUserIds, selectedIdx, sets]);
  // Guard on the way out: the plan only exists in this component, so closing
  // is the one action here that destroys work. Asked for both exits (Discard
  // and the ✕/backdrop), which is why it wraps onClose rather than sitting on
  // the button.
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  // Generate flow only: the "these seats break a rule" list, shown once when
  // Apply is pressed on a plan that has any.
  const [confirmApply, setConfirmApply] = useState(false);
  // Preview only: the "you're about to save N changes across K sets" step.
  const [confirmSave, setConfirmSave] = useState(false);

  // The AI pass over the plan (runAi, below): how many sets it is looking at
  // right now (null = not running), what it said last time, and why the last
  // try came to nothing.
  const aiReady = useAiReady(orgId);
  const [aiWorking, setAiWorking] = useState<number | null>(null);
  const [aiReport, setAiReport] = useState<AiReport | null>(plan?.ai ?? null);
  const [aiNotice, setAiNotice] = useState("");
  const aiAbort = useRef<AbortController | null>(null);

  const skipAi = useCallback(() => {
    aiAbort.current?.abort();
    setAiWorking(null);
    setAiReport(null);
    setAiNotice("AI was skipped. This schedule uses your other rules only.");
  }, []);

  // A freshly generated plan goes to the AI as soon as it's on screen. On the
  // next tick, so that an effect React runs twice in development asks once.
  useEffect(() => {
    if (!plan?.aiPending || plan.sets.length === 0) return;
    const start = setTimeout(() => {
      void runAi(
        plan.sets,
        () => true,
        (_s, a) => !!a.locked
      );
    }, 0);
    return () => {
      clearTimeout(start);
      aiAbort.current?.abort();
      setAiWorking(null);
    };
    // Once per plan: everything else runAi reads belongs to that plan.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [plan]);

  // Adopt a new plan DURING RENDER, not in an effect.
  //
  // As an effect this ran one render too late, so the first paint after a plan
  // arrived still measured the previous (empty) `sets` — which is what put a
  // fully-drawn "0 sets · 0 assignments" workspace on screen between the
  // skeleton and the real thing. Setting state during render is React's
  // supported way to adjust state when a prop changes: it re-runs this
  // component immediately, before anything is committed to the DOM, so the
  // empty in-between state is never painted at all.
  const [adoptedPlan, setAdoptedPlan] = useState(plan);
  if (plan !== adoptedPlan) {
    setAdoptedPlan(plan);
    setSets(plan?.sets ?? []);
    setConfirmDiscard(false);
    // A filter naming people from the last plan would hide most of this one.
    setFilterUserIds([]);
    setAiReport(plan?.ai ?? null);
    setAiNotice("");
  }

  const nameOf = useMemo(() => {
    const byId = new Map(users.map((u) => [u.id, u.name]));
    return (id: string) => byId.get(id) ?? "Unknown";
  }, [users]);

  // The whole user row by id — the filled slots need their team memberships to
  // tell whether the person sitting there is inactive on this set's team.
  const userById = useMemo(
    () => new Map(users.map((u) => [u.id, u])),
    [users]
  );

  const isMdOf = useMemo(() => {
    const mds = new Set(users.filter((u) => u.isMD).map((u) => u.id));
    return (id: string) => mds.has(id);
  }, [users]);

  // A staged roster in the shape lib/md.ts reads. A seat waiting on an admin's
  // approval (a taken cover, an accepted swap) still belongs to the person
  // handing it over, so the set's MD doesn't move before the handoff is real.
  const mdRoster = (list: StagedSet["assignments"]): MDAssignment[] =>
    list.map((x) => ({
      userId: x.userId,
      role: x.role,
      isMD: isMdOf(x.userId),
      pendingFrom: x.pendingFromUserId
        ? { userId: x.pendingFromUserId, isMD: isMdOf(x.pendingFromUserId) }
        : null,
    }));

  // Who led the nearest EARLIER set on the same team — the person this set's
  // auto-pick should pass over, so nobody directs two in a row. Mirrors the
  // chained pass in app/api/admin/generate so a re-run here reproduces what a
  // fresh server run would produce instead of drifting from it.
  //
  // Per team: two teams meeting the same week rotate independently. Falling
  // back to the plan's seed covers the first set of the run, whose predecessor
  // is a real set from before the window that the client never loaded.
  // Takes the sets ALREADY settled plus the team being decided — never an index
  // into a list that may not contain that set yet. See lib/stagedPlan.
  const previousMDFor = (
    earlier: StagedSet[],
    teamId: string | null | undefined
  ): string | null =>
    previousMDForTeam(earlier, teamId, plan?.baseline?.previousMDByTeam);

  // Autosave the open preview once a minute, so a closed tab or a crash doesn't
  // cost the work. It writes into the draft this preview came from when there is
  // one, and otherwise into the caller's rolling recovery slot — which is why it
  // doesn't consume one of the five keep-slots. Silent by design: an autosave
  // that interrupts you to report a network blip is worse than one that misses.
  //
  // Both the plan and the save function are read through REFS rather than being
  // named as dependencies. That matters: with `sets` in the deps the interval
  // was torn down and restarted on every single edit, so a plan being worked on
  // steadily — exactly the one worth protecting — kept resetting its own timer
  // and never reached a save at all.
  const saveDraftRef = useRef(onSaveDraft);
  saveDraftRef.current = onSaveDraft;
  // The plan as a draft keeps it: with the AI's reasons, and without the "run
  // AI on arrival" mark, which would run (and bill) it again on every reopen.
  const planToSave = ({ aiPending: _done, ...rest }: StagedPlan): StagedPlan => ({
    ...rest,
    sets,
    ai: aiReport ?? undefined,
  });
  const autosavePlanRef = useRef<StagedPlan | null>(null);
  autosavePlanRef.current = plan ? planToSave(plan) : null;
  // Preview Mode only: whether anything has actually been edited. Assigned
  // further down, where `dirty` is computed — the interval reads it at the
  // moment it fires, so order in the render doesn't matter.
  const dirtyRef = useRef(false);

  // Only whether autosaving is possible, so the timer isn't restarted by the
  // caller handing down a new function identity.
  const canAutosave = !!onSaveDraft;
  useEffect(() => {
    if (!plan || !canAutosave) return;
    const timer = setInterval(() => {
      const snapshot = autosavePlanRef.current;
      if (!snapshot) return;
      // An untouched preview is a copy of the calendar: autosaving it would
      // park a recovery draft nobody asked for and put a Drafts button on the
      // screen of someone who only ever looked.
      if (preview && !dirtyRef.current) return;
      void saveDraftRef.current
        ?.(snapshot, null, true)
        .then((landed) => {
          if (landed) setDraftSavedAt(draftStamp(new Date()));
        })
        .catch(() => {});
    }, AUTOSAVE_INTERVAL_MS);
    return () => clearInterval(timer);
  }, [plan, canAutosave, preview]);

  // Every user's unavailability flattened into scheduler rules once, so both the
  // dropdowns and the conflict markers can tell who can't serve at a set's time.
  const rules = useMemo<UnavailabilityRule[]>(
    () =>
      users.flatMap((u) =>
        u.unavailability.map((r) => ({
          userId: u.id,
          type: r.type,
          dayOfWeek: r.dayOfWeek,
          startMinute: r.startMinute,
          endMinute: r.endMinute,
          startDate: r.startDate ? new Date(r.startDate) : null,
          endDate: r.endDate ? new Date(r.endDate) : null,
        }))
      ),
    [users]
  );

  // teamId → that team's role catalog, so each staged set is measured against
  // the roles its own team actually has.
  const catalogs = useMemo(
    () => new Map(teams.map((t) => [t.id, t.roles ?? DEFAULT_TEAM_ROLES])),
    [teams]
  );
  const catalogFor = (set: StagedSet): TeamRoleDef[] =>
    (set.teamId ? catalogs.get(set.teamId) : undefined) ?? DEFAULT_TEAM_ROLES;

  // How a rule's ids read as words, for the "held by a rule" tooltips. The
  // plan has people, teams and role catalogs; a rule naming a recurring set or
  // a specific one falls back to the generic wording RuleNames allows, which
  // still leaves the sentence readable.

  // Copy a selected set's shape + roster with ⌘/Ctrl+C, stamp it onto another
  // with ⌘/Ctrl+V, and take back the last paste with ⌘/Ctrl+Z. Works in both
  // modes: a generated plan and the calendar's Preview Mode are the same editor
  // over the same cards.
  //
  // Bound on the document rather than the cards, because a card is a plain div
  // — making each one focusable just to receive a key event would put every set
  // into the tab order ahead of the controls inside it.
  useEffect(() => {
    if (!plan) return;
    const onKey = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey)) return;
      const key = e.key.toLowerCase();
      if (key !== "c" && key !== "v" && key !== "z") return;
      // Never hijack these from something the user is typing in — the MD
      // picker, the draft-name field, a role's number box — where the browser's
      // own copy/paste/undo is what's wanted.
      const el = e.target as HTMLElement | null;
      if (el?.closest("input, textarea, select, [contenteditable='true']")) return;

      // Undo answers to the PLAN, not to the selection: by the time you want a
      // paste back you may well have clicked the card away.
      if (key === "z") {
        if (undoStack.length === 0) return;
        e.preventDefault();
        const undone = popUndo(undoStack, sets);
        setUndoStack(undone.stack);
        if (!undone.ok) return;
        setSets(undone.sets);
        showFlash(undone.idx, "undone");
        return;
      }

      if (selectedIdx === null) return;
      const source = sets[selectedIdx];
      if (!source) return;

      if (key === "c") {
        e.preventDefault();
        // Resolved against the team catalog, so the clipboard carries the
        // set's EFFECTIVE shape rather than its stored override — see copySet.
        setClipboard(
          copySet(
            source,
            resolveTeamCapacities(catalogFor(source), source.slotCapacities)
          )
        );
        showFlash(selectedIdx, "copied");
        return;
      }

      if (!clipboard) return;
      e.preventDefault();
      // Re-derive MDs afterwards: pasteSet clears the target's director (the
      // roster it belonged to just went away), and this settles it from the new
      // roster under the same no-two-in-a-row rule. Computed here rather than
      // in a functional update because the undo entry has to hold the exact
      // arrays on both sides of the change.
      const next = designateMDs(
        sets.map((s, i) => (i === selectedIdx ? pasteSet(s, clipboard) : s)),
        { isMD: isMdOf, seed: plan.baseline?.previousMDByTeam }
      );
      setUndoStack((stack) =>
        pushUndo(stack, { idx: selectedIdx, before: sets, after: next })
      );
      setSets(next);
      showFlash(selectedIdx, "pasted");
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [plan, sets, selectedIdx, clipboard, catalogFor, isMdOf, undoStack, showFlash]);

  // A fresh plan is a fresh editor — nothing carried over is still meaningful,
  // least of all an undo history pointing at sets that are gone.
  useEffect(() => {
    setSelectedIdx(null);
    setClipboard(null);
    setUndoStack([]);
    setFlash(null);
  }, [plan]);

  // The candidate pool both fills run over (the whole plan, and one card).
  // Inactive memberships are dropped, so neither can propose someone paused on
  // that team — the same rule the server's callers apply.
  const schedulerUsers = useMemo(
    () =>
      users.map((u) => ({
        id: u.id,
        isMD: u.isMD,
        rolesByTeam: schedulableRolesByTeam(
          u.teams.map((t) => ({
            teamId: t.id,
            roles: t.roles,
            active: t.active,
          }))
        ),
      })),
    [users]
  );

  // What the Team load panel measures people by: this plan (the default), or
  // the sets they're already on over some window. See LOAD_METRICS.
  const [metric, setMetric] = useState<LoadMetric>(DEFAULT_PLAN_METRIC);
  // Tallies fetched from the server, keyed by the metric that asked for them.
  // A window is only ever queried once per modal session — re-picking one you've
  // already looked at is instant, and the default view queries nothing at all.
  const [loadCache, setLoadCache] = useState<
    Record<string, Record<string, number>>
  >({});
  // Which window's fetch failed, if any — keyed by metric rather than a bare
  // boolean so a failure on one window doesn't mislabel the next one you pick.
  const [loadErrorKey, setLoadErrorKey] = useState<string | null>(null);

  // The org's scheduling rules (Org settings → Scheduling rules), so a re-run
  // here obeys them the way the server's fill did. Empty until they land, or if
  // they can't be read — the re-run then falls back to plain rotation.
  const [schedulingRules, setSchedulingRules] = useState<SchedulingRule[]>([]);
  const [ruleLabels, setRuleLabels] = useState<RuleOptions | null>(null);

  const ruleNames = useMemo<RuleNames>(() => {
    const people = new Map(users.map((u) => [u.id, u.name]));
    const teamNames = new Map(teams.map((t) => [t.id, t.name]));
    const roleLabels = new Map<string, string>();
    for (const cat of catalogs?.values() ?? []) {
      for (const r of cat) roleLabels.set(r.key, r.label);
    }
    const templates = new Map(
      (ruleLabels?.templates ?? []).map((t) => [t.id, templateLabel(t)])
    );
    const sets = new Map((ruleLabels?.sets ?? []).map((x) => [x.id, setLabel(x)]));
    return {
      team: (id) => teamNames.get(id) ?? "a team",
      user: (id) => people.get(id) ?? "someone",
      role: (key) => roleLabels.get(key) ?? roleLabel(key),
      template: (id) => templates.get(id) ?? "a recurring set",
      set: (id) => sets.get(id) ?? "a set",
    };
  }, [users, teams, catalogs, ruleLabels]);

  // The rules editor, opened from the action row below. `rulesSeq` bumps when
  // it closes, re-running the fetch — the editor saves through its own PUT, so
  // this is how an edit reaches the plan's next Auto schedule.
  const [rulesOpen, setRulesOpen] = useState(false);
  const [rulesSeq, setRulesSeq] = useState(0);
  const closeRules = useCallback(() => {
    setRulesOpen(false);
    setRulesSeq((n) => n + 1);
  }, []);
  // Escape belongs to the TOP modal — the same problem ScheduleHelpModal
  // solves, for the same reason: every Modal closes on a document-level
  // keydown, so without this, dismissing the rules would also back out of the
  // plan behind them (and on a dirty one, into the discard prompt). Caught in
  // the CAPTURE phase, which runs before both bubble-phase listeners.
  //
  // Only while the rules editor's OWN builder is closed — that dialog is a
  // third layer and Escape is rightly its own.
  useEffect(() => {
    if (!rulesOpen) return;
    const swallowEscape = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      if (document.querySelector("[data-rule-builder]")) return;
      e.stopPropagation();
      closeRules();
    };
    document.addEventListener("keydown", swallowEscape, true);
    return () => document.removeEventListener("keydown", swallowEscape, true);
  }, [rulesOpen, closeRules]);
  useEffect(() => {
    if (!orgId) return;
    let cancelled = false;
    fetch(`/api/orgs/${orgId}/rules`)
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (cancelled || !d) return;
        setSchedulingRules(d.rules ?? []);
        // The same payload carries the editor's names, which is what lets a
        // "held by a rule" tooltip say "Sat Rehearsal" instead of "a recurring
        // set". Free — we were already asking for it and throwing it away.
        setRuleLabels(d.options ?? null);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [orgId, rulesSeq]);

  // A staged set's database id, when it has one: an existing set the plan
  // fills (generate), or the real set itself (Preview Mode).
  const setIdOf = (s: StagedSet) => s.setId ?? s.stagingId ?? null;

  // Everything the rules read from outside the set(s) being filled: the real
  // sets around the plan, merged with the plan's OWN sets as they now stand —
  // see lib/stagedPlan.ts planFixedSets for why the merge matters.
  const ruleOptions = (exceptIdx?: number): ScheduleOptions => {
    return {
      schedulingRules,
      fixedSets: planFixedSets(
        (plan?.baseline?.fixedSets ?? []).map((f) => ({
          ...f,
          startsAt: new Date(f.startsAt),
        })),
        sets,
        exceptIdx
      ),
      periodBookings: (plan?.baseline?.periodBookings ?? []).map((b) => ({
        userId: b.userId,
        startsAt: new Date(b.startsAt),
        // Which team's set it was: a team-scoped LIMIT counts only its own.
        teamId: b.teamId ?? null,
        setId: b.setId ?? null,
      })),
    };
  };

  // Every seat in the plan that breaks a scheduling rule.
  //
  // ADVISORY, always. Rules steer Auto schedule; they are not permissions, and
  // nothing here can stop a save — the server doesn't consult them when it
  // writes a roster. What this buys is that an admin seating someone against
  // their own rule SEES it (a yellow box and a "!"), and sees the list again
  // before committing, rather than finding out later.
  const planWarnings = useMemo(
    () =>
      ruleWarnings(
        sets.map((set) => ({
          key: stagingKey(set),
          setId: setIdOf(set),
          startsAt: new Date(set.startsAt),
          teamId: set.teamId ?? null,
          templateId: set.templateId ?? null,
          // Borrowed guest seats count: they are people on this set, and a
          // rule about who serves with whom doesn't care which team lent them.
          seats: [
            ...set.assignments.map((a) => ({ userId: a.userId, role: a.role })),
            ...(set.guestSeats ?? []),
          ],
        })),
        schedulingRules,
        {
          bookings: (plan?.baseline?.periodBookings ?? []).map((b) => ({
            userId: b.userId,
            startsAt: new Date(b.startsAt),
            teamId: b.teamId ?? null,
            setId: b.setId ?? null,
          })),
        }
      ),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [sets, schedulingRules, plan]
  );

  /** One row per marked seat, for the list the save confirmation shows. */
  const warningRows = useMemo(
    () =>
      sets.flatMap((set) => {
        const key = stagingKey(set);
        if (!planWarnings.bySet.has(key)) return [];
        const seats = [
          ...set.assignments.map((a) => ({
            userId: a.userId,
            role: a.role,
            borrowed: false,
          })),
          ...(set.guestSeats ?? []).map((g) => ({ ...g, borrowed: true })),
        ];
        return seats.flatMap((seat) => {
          const why = planWarnings.bySeat.get(
            seatKey(key, seat.userId, seat.role)
          );
          return why
            ? [{ set, seat, why, rowKey: `${key}|${seat.userId}|${seat.role}` }]
            : [];
        });
      }),
    [sets, planWarnings]
  );

  // Fetch the selected window's tally, unless it's the plan (counted locally)
  // or we already have it. A wide window is a big read, which is exactly why
  // it's on demand instead of riding along with every generated plan.
  const metricKey = metricToParam(metric);
  useEffect(() => {
    if (!plan || metric === "plan" || loadCache[metricKey]) return;
    let cancelled = false;
    // Coming back to a window that failed before is a retry, not a failure.
    setLoadErrorKey((k) => (k === metricKey ? null : k));
    fetch(`/api/admin/team-load?metric=${encodeURIComponent(metricKey)}`, {
      headers: orgHeaders(orgId),
    })
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error("failed"))))
      .then((d) => {
        if (cancelled) return;
        setLoadCache((prev) => ({ ...prev, [metricKey]: d.counts ?? {} }));
      })
      .catch(() => !cancelled && setLoadErrorKey(metricKey));
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [plan, metric, metricKey, orgId]);

  // Load stats, recomputed on every edit — the "who's playing often" signal.
  // `counts` stays the PLAN's tally wherever the plan itself is the subject
  // (the ×N badge on a slot, the auto-schedule baseline); only the panel's bars
  // follow the selected metric.
  const counts = useMemo(() => countAssignments(sets), [sets]);
  // The fetched window as a Map. Absent while it's still loading, which is why
  // the panel keeps showing the plan's bars until the real numbers land.
  const windowCounts = loadCache[metricKey];
  const measuredBy = useMemo(
    () =>
      metric === "plan" || !windowCounts
        ? undefined
        : new Map(Object.entries(windowCounts)),
    [metric, windowCounts]
  );
  const loadError = loadErrorKey === metricKey;
  // The window has been asked for but hasn't landed yet — the panel holds its
  // shape and shows the dots rather than stale numbers under a new label.
  const loadPending = metric !== "plan" && !measuredBy && !loadError;
  const rows = useMemo(() => loadRows(sets, measuredBy), [sets, measuredBy]);
  const peak = useMemo(() => maxLoad(rows), [rows]);
  const conflicts = useMemo(() => totalConflicts(sets, rules), [sets, rules]);
  // Roles with an open slot nobody available can fill (structural holes).
  const unfillable = useMemo(
    () => totalUnfillable(sets, users, rules, catalogs),
    [sets, users, rules, catalogs]
  );
  // Open slots a REQUIRED scheduling rule is what's holding empty — a seat
  // reserved for a SAME_PLAYER partner who can't take it, or a role every
  // candidate is refused for. Distinct from `unfillable`: somebody COULD play
  // here, the org's own rules say they mustn't. Both fills it runs per set are
  // over one set and a pooled roster, and it short-circuits when the org has no
  // required rules at all — which is the common case.
  // Built once per render and shared by the tally and every card below —
  // ruleOptions() rebuilds its arrays on each call, and the cards would
  // otherwise each pay for their own copy.
  const heldOptions = ruleOptions();
  const hasRequiredRules = schedulingRules.some(
    (r) => r.enabled && r.tier === "REQUIRED"
  );
  const ruleHeld = useMemo(
    () =>
      hasRequiredRules
        ? totalRuleHeld(sets, schedulerUsers, rules, catalogs, heldOptions)
        : 0,
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [sets, schedulerUsers, rules, catalogs, hasRequiredRules, heldOptions]
  );

  // Nothing to show yet. While a run is in flight that's the skeleton; the rest
  // of the time this modal simply isn't open.
  //
  // Every frame-shaping prop here mirrors the real workspace below — size,
  // headerActions, footer — so the panel that opens is the SAME panel, at the
  // same size, and the plan fills in where the grey was. Without size="full"
  // this fell back to the default centred card and read as a second, smaller
  // modal flashing past on the way.
  if (!plan) {
    if (!loading) return null;
    return (
      <Modal
        open
        onClose={onClose}
        title={preview ? "Schedule preview" : "Review generated schedule"}
        size="full"
        headerActions={<SkeletonBlock className="h-8 w-44 rounded-lg" />}
        footer={
          <div className="flex w-full items-center justify-end gap-2">
            <SkeletonBlock className="mr-auto h-9 w-20 rounded-md" />
            <SkeletonBlock className="h-9 w-24 rounded-md" />
            <SkeletonBlock className="h-9 w-20 rounded-md" />
            <SkeletonBlock className="h-9 w-32 rounded-md" />
          </div>
        }
      >
        <WorkspaceSkeleton />
      </Modal>
    );
  }

  // Who the cards are narrowed to, if anyone, in the order they were picked.
  const filterNames = filterUserIds.map(nameOf);
  const filtering = filterUserIds.length > 0;
  const isOnSet = (set: StagedSet) =>
    !filtering || set.assignments.some((a) => filterUserIds.includes(a.userId));

  // Group the staged sets for the card layout — by set type, by the week they
  // fall in, or not at all (linear: every set in one row). Either way sets are
  // already in date order, so insertion order gives chronological groups for
  // free. Entries keep their index into `sets` so the edit callbacks still
  // address the master list — which is also why the person filter drops sets
  // HERE rather than earlier: every index downstream still means what it did.
  const groupedSets: [string, { set: StagedSet; idx: number }[]][] = [];
  {
    const groups = new Map<string, { set: StagedSet; idx: number }[]>();
    sets.forEach((set, idx) => {
      if (!isOnSet(set)) return;
      let key: string;
      if (view === "chrono") key = weekLabel(set.startsAt);
      else if (view === "linear") key = LINEAR_GROUP;
      else key = set.label ?? "Worship Set";
      const group = groups.get(key) ?? [];
      group.push({ set, idx });
      groups.set(key, group);
    });
    groupedSets.push(...groups.entries());
  }
  // How many sets the filter is hiding — the banner's "3 of 71" half.
  const shownCount = groupedSets.reduce((n, [, g]) => n + g.length, 0);

  // What the Team load bars are measuring, spelled out under the panel. Built
  // here as a plain if-chain: three states nested as ternaries inside the JSX
  // was a lot to read for one line of text.
  const windowName = metricLabel(metric).toLowerCase();
  let loadNote: ReactNode = null;
  if (loadError) {
    loadNote = (
      <span className="text-red-600 dark:text-red-400">
        {" "}
        — couldn’t load {windowName}
      </span>
    );
  } else if (loadPending) {
    loadNote = ` — loading ${windowName}…`;
  } else if (metric !== "plan") {
    loadNote = ` — bars show ${windowName}`;
  }

  const totalAssignments = sets.reduce((n, s) => n + s.assignments.length, 0);
  // Hand-picked slots a re-run must keep — drives the 🔒 hint and the button's
  // tooltip.
  const lockedTotal = totalLocked(sets);
  // How many staged sets already exist (get filled) vs. are created fresh —
  // shown in the summary so it's clear nothing existing is recreated.
  const existingCount = sets.filter((s) => s.existing).length;
  const newCount = sets.length - existingCount;
  // The one-line tally above the plan, assembled as plain sentences and joined
  // with "·". Written out longhand on purpose: as inline JSX this was three
  // nested conditionals that nobody could read at a glance.
  // Only deliberate drafts occupy one of the org's slots, so only they are
  // worth offering to delete when a save is refused for want of one.
  const keptDrafts = drafts.filter((draft) => !draft.isRecovery);

  const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;
  const summaryParts: string[] = [plural(sets.length, "set")];
  if (preview) {
    summaryParts.push(`${plural(totalAssignments, "assignment")} already on the calendar`);
  } else {
    summaryParts.push(plural(totalAssignments, "assignment"));
    if (existingCount > 0) {
      const exist = existingCount === 1 ? "exists" : "exist";
      summaryParts.push(`${newCount} new, ${existingCount} already ${exist} and will be filled`);
    }
    if (plan?.skipped) {
      summaryParts.push(`${plural(plan.skipped, "already-staffed set")} left untouched`);
    }
  }

  // ── Roster edits (all local until Apply) ──────────────────────────────
  const updateSet = (idx: number, next: (s: StagedSet) => StagedSet) =>
    setSets((prev) => prev.map((s, i) => (i === idx ? next(s) : s)));

  // Swap the person in a filled slot for someone else. A hand-picked slot is
  // LOCKED: a later "Auto schedule" run works around it instead of re-rolling
  // it (see autoScheduleAll).
  const reassign = (
    idx: number,
    oldUserId: string,
    role: Instrument,
    newUserId: string
  ) =>
    updateSet(idx, (s) => ({
      ...s,
      assignments: s.assignments.map((a) =>
        a.userId === oldUserId && a.role === role
          ? // Same SEAT, new person: `assignmentId` rides along so a preview
            // save updates the row (keeping its history) instead of deleting
            // and re-inserting it. Absent on a generated plan's seats.
            { assignmentId: a.assignmentId, userId: newUserId, role, locked: true }
          : a
      ),
    }));

  // Clearing a slot ("None") drops the assignment — and with it its lock, so
  // the next auto-schedule run is free to fill the slot again.
  const remove = (idx: number, userId: string, role: Instrument) =>
    updateSet(idx, (s) => ({
      ...s,
      assignments: s.assignments.filter(
        (a) => !(a.userId === userId && a.role === role)
      ),
    }));

  const add = (idx: number, role: Instrument, userId: string) =>
    updateSet(idx, (s) => ({
      ...s,
      assignments: [...s.assignments, { userId, role, locked: true }],
    }));

  // Release a lock without emptying the slot: the person stays for now, but the
  // next auto-schedule run may replace them. The other way out is "None".
  const unlock = (idx: number, userId: string, role: Instrument) =>
    updateSet(idx, (s) => ({
      ...s,
      assignments: s.assignments.map((a) =>
        a.userId === userId && a.role === role
          ? { assignmentId: a.assignmentId, userId, role }
          : a
      ),
    }));

  // The same, for ONE card. Locking a whole set is how you say "this one is
  // settled" and then let Auto schedule work on everything else — without it
  // the only options were seat-by-seat or the entire plan.
  const setSetLocked = (idx: number, locked: boolean) =>
    updateSet(idx, (s) => ({
      ...s,
      assignments: s.assignments.map(({ locked: _was, ...a }) =>
        locked ? { ...a, locked: true } : a
      ),
    }));

  // Lock or unlock EVERY filled seat in the plan. Locked seats survive Auto
  // schedule; unlocked ones are re-proposed. A preview opens all-locked, so
  // Unlock all is how the admin hands the whole plan back to the scheduler.
  const setAllLocked = (locked: boolean) =>
    setSets((prev) =>
      prev.map((s) => ({
        ...s,
        assignments: s.assignments.map(({ locked: _was, ...a }) =>
          locked ? { ...a, locked: true } : a
        ),
      }))
    );

  // Remove ONE slot of a role from ONE set (capacity − 1). For a filled slot
  // pass the person in it — they come out of the seat with it. Exactly the edit
  // SetDetailModal.deleteSlot makes, so the ✕ means the same thing in both
  // places; empty a role's last slot and the role stops being rendered here,
  // with the "+ role" chips below as the way back.
  //
  // A stale mdUserId needs no cleanup: `mdInfo` re-validates the pick against
  // the roster on every render, and applySets normalizes it before it ever
  // reaches the server.
  const deleteSlot = (idx: number, role: Instrument, userId?: string) =>
    updateSet(idx, (s) => {
      // Materialize the shape before editing it: a set with no override is
      // still following its team's defaults, and lowering one role has to pin
      // the rest rather than let them silently re-inherit later.
      const shape = resolveTeamCapacities(catalogFor(s), s.slotCapacities);
      return {
        ...s,
        slotCapacities: {
          ...shape,
          [role]: Math.max(0, (shape[role] ?? 0) - 1),
        },
        assignments: userId
          ? s.assignments.filter(
              (a) => !(a.userId === userId && a.role === role)
            )
          : s.assignments,
      };
    });

  // Put a removed role back, at the team's default count for it — the way back
  // from the ✕ above, since a zeroed role isn't rendered any more. The exact
  // count a template may have overridden is gone with the deletion; the team
  // default is the honest thing to restore, and the dropdowns take it from
  // there.
  const restoreRole = (idx: number, role: Instrument) =>
    updateSet(idx, (s) => {
      const catalog = catalogFor(s);
      const defaults = resolveTeamCapacities(catalog, null);
      return {
        ...s,
        slotCapacities: {
          ...resolveTeamCapacities(catalog, s.slotCapacities),
          [role]: Math.max(1, defaults[role] ?? 1),
        },
      };
    });

  // Empty every roster in one go: the plan keeps its sets, dates and shapes but
  // nobody on them — placeholder sets an admin fills in later. The MD goes with
  // them, since an MD has to be one of the assignees.
  const clearAllPeople = () => {
    setSets((prev) =>
      prev.map((s) => ({ ...s, assignments: [], mdUserId: null }))
    );
    // Its reasons were about rosters that are gone now.
    setAiReport(null);
  };

  // One card as the AI reads it: the scheduling pass and the assistant alike.
  const aiSetOf = (
    s: StagedSet,
    editable: boolean,
    locked: (a: StagedSet["assignments"][number]) => boolean
  ): AiSet => ({
    key: stagingKey(s),
    setId: setIdOf(s),
    startsAt: s.startsAt,
    durationMinutes: s.durationMinutes,
    label: s.label,
    teamId: s.teamId ?? null,
    templateId: s.templateId ?? null,
    requiresMD: s.requiresMD,
    slotCapacities: s.slotCapacities,
    seats: s.assignments.map((a) => ({ userId: a.userId, role: a.role, locked: locked(a) })),
    guestSeats: s.guestSeats,
    editable,
    mdUserId: mdInfo(s).mdUserId,
  });

  // Changes the admin approved in the assistant's chat, staged like any other
  // edit here. ⌘Z takes them back in one go, as it does a paste.
  const applySuggestions = (suggestions: Suggestion<PlanAction>[]): string | null => {
    const { sets: after, skipped } = applyPlanActions(
      sets,
      suggestions.map((s) => s.action),
      stagingKey
    );
    const idx = sets.findIndex((s) => stagingKey(s) === suggestions[0].action.key);
    setUndoStack((stack) => pushUndo(stack, { idx: Math.max(idx, 0), before: sets, after }));
    setSets(after);
    if (skipped === 0) return null;
    return `Applied, except ${plural(skipped, "change")} to seats that have moved since.`;
  };

  // Hand a freshly filled plan to the AI (POST /api/admin/ai-schedule), which
  // reads the org's AI rules and answers with seats to change. `draft` is
  // already on screen, so it is what stays if this is skipped, fails, or there
  // is no AI connected. `editable` picks the sets it may touch and `kept` the
  // seats in them it may not.
  const runAi = async (
    draft: StagedSet[],
    editable: (s: StagedSet) => boolean,
    kept: (s: StagedSet, a: StagedSet["assignments"][number]) => boolean
  ) => {
    if (!orgId) return;
    const canMove = draft.filter((s) => {
      if (!editable(s)) return false;
      if (s.assignments.some((a) => !kept(s, a))) return true;
      const slots = Object.values(resolveTeamCapacities(catalogFor(s), s.slotCapacities));
      return slots.reduce((sum, n) => sum + n, 0) > s.assignments.length;
    });
    // Everyone locked and every slot taken: nothing to ask, so nothing to pay for.
    if (canMove.length === 0) {
      setAiNotice("Everyone is locked in, so there was nothing for AI to change.");
      return;
    }
    aiAbort.current?.abort();
    const abort = new AbortController();
    aiAbort.current = abort;
    setAiNotice("");
    setAiWorking(canMove.length);
    try {
      const { edits, report } = await requestAiSchedule(
        orgId,
        draft.map((s) => aiSetOf(s, editable(s), (a) => kept(s, a))),
        abort.signal
      );
      if (abort.signal.aborted) return;
      setSets(
        redesignateMDs(
          draft.map((s) => ({
            ...s,
            assignments: withAiEdits(
              s.assignments,
              edits.filter((e) => e.key === stagingKey(s)),
              (userId, role) => ({ userId, role })
            ),
          }))
        )
      );
      setAiReport(report);
    } catch (err) {
      if (abort.signal.aborted) return;
      setAiReport(null);
      setAiNotice(
        `${err instanceof Error ? err.message : "AI couldn't be reached."} This schedule uses your other rules only.`
      );
    } finally {
      if (aiAbort.current === abort) setAiWorking(null);
    }
  };
  // Re-run the fill over the CURRENT plan. This is the same pure function the
  // server ran (lib/scheduler.ts), fed the same starting tallies via
  // plan.baseline — so on a plan with no locks it reproduces the original
  // proposal exactly, which is what makes both "Clear all people" and a
  // re-run safe to click.
  //
  // Only LOCKED slots (the ones an admin hand-picked) survive a re-run: they
  // ride along as scheduler `preAssigned`, so their people are never moved,
  // never double-booked on that set, and their dates steer the spacing rule.
  // Everything the algorithm chose last time is dropped and re-proposed
  // around them.
  const autoScheduleAll = () => {
    // Locked slots per set, keyed by the staging id (the ISO start time).
    const keptBySet = new Map<string, StagedSet["assignments"]>(
      sets.map((s) => [stagingKey(s), s.assignments.filter((a) => a.locked)])
    );
    // The scheduler leaves pre-assigned people out of its GLOBAL load tally
    // (see the note on SchedulerSet.preAssigned), so fold the locked slots
    // into the baseline counts ourselves — otherwise someone pinned onto three
    // sets still looks unloaded and gets handed three more.
    const counts = new Map(Object.entries(plan?.baseline?.counts ?? {}));
    for (const [userId, n] of lockedCounts(sets)) {
      counts.set(userId, (counts.get(userId) ?? 0) + n);
    }

    const proposals = buildSchedule(
      sets.map((s) => ({
        // The staging identity, matching what the server keyed rosters by.
        id: stagingKey(s),
        startsAt: new Date(s.startsAt),
        durationMinutes: s.durationMinutes,
        roles: catalogFor(s),
        capacities: s.slotCapacities,
        requiresMD: s.requiresMD,
        teamId: s.teamId,
        templateId: s.templateId ?? null,
        setId: setIdOf(s),
        preAssigned: [
          ...(keptBySet.get(stagingKey(s)) ?? []),
          // Seats lent by a guest team: not on the card, but those people ARE
          // on the set, so the fill must treat them as taken — seating one of
          // them again in the role they already hold is the one thing the db
          // refuses outright (lib/rosterDiff.ts).
          ...(s.guestSeats ?? []),
        ].map((a) => ({
          userId: a.userId,
          role: a.role,
          isMD: isMdOf(a.userId),
        })),
      })),
      schedulerUsers,
      rules,
      counts,
      (plan?.baseline?.booked ?? []).map((b) => ({
        userId: b.userId,
        startsAt: new Date(b.startsAt),
        teamId: b.teamId ?? null,
      })),
      new Map(Object.entries(plan?.baseline?.teamCounts ?? {})),
      ruleOptions()
    );

    const bySet = new Map<string, StagedSet["assignments"]>();
    for (const pr of proposals) {
      const roster = bySet.get(pr.setId) ?? [];
      roster.push({ userId: pr.userId, role: pr.role });
      bySet.set(pr.setId, roster);
    }

    // Re-derive MDs over the WHOLE list, in date order: each set's pick has to
    // see the one before it to avoid the same person leading twice running,
    // which a per-set map can't do. A kept pick that's still eligible survives.
    const draft = redesignateMDs(
      sets.map((s) => ({
        ...s,
        // Locked picks first (they kept their slots), then the fresh proposals.
        assignments: [
          ...(keptBySet.get(stagingKey(s)) ?? []),
          ...(bySet.get(stagingKey(s)) ?? []),
        ],
      }))
    );
    setSets(draft);
    if (aiReady) {
      void runAi(
        draft,
        () => true,
        (_s, a) => !!a.locked
      );
    }
  };

  // Fill ONE card's empty slots and nothing else — the ⟳ button on a set.
  // Everyone already on the set (locked or not) rides along as `preAssigned`,
  // so the scheduler leaves them exactly where they are and only proposes
  // people for the holes.
  //
  // A whole-plan run sees every set at once and balances/spaces across them.
  // A single-set run can't, so it's handed the rest of the plan as context:
  // the other cards' seats fold into the load tallies and into the booked
  // dates, and one card's refill lands on the same person a full run would
  // have picked.
  const autoScheduleSet = (idx: number) => {
    const set = sets[idx];
    if (!set) return;

    // Load, per person and per team: the DB baseline plus every seat staged so
    // far. This set's own seats count too — they're pre-assigned, which the
    // scheduler deliberately leaves out of its own tally (see
    // SchedulerSet.preAssigned).
    const counts = new Map(Object.entries(plan?.baseline?.counts ?? {}));
    const teamCounts = new Map(
      Object.entries(plan?.baseline?.teamCounts ?? {})
    );
    for (const s of sets) {
      for (const a of s.assignments) {
        counts.set(a.userId, (counts.get(a.userId) ?? 0) + 1);
        const key = teamKey(a.userId, s.teamId);
        teamCounts.set(key, (teamCounts.get(key) ?? 0) + 1);
      }
    }

    // Dates people are already booked on, for the 8-day spacing rule: the
    // baseline's real bookings plus the OTHER staged sets. This set is left
    // out — its own date is the one being filled.
    const booked = [
      ...(plan?.baseline?.booked ?? []).map((b) => ({
        userId: b.userId,
        startsAt: new Date(b.startsAt),
        teamId: b.teamId ?? null,
      })),
      ...sets.flatMap((s, i) =>
        i === idx
          ? []
          : s.assignments.map((a) => ({
              userId: a.userId,
              startsAt: new Date(s.startsAt),
              teamId: s.teamId ?? null,
            }))
      ),
    ];

    const proposals = buildSchedule(
      [
        {
          id: stagingKey(set),
          startsAt: new Date(set.startsAt),
          durationMinutes: set.durationMinutes,
          roles: catalogFor(set),
          capacities: set.slotCapacities,
          requiresMD: set.requiresMD,
          teamId: set.teamId,
          templateId: set.templateId ?? null,
          setId: setIdOf(set),
          preAssigned: [
            ...set.assignments,
            // See the plan-wide fill: a borrowed seat is still a seat.
            ...(set.guestSeats ?? []),
          ].map((a) => ({
            userId: a.userId,
            role: a.role,
            isMD: isMdOf(a.userId),
          })),
        },
      ],
      schedulerUsers,
      rules,
      counts,
      booked,
      teamCounts,
      ruleOptions(idx)
    );

    const merged = [
      ...set.assignments,
      ...proposals.map((p) => ({ userId: p.userId, role: p.role })),
    ];
    const roster = mdRoster(merged);
    const filled: StagedSet = {
      ...set,
      assignments: merged,
      // Re-derive the MD the way a full run does: a still-eligible pick
      // survives, otherwise the best of the newly-complete roster — passing
      // over whoever led the set before this one on the same team.
      mdUserId: set.requiresMD
        ? isValidMD(set.mdUserId, roster)
          ? set.mdUserId
          : defaultMDId(roster, previousMDFor(sets.slice(0, idx), set.teamId))
        : null,
    };
    const draft = sets.map((s, i) => (i === idx ? filled : s));
    setSets(draft);
    // This button only ever fills holes, so everyone who was already here is
    // off limits to the AI too, locked or not.
    if (aiReady) {
      void runAi(
        draft,
        (s) => s === filled,
        (_s, a) => set.assignments.includes(a)
      );
    }
  };

  // Pick (or clear, with "") a staged set's designated MD.
  const setMD = (idx: number, userId: string) =>
    updateSet(idx, (s) => ({ ...s, mdUserId: userId || null }));

  // MD eligibility for a staged set, mirroring lib/md with our local isMD info:
  // eligible assignees, and the current pick if it's still valid.
  const mdInfo = (set: StagedSet) => {
    const a = mdRoster(set.assignments);
    return {
      eligibleIds: new Set(eligibleMDIds(a)),
      mdUserId: isValidMD(set.mdUserId, a) ? set.mdUserId : null,
    };
  };

  // Normalize each set's MD just before applying: keep a still-valid choice,
  // else auto-pick the best eligible one (mirrors the generate default). Sets
  // that don't require an MD carry none.
  const applySets = (): StagedSet[] => redesignateMDs(sets);

  // Walk an ordered run of sets and settle every MD, carrying the previous
  // pick forward per team. ONE place the rule lives, shared by the full re-run
  // and by apply, so what gets saved is what was previewed. A still-valid
  // existing pick is always kept — this only fills or replaces a stale one.
  const redesignateMDs = (list: StagedSet[]): StagedSet[] =>
    designateMDs(list, {
      isMD: isMdOf,
      seed: plan?.baseline?.previousMDByTeam,
    });

  // Options for a role's dropdown: users who play `role` and aren't already on
  // this set (one slot per set), each flagged available/unavailable at this
  // set's time plus inactive-on-this-team, and sorted available-and-active
  // first (mirrors SetDetailModal).
  const eligibleFor = (set: StagedSet, role: Instrument): PlayerOption[] =>
    buildPlayerOptions({
      users,
      role,
      teamId: set.teamId,
      set: {
        id: stagingKey(set),
        startsAt: new Date(set.startsAt),
        durationMinutes: set.durationMinutes,
      },
      rules,
      // One slot per person on a staged set, so anyone already on it is out —
      // including anyone holding a seat borrowed from a guest team, which the
      // card doesn't show but the set (and the db) certainly does.
      exclude: new Set([
        ...set.assignments.map((a) => a.userId),
        ...(set.guestSeats ?? []).map((g) => g.userId),
      ]),
    });

  const title = preview ? "Schedule preview" : "Review generated schedule";
  // A preview opens as a mirror of the calendar, so until something is edited
  // there's nothing to save and nothing to lose. These are the pending edits:
  // one entry per set that actually differs from what the preview opened with.
  const pendingSaves = preview ? previewSaves(plan.sets, sets) : [];
  const dirty = pendingSaves.length > 0;
  dirtyRef.current = dirty;
  // Leaving the generate flow always destroys a proposal that exists nowhere
  // else, so it asks first. A preview asks only once it has edits to lose.
  const requestClose = () =>
    preview && !dirty ? onClose() : setConfirmDiscard(true);

  // Nothing to review — everything in the window was already staffed.
  //
  // Asked of the PLAN, not of the staged copy: `sets` is filled by an effect,
  // so for one render after a plan arrives it is still empty, and reading it
  // here flashed "Nothing to schedule in this window" in front of every
  // successful generate before the real workspace appeared.
  if (plan.sets.length === 0) {
    return (
      <Modal open onClose={onClose} title={title}>
        <p className="text-sm text-gray-600 dark:text-gray-400">
          {preview ? "No sets to preview" : "Nothing to schedule in this window"}
          {plan.skipped > 0 &&
            ` — ${plan.skipped} set${
              plan.skipped === 1 ? "" : "s"
            } already staffed`}
          .
        </p>
        <div className="mt-4 flex justify-end">
          <Button variant="secondary" onClick={onClose}>
            Close
          </Button>
        </div>
      </Modal>
    );
  }

  return (
    <>
    <Modal
      open
      onClose={requestClose}
      title={title}
      size="full"
      // Pinned to the header, left of the ✕: it reframes the whole body, and
      // in a workspace this tall a control parked above the cards is scrolled
      // away the moment you start reading.
      headerActions={
        <div className="flex items-center gap-1 rounded-lg border border-gray-200 p-0.5 dark:border-gray-700">
          {(
            [
              ["type", "By set type"],
              ["chrono", "Chronological (week)"],
              ["linear", "Chronological (linear)"],
            ] as const
          ).map(([value, label]) => (
            <button
              key={value}
              type="button"
              onClick={() => setView(value)}
              aria-pressed={view === value}
              className={`whitespace-nowrap rounded-md font-medium transition-colors ${
                // Preview mode is the read-the-season view, where switching how
                // the calendar is laid out is the main thing you do here — so
                // its toggle is a size up.
                preview ? "px-3 py-1.5 text-sm" : "px-2.5 py-1 text-xs"
              } ${
                view === value
                  ? "bg-indigo-600 text-white"
                  : "text-gray-600 hover:bg-gray-100 dark:text-gray-300 dark:hover:bg-gray-700"
              }`}
            >
              {label}
            </button>
          ))}
        </div>
      }
      footer={
        <div className="w-full">
          <div className="flex items-center justify-end gap-2">
            {/* Both footers are back-out, Save Draft, Help, commit. The
                generate flow's back-out is a red Discard banished to the far
                left, because it throws the whole proposal away; Preview Mode's
                is a plain Close, since the calendar it mirrors is still there. */}
            {preview ? (
              // Same two-button shape as the generate flow: back out, or commit.
              // Save is dead until something has actually changed, so a preview
              // opened just to read can't write anything.
              <>
                <Button variant="secondary" onClick={requestClose} disabled={busy}>
                  Close
                </Button>
                {/* Parking the roster is a different act from committing it, so
                    it sits apart from Save Changes — and it is the whole reason
                    a crash or a failed save no longer costs an evening's work. */}
                {onSaveDraft && (
                  <>
                    {draftSavedAt && (
                      <span className="whitespace-nowrap text-xs text-gray-500 dark:text-gray-400">
                        Draft last saved at {draftSavedAt}
                      </span>
                    )}
                    <Button
                      variant="secondary"
                      onClick={() => {
                        setDraftName(openedDraft?.name ?? "");
                        setDraftError(null);
                        setConfirmingDraftId(null);
                        setSavingDraft(true);
                      }}
                      // Dead until something has changed, like Save Changes:
                      // a preview opens as an exact mirror of the calendar, so
                      // parking one unedited would spend a slot on nothing.
                      disabled={busy || !dirty}
                      title={dirty ? undefined : "Nothing has been changed yet"}
                    >
                      Save Draft
                    </Button>
                  </>
                )}
                <HelpButton onClick={() => setHelpOpen(true)} />
                <Button
                  onClick={() => setConfirmSave(true)}
                  disabled={busy || !dirty}
                  title={dirty ? undefined : "Nothing has been changed yet"}
                >
                  {busy ? <LoadingDots size="sm" /> : "Save Changes"}
                </Button>
              </>
            ) : (
              <>
                {/* Throwing the plan away is the one destructive act here, so it's
                    red — and `mr-auto` banishes it to the far left of the footer's
                    justify-end row, well clear of the two buttons that keep the
                    work. */}
                <Button
                  variant="danger"
                  className="mr-auto"
                  onClick={requestClose}
                  disabled={busy}
                >
                  Discard
                </Button>
                {/* Parking the plan is a different act from committing it, so it
                    sits apart from Apply rather than beside Discard as a variant
                    of backing out. */}
                {onSaveDraft && (
                  <>
                    {/* Sits on the buttons' own line, immediately left of the one
                        it reports on. The autosave is otherwise entirely invisible,
                        so this is the only evidence that the work is being kept —
                        which is why it reports the last save rather than
                        disappearing on the next edit. */}
                    {draftSavedAt && (
                      <span className="whitespace-nowrap text-xs text-gray-500 dark:text-gray-400">
                        Draft last saved at {draftSavedAt}
                      </span>
                    )}
                    <Button
                      variant="secondary"
                      onClick={() => {
                        setDraftName(openedDraft?.name ?? "");
                        setDraftError(null);
                        setConfirmingDraftId(null);
                        setSavingDraft(true);
                      }}
                      disabled={busy}
                    >
                      Save Draft
                    </Button>
                  </>
                )}
                <HelpButton onClick={() => setHelpOpen(true)} />
                {/* Applying is the last moment anything can be reconsidered, so
                    a plan that breaks a rule shows the list once. With nothing
                    marked, Apply goes straight through as it always did — a
                    confirmation nobody can fail is just a second click. */}
                <Button
                  onClick={() =>
                    planWarnings.total > 0
                      ? setConfirmApply(true)
                      : onApply(applySets())
                  }
                  disabled={busy}
                >
                  {busy ? <LoadingDots size="sm" /> : "Apply schedule"}
                </Button>
              </>
            )}
          </div>
        </div>
      }
    >
      {/* What is on the table, and nothing else. Every instruction that used to
          sit here now lives in the Help tour, which is the one place to change
          it — a wall of prose above the plan was read once and then skipped
          past forever. */}
      <p className="text-sm text-gray-600 dark:text-gray-400">
        {summaryParts.join(" · ")}
      </p>

      {/* Unfillable chip: a role has an open slot with no available person to
          fill it (nobody plays it, or all are busy). Look for the red roles. */}
      {unfillable > 0 && (
        <p className="mt-3 rounded-md bg-red-50 px-3 py-2 text-sm text-red-700 dark:bg-red-900/30 dark:text-red-300">
          ⚠ {unfillable} role{unfillable === 1 ? "" : "s"} can’t be filled —
          nobody available. Look for the red roles marked “no one available”
          below.
        </p>
      )}

      {/* Rule-held chip: somebody could play the slot, but a REQUIRED
          scheduling rule says they mustn't, so the fill left it open rather
          than break the rule. Indigo, matching the rules' own surfaces — it's
          the plan obeying an instruction, not a problem with the roster. */}
      {ruleHeld > 0 && (
        <p className="mt-3 rounded-md bg-indigo-50 px-3 py-2 text-sm text-indigo-700 dark:bg-indigo-900/30 dark:text-indigo-300">
          <RuleAlertIcon />
          {ruleHeld} slot{ruleHeld === 1 ? "" : "s"} left open by a required
          scheduling rule — look for the “!” marks below. Edit the rules in Org
          settings → Scheduling, or fill {ruleHeld === 1 ? "it" : "them"} by hand.
        </p>
      )}

      {/* Conflict chip: a manual edit put someone on a set they're not free
          for. Non-blocking — surfaced so it's a deliberate choice. */}
      {conflicts > 0 && (
        <p className="mt-3 rounded-md bg-amber-50 px-3 py-2 text-sm text-amber-700 dark:bg-amber-900/30 dark:text-amber-300">
          ⚠ {conflicts} assignment{conflicts === 1 ? "" : "s"} to someone who is
          unavailable at that time — look for the amber “unavailable” marks
          below.
        </p>
      )}

      {/* Rule-warning chip: a seat breaks one of the org's own scheduling
          rules. Yellow, and it says the quiet part out loud — nothing here is
          refused. The rules exist to steer Auto schedule, and an admin putting
          someone somewhere on purpose outranks them. */}
      {planWarnings.total > 0 && (
        <p className="mt-3 rounded-md bg-yellow-50 px-3 py-2 text-sm text-yellow-800 dark:bg-yellow-900/30 dark:text-yellow-200">
          <RuleAlertIcon />
          {planWarnings.total} seat{planWarnings.total === 1 ? "" : "s"} break
          {planWarnings.total === 1 ? "s" : ""} a scheduling rule — look for the
          yellow boxes below, and hover the “!” for which rule. You can still
          {preview ? " save" : " apply"}: rules only steer Auto schedule.
        </p>
      )}

      {/* What the AI weighed up, folded away; or why it had nothing to say. */}
      {aiReport && <AiConsidered report={aiReport} />}
      {aiNotice && (
        <p
          role="status"
          className="mt-3 rounded-md bg-amber-50 px-3 py-2 text-sm text-amber-700 dark:bg-amber-900/30 dark:text-amber-300"
        >
          {aiNotice}
        </p>
      )}
      {aiWorking !== null && <AiWorking sets={aiWorking} onSkip={skipAi} />}

      {/* ── Team load: who's playing how often, full width ─────────────
          The selector switches what the bars MEASURE: this plan, or the sets
          each person is already on over a past/upcoming window. The people
          listed are always this plan's — it's their existing load the admin is
          weighing the plan against. */}
      <div className="mt-4 rounded-lg border border-gray-200 p-3 dark:border-gray-700">
        <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
          <p className="text-xs text-gray-500 dark:text-gray-400">
            <span className="font-semibold uppercase tracking-wide">
              Team load
            </span>
            {/* The rows don't look clickable on their own, and a filter nobody
                finds may as well not exist. Dropped once it's been used — by
                then the banner below is saying the same thing. */}
            {!filtering && rows.length > 0 && (
              <span className="ml-2 text-gray-400 dark:text-gray-500">
                click names to see only their sets
              </span>
            )}
          </p>
          <div className="w-52">
            <Select
              label="Measure team load by"
              hideLabel
              className="!py-1.5 text-xs"
              value={metricKey}
              onChange={(e) => {
                // Option values are the metric in its wire form, so this is the
                // same parse the API route does (lib/loadMetrics.ts).
                const picked = parseLoadMetric(e.target.value);
                if (picked !== null) setMetric(picked);
              }}
            >
              {PLAN_LOAD_METRICS.map((m) => (
                <option key={metricToParam(m.metric)} value={metricToParam(m.metric)}>
                  {m.label}
                </option>
              ))}
            </Select>
          </div>
        </div>
        {rows.length === 0 ? (
          <p className="text-sm text-gray-400">Nobody assigned yet.</p>
        ) : (
          /* While a window loads, the list stays MOUNTED but hidden and the
             dots sit in the middle of the space it was already holding —
             `invisible` keeps its layout box, so picking a window doesn't
             collapse the panel and jerk everything below it up the page. */
          <div className="relative">
            <ul
              className={`grid max-h-40 grid-cols-1 gap-x-6 gap-y-1.5 overflow-y-auto pr-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 ${
                loadPending ? "invisible" : ""
              }`}
              aria-busy={loadPending}
            >
              {rows.map((r) => (
                <LoadBar
                  key={r.userId}
                  name={nameOf(r.userId)}
                  count={r.count}
                  peak={peak}
                  isMD={isMdOf(r.userId)}
                  selected={filterUserIds.includes(r.userId)}
                  // Clicking a name adds that person's sets to what's shown;
                  // clicking them again takes them back out. Pick nobody and
                  // the whole plan is back.
                  onClick={() => toggleFilterUser(r.userId)}
                />
              ))}
            </ul>
            {loadPending && (
              <div className="absolute inset-0 flex items-center justify-center">
                <LoadingDots label={`Loading ${metricLabel(metric).toLowerCase()}`} />
              </div>
            )}
          </div>
        )}
        <p className="mt-2 border-t border-gray-100 pt-2 text-xs text-gray-500 dark:border-gray-700 dark:text-gray-400">
          {rows.length} {rows.length === 1 ? "person" : "people"} across{" "}
          {totalAssignments} slot{totalAssignments === 1 ? "" : "s"}
          {loadNote}
        </p>
      </div>

      {/* Plan-wide controls: re-run the fill, empty the plan, or lock/unlock
          every seat. They sit between the stats and the cards because that's
          what they act on — the load panel is what tells you whether to clear
          and start over. (The grouping toggle used to share this row; it lives
          in the modal header now, where scrolling can't take it away.)

          Preview mode has them too. Its seats open locked, so Auto schedule
          there fills only the open seats until something is unlocked; and
          nothing here touches the calendar until Save Changes, which confirms
          the batch first. */}
      <div className="mt-3 flex flex-wrap items-center gap-2">
        <Button
          size="sm"
          variant="secondary"
          onClick={autoScheduleAll}
          disabled={busy}
          title={
            lockedTotal > 0
              ? `Run the scheduler — your ${lockedTotal} locked pick${
                  lockedTotal === 1 ? "" : "s"
                } stay put, everyone else is re-proposed`
              : "Run the scheduler over every set again"
          }
        >
          {aiReady && <AiIcon />}
          {preview
            ? "Auto schedule"
            : totalAssignments === 0
              ? "Auto schedule all"
              : "Re-run auto schedule"}
        </Button>
        {totalAssignments > 0 && (
          <Button
            size="sm"
            variant="secondary"
            onClick={clearAllPeople}
            disabled={busy}
            // Placeholder sets: the dates and shapes are what's wanted now,
            // the people can come later. Nobody is notified about a set with
            // an empty roster, so applying these is silent.
            title={
              preview
                ? "Empty every roster here — the calendar doesn't change until you Save Changes"
                : "Empty every roster — the sets are still created, just with nobody on them"
            }
          >
            Clear all people
          </Button>
        )}
        {totalAssignments > 0 && (
          // One toggle rather than two buttons: it always offers the move
          // that changes something. All locked → Unlock all, else Lock all.
          <Button
            size="sm"
            variant="secondary"
            onClick={() => setAllLocked(lockedTotal < totalAssignments)}
            disabled={busy}
            title={
              lockedTotal < totalAssignments
                ? "Lock every seat, so Auto schedule only fills the open ones"
                : "Unlock every seat, so Auto schedule may re-propose anyone"
            }
          >
            {lockedTotal < totalAssignments ? "🔒 Lock all" : "🔓 Unlock all"}
          </Button>
        )}
        {orgId && (
          // The rules are what the fill above OBEYS, so the place you notice a
          // wrong one is here, looking at the plan it produced — not two pages
          // away in Org settings. Editing them reloads the list this modal
          // hands the scheduler, so the next Auto schedule run uses them.
          <Button
            size="sm"
            variant="secondary"
            onClick={() => setRulesOpen(true)}
            disabled={busy}
            title="View and edit the scheduling rules Auto schedule follows"
          >
            Scheduling rules
          </Button>
        )}
        {lockedTotal > 0 && (
          <span className="text-xs text-gray-500 dark:text-gray-400">
            🔒 {lockedTotal} locked pick{lockedTotal === 1 ? "" : "s"} kept on
            a re-run
          </span>
        )}
      </div>

      {/* The person filter, said in words right where it takes effect. A
          partial view of a plan that anyone could mistake for the whole plan
          is the one thing worth shouting about here, so this is a full-width
          bar rather than a chip — and its Clear is the same toggle the load
          row is, so there are two ways out of it. (The group bands below
          repeat the name, because this bar scrolls away and they don't.) */}
      {filtering && (
        <div className="mt-4 flex flex-wrap items-center gap-x-3 gap-y-1 rounded-lg border border-indigo-300 bg-indigo-50 px-3 py-2 text-sm dark:border-indigo-500/50 dark:bg-indigo-500/10">
          <span className="font-semibold text-indigo-800 dark:text-indigo-200">
            {filterNames.length === 1
              ? `Showing only ${filterNames[0]}’s sets`
              : `Showing only sets with ${joinNames(filterNames)}`}
          </span>
          <span className="text-xs text-indigo-700/80 dark:text-indigo-300/80">
            {shownCount} of {sets.length} set{sets.length === 1 ? "" : "s"} —
            everything else in the plan is hidden
          </span>
          <button
            type="button"
            onClick={() => setFilterUserIds([])}
            className="ml-auto rounded-md border border-indigo-300 bg-white px-2 py-1 text-xs font-medium text-indigo-700 hover:bg-indigo-100 dark:border-indigo-500/50 dark:bg-transparent dark:text-indigo-200 dark:hover:bg-indigo-500/20"
          >
            Clear filter
          </button>
        </div>
      )}

      {/* ── The cards. By set type: one sideways-scrolling row per label,
          reading a rotation across the weeks. Chronological (week): one
          section per week, weeks stacked down the page, each week's sets
          reading side by side — so a Tuesday with a morning, noon and evening
          set reads together and the next week follows below. Chronological
          (linear): no sections at all, just one row of every set in date
          order. ─────────────────────────────────────────────────────────── */}
      <div className="mt-4 space-y-6">
        {groupedSets.map(([groupLabel, entries]) => (
          <section key={groupLabel}>
            {/* A tinted band, bled out past the modal body's px-6 so it runs
                edge to edge: with a dozen sideways-scrolling rows stacked up,
                a bare bold line wasn't enough to tell where one group of sets
                ended and the next began. Sticky, so the label of the group
                you're scrolled into stays overhead.

                `-top-1` rather than `top-0` for the same reason as the `-mx-6`:
                it cancels the modal body's padding. A sticky offset is measured
                from the scroll container's CONTENT box, so `top-0` parks the
                band 4px (Modal's `pt-1`) below the clip edge — and cards
                scrolling past showed through that strip. -4px lands its top
                edge exactly on the clip edge: nothing above it, nothing cut
                off. */}
            <p
              className="sticky -top-1 z-10 -mx-6 mb-2 border-y border-gray-200 bg-gray-100/95
                px-6 py-2 text-sm font-semibold backdrop-blur
                dark:border-gray-700 dark:bg-gray-900/95"
            >
              {groupLabel}
              <span className="ml-2 text-xs font-normal text-gray-500 dark:text-gray-400">
                {entries.length} set{entries.length === 1 ? "" : "s"}
              </span>
              {/* The band is the only thing pinned to the top of a long scroll,
                  so it's the only place that can keep saying "you are not
                  looking at the whole plan" all the way down it. */}
              {filtering && (
                <span className="ml-2 rounded-full bg-indigo-600 px-2 py-0.5 text-[11px] font-medium text-white">
                  {/* Two names still fit in a band; past that it's a count,
                      since the banner above carries the full list. */}
                  {filterNames.length <= 2
                    ? `${filterNames.join(" · ")} only`
                    : `${filterNames.length} people only`}
                </span>
              )}
            </p>
            {/* A row scrolls sideways through the weeks, and the fact that it
                DOES is easy to miss — macOS fades its scrollbar out the moment
                you stop. ScrollRow draws its own bar instead of relying on the
                native one, so the "there's more to the right" cue is always
                there (and draggable). */}
            <ScrollRow className="flex gap-3 pb-1">
              {entries.map(({ set, idx }) => {
            const catalog = catalogFor(set);
            const capacities = resolveTeamCapacities(catalog, set.slotCapacities);
            // The set's MD (only if still eligible) and who could take the role.
            const { eligibleIds: mdEligibleIds, mdUserId } = mdInfo(set);
            // A team without the MD role has no MD logic at all, so a leftover
            // requiresMD on one of its sets isn't something to flag.
            const supportsMD = teamSupportsMD(catalog);
            // Required-MD set with no eligible MD chosen → couldn't close it.
            const missingMD = supportsMD && set.requiresMD && !mdUserId;
            const conflicted = conflictedUserIds(set, rules);
            // How many slots are still empty on this card — the ⟳ button's
            // whole job, so it's what says whether there's anything to do.
            const openTotal = slottedRoles(catalog).reduce(
              (n, { key }) =>
                n +
                Math.max(
                  0,
                  capacities[key] -
                    set.assignments.filter((a) => a.role === key).length
                ),
              0
            );
            // How much of THIS card is pinned, for its lock toggle.
            const lockedHere = set.assignments.filter((a) => a.locked).length;
            // Roles on this set no available person can fill — flagged in red.
            const cantFill = unfillableRoles(set, users, rules, catalog);
            // Roles whose open slot a required rule is holding — flagged "!".
            // Skipped outright when the org has no required rules, which spares
            // every card two fills in the common case.
            const heldByRule = hasRequiredRules
              ? ruleHeldRoles(set, schedulerUsers, rules, catalog, heldOptions)
              : EMPTY_HELD;
            // Roles the team offers that this set doesn't want (zero slots and
            // nobody in them) — exactly the ones the card hides below, offered
            // back as "+ role" chips.
            const removedRoles = slottedRoles(catalog).filter(
              ({ key }) =>
                capacities[key] === 0 &&
                !set.assignments.some((a) => a.role === key)
            );
            // This set type's tint, if the admin picked one — a fifth
            // strength in light mode, half that in dark, where the same alpha
            // over a near-black card shouts. Both go in as custom properties
            // so the CSS below picks one per theme (see lib/colors.ts).
            const tint = set.templateId
              ? tintVars(colors[set.templateId] ?? "", 0.2, 0.1)
              : null;
            return (
              <div
                key={stagingKey(set)}
                data-testid="staged-set-card"
                data-selected={selectedIdx === idx || undefined}
                style={tint as CSSProperties | undefined}
                // Clicking the card's own space selects it for copy/paste;
                // clicking again lets it go. Clicks that land on a control
                // inside it are that control's business, so they're ignored
                // here rather than being swallowed into a selection.
                onClick={(e) => {
                  const el = e.target as HTMLElement | null;
                  if (
                    el?.closest("button, a, input, select, textarea, [role='option']")
                  ) {
                    return;
                  }
                  setSelectedIdx((current) => (current === idx ? null : idx));
                }}
                // Selection is the border taking the brand colour, and nothing
                // else. `indigo-*` is remapped to the favicon teal in
                // tailwind.config.ts, so this is the same blue as every primary
                // button — Tailwind's literal `blue-*` is a different hue and
                // reads as a stray colour on this page. Every card carries the
                // same 2px border whether or not it's picked, so selecting one
                // recolours it in place instead of nudging the row by a pixel,
                // and a ring on top of a border only ever read as a second,
                // blurrier edge.
                className={`relative flex w-72 shrink-0 cursor-pointer flex-col rounded-lg border-2 p-3 ${
                  selectedIdx === idx
                    ? "border-indigo-500 dark:border-indigo-400"
                    : "border-gray-200 dark:border-gray-700"
                } ${tint ? "bg-[var(--tint)] dark:bg-[var(--tint-dark)]" : ""}`}
              >
                {/* What just happened, said on the card it happened to — the
                    keyboard gives no other feedback, and a paste onto a card
                    that already looked similar is otherwise silent. It clears
                    itself when the animation ends, so there's no timer to
                    cancel on unmount, and it never eats a click on its way out. */}
                {flash?.idx === idx && (
                  <div
                    key={flash.seq}
                    role="status"
                    onAnimationEnd={() => setFlash(null)}
                    className="pointer-events-none absolute inset-x-0 top-2 z-10 flex animate-flash-fade justify-center"
                  >
                    <span className="flex items-center gap-1 rounded-full bg-indigo-600 px-2.5 py-1 text-xs font-semibold text-white shadow-md">
                      {flash.kind === "copied" && "Copied!"}
                      {flash.kind === "pasted" && "Pasted!"}
                      {flash.kind === "undone" && (
                        <>
                          <UndoIcon />
                          {/* The icon carries it visually; this is what a
                              screen reader gets instead. */}
                          <span className="sr-only">Paste undone</span>
                        </>
                      )}
                    </span>
                  </div>
                )}
                <div className="mb-2 flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <p className="truncate text-sm font-semibold">
                      {set.label ?? "Worship Set"}
                    </p>
                    <p className="text-xs text-gray-500 dark:text-gray-400">
                      {formatDay(set.startsAt)} · {formatTime(set.startsAt)}
                    </p>
                  </div>
                  <div className="flex shrink-0 items-start gap-1.5">
                    <div className="flex flex-col items-end gap-1">
                      {/* Whether Apply creates this set or fills one that
                          already exists (same name + time) — existing ones are
                          never recreated, only filled. Every card in a preview
                          is an existing set, so the badge says nothing there. */}
                      {!preview && (
                        <Badge tone={set.existing ? "amber" : "green"}>
                          {set.existing ? "Already exists" : "New set"}
                        </Badge>
                      )}
                      {/* How many of this card's seats break a rule — so a
                          card with a problem is findable without reading every
                          row of it. The seats themselves say which rule. */}
                      {(planWarnings.bySet.get(stagingKey(set)) ?? 0) > 0 && (
                        <Badge
                          tone="yellow"
                          title="Seats on this set break a scheduling rule. You can still save."
                        >
                          ! {planWarnings.bySet.get(stagingKey(set))}
                        </Badge>
                      )}
                      {supportsMD && set.requiresMD && (
                        <Badge tone={missingMD ? "amber" : "blue"}>
                          {missingMD ? "⚠ No MD" : "MD ✓"}
                        </Badge>
                      )}
                    </div>
                    {/* Fill just this card's holes. Pinned to the card's top
                        right corner (after the badges) so it's in the same
                        place on every card, badges or not. */}
                    <LockSetButton
                      seats={set.assignments.length}
                      locked={lockedHere}
                      disabled={busy}
                      onClick={() => setSetLocked(idx, lockedHere < set.assignments.length)}
                    />
                    <FillSetButton
                      openSlots={openTotal}
                      disabled={busy}
                      onClick={() => autoScheduleSet(idx)}
                    />
                  </div>
                </div>

                <ul className="space-y-2">
                  {slottedRoles(catalog).map(({ key: role, label: roleName }) => {
                    const capacity = capacities[role];
                    const filled = set.assignments.filter(
                      (a) => a.role === role
                    );
                    const openSlots = Math.max(0, capacity - filled.length);
                    const options = eligibleFor(set, role);

                    // Hide roles this set doesn't want and nobody's in.
                    if (capacity === 0 && filled.length === 0) return null;

                    const noneAvailable = cantFill.has(role);
                    // Somebody could play it; a required rule says they can't.
                    // Checked after noneAvailable so a role that's both reads as
                    // the harder fact — though the two can't actually overlap
                    // (see ruleHeldRoles).
                    const ruleHolds = !noneAvailable && heldByRule.has(role);
                    return (
                      <li key={role}>
                        <span
                          className={`text-xs font-medium ${
                            noneAvailable
                              ? "text-red-600 dark:text-red-400"
                              : ruleHolds
                                ? "text-indigo-600 dark:text-indigo-400"
                                : "text-gray-600 dark:text-gray-400"
                          }`}
                        >
                          {roleName}
                          {capacity > 1 && (
                            <span className="ml-1 text-gray-400">
                              ({filled.length}/{capacity})
                            </span>
                          )}
                          {noneAvailable && (
                            <span className="ml-1 font-semibold">
                              · no one available
                            </span>
                          )}
                          {ruleHolds && (
                            <>
                              <span className="ml-1 font-semibold">
                                · ! held by a rule
                              </span>
                              {/* WHICH rule, in its own words — "held by a
                                  rule" is only actionable once you know which
                                  one to go and change. */}
                              <span className="ml-1 align-middle">
                                <InfoTooltip
                                  text={heldReason(heldByRule.get(role) ?? [], ruleNames)}
                                />
                              </span>
                            </>
                          )}
                        </span>
                        <div className="mt-1 space-y-1">
                          {/* Filled slots: swap or clear via the dropdown. */}
                          {filled.map((a) => {
                            const brokenRules =
                              planWarnings.bySeat.get(
                                seatKey(stagingKey(set), a.userId, role)
                              ) ?? [];
                            return (
                            <div
                              key={`${a.userId}-${role}`}
                              className="flex items-center gap-1.5"
                            >
                              {/* Leftmost, the way SetDetailModal's slot ✕ is:
                                  removes this slot and takes the person in it
                                  out with it. */}
                              <SlotDeleteButton
                                disabled={busy}
                                label={`Remove ${roleName} slot (${nameOf(
                                  a.userId
                                )})`}
                                onClick={() => deleteSlot(idx, role, a.userId)}
                              />
                              <LockCell
                                locked={!!a.locked}
                                onUnlock={() => unlock(idx, a.userId, role)}
                              />
                              <PlayerSelect
                                selected={{
                                  id: a.userId,
                                  name: nameOf(a.userId),
                                  // Same flags the open list puts on everyone
                                  // else, so the person already in the slot
                                  // isn't the one name without them.
                                  available: !conflicted.has(a.userId),
                                  inactive: !isActiveForSet(
                                    userById.get(a.userId) ?? { id: a.userId },
                                    set.teamId
                                  ),
                                  // The designated MD rides inside the box with
                                  // the name, so the box still ends where every
                                  // other box on the card ends.
                                  tag:
                                    a.userId === mdUserId ? "* (MD)" : undefined,
                                }}
                                options={options}
                                disabled={busy}
                                // Locked = you chose this person; the box is
                                // tinted so a hand-picked roster reads apart
                                // from the auto-filled one at a glance.
                                locked={a.locked}
                                warned={brokenRules.length > 0}
                                highlighted={hoveredUserId === a.userId}
                                // The control reports WHO is under the pointer
                                // — its own occupant while closed, or whichever
                                // option row you're on once it's open — so this
                                // just follows it. Safe as a direct set: the DOM
                                // fires the old element's mouseleave before the
                                // new one's mouseenter, so a clear can't land on
                                // top of a highlight that just started.
                                // Debounced — see `hoverUser` above.
                                onHoverChange={hoverUser}
                                widthClass="w-full min-w-0 flex-1"
                                onChange={(userId) =>
                                  userId
                                    ? reassign(idx, a.userId, role, userId)
                                    : remove(idx, a.userId, role)
                                }
                              />
                              {/* WHICH rule, on hover or tap. The mark sits
                                  outside the box, between it and the load
                                  figure, so the box still ends where every
                                  other box in the column ends. */}
                              {brokenRules.length > 0 && (
                                <InfoTooltip
                                  variant="warn"
                                  text={warnReason(brokenRules, ruleNames)}
                                />
                              )}
                              <LoadCell count={counts.get(a.userId) ?? 0} />
                            </div>
                            );
                          })}

                          {/* Empty slots: pick someone to fill them. */}
                          {Array.from({ length: openSlots }).map((_, i) => (
                            /* The same columns as a filled row — an empty lock
                               cell and an empty load cell — so an unfilled
                               slot's box starts and ends exactly where the
                               filled ones above it do. */
                            <div
                              key={`add-${role}-${i}`}
                              className="flex items-center gap-1.5"
                            >
                              {/* Nobody to take with it, so no confirm needed
                                  either — it just drops the empty slot. */}
                              <SlotDeleteButton
                                disabled={busy}
                                label={`Remove empty ${roleName} slot`}
                                onClick={() => deleteSlot(idx, role)}
                              />
                              <LockCell locked={false} />
                              <PlayerSelect
                                selected={null}
                                options={options}
                                disabled={busy}
                                dashed
                                widthClass="w-full min-w-0 flex-1"
                                onChange={(userId) =>
                                  userId && add(idx, role, userId)
                                }
                              />
                              <LoadCell />
                            </div>
                          ))}
                        </div>
                      </li>
                    );
                  })}
                </ul>

                {/* The way back from a ✕ — and the only way to add a role the
                    template never wanted. Listed only when there IS one to add,
                    so an untouched card carries nothing extra. */}
                {removedRoles.length > 0 && (
                  <div className="mt-2 flex flex-wrap gap-1">
                    {removedRoles.map(({ key, label }) => (
                      <button
                        key={key}
                        type="button"
                        disabled={busy}
                        onClick={() => restoreRole(idx, key)}
                        title={`Add ${label} back to this set`}
                        className="rounded-full border border-dashed border-gray-300 px-2 py-0.5 text-[10px]
                          leading-4 text-gray-500 hover:border-indigo-400 hover:text-indigo-600
                          disabled:opacity-50 dark:border-gray-600 dark:text-gray-400
                          dark:hover:border-indigo-500 dark:hover:text-indigo-400"
                      >
                        + {label}
                      </button>
                    ))}
                  </div>
                )}

                {/* MD picker: one per set, chosen from the assignees; only those
                    who qualify (an MD on keys/electric/bass, not the WL) are
                    clickable. Absent when nobody on the set qualifies, and for
                    a team whose catalog has no MD role — the header's "No MD"
                    badge is what says the seat is unfilled. */}
                {supportsMD && set.requiresMD && mdEligibleIds.size > 0 && (
                  <div className="mt-2 border-t border-gray-100 pt-2 dark:border-gray-700">
                    <Select
                      label="MD"
                      value={mdUserId ?? ""}
                      disabled={busy}
                      onChange={(e) => setMD(idx, e.target.value)}
                      className="py-1 text-xs"
                    >
                      <option value="">None</option>
                      {Array.from(
                        new Set(set.assignments.map((a) => a.userId))
                      ).map((uid) => (
                        <option
                          key={uid}
                          value={uid}
                          disabled={!mdEligibleIds.has(uid)}
                        >
                          {nameOf(uid)}
                          {mdEligibleIds.has(uid) ? "" : " — not eligible"}
                        </option>
                      ))}
                    </Select>
                  </div>
                )}
              </div>
              );
              })}
            </ScrollRow>
          </section>
        ))}
        {/* Only reachable by taking the picked people off their last sets
            while the filter is still on them — but the alternative is a blank
            space below a banner that says sets are being shown. */}
        {groupedSets.length === 0 && filtering && (
          <p className="rounded-lg border border-dashed border-gray-300 px-3 py-6 text-center text-sm text-gray-500 dark:border-gray-600 dark:text-gray-400">
            {filterNames.length === 1
              ? `${filterNames[0]} isn’t on any set in this plan.`
              : `Nobody you’ve picked is on a set in this plan.`}
          </p>
        )}
      </div>
    </Modal>

    {/* Nothing here has touched the database, so leaving loses the whole
        proposal — worth one question rather than one stray click. A sibling
        of the review modal, so the two overlays stack cleanly. Escape hits
        both listeners: this one wins (registered last), so Escape backs out
        of the confirmation rather than out of the review. */}
    {/* The guided tour. Opened by Help, and once on its own the first time this
        browser reaches this workspace. */}
    <Assistant<PlanAction>
      inModal
      orgId={orgId}
      view="plan"
      context={() => ({ sets: sets.map((s) => aiSetOf(s, true, (a) => !!a.locked)) })}
      onApply={applySuggestions}
      examples={["Who is playing the most?", "Which sets still have open seats?"]}
    />
    <ScheduleHelpModal open={helpOpen} preview={preview} ai={!!aiReady} onClose={closeHelp} />

    {/* The org's scheduling rules, over the plan they govern. The editor owns
        its own loading and saving, so this is just a frame; closing it bumps
        rulesSeq so the plan picks up whatever changed. */}
    {rulesOpen && orgId && (
      <Modal
        open
        size="xl"
        title="Scheduling rules"
        onClose={closeRules}
      >
        <OrgRules key={orgId} orgId={orgId} />
      </Modal>
    )}

    {/* Save Draft: the confirm doubles as the name prompt, since naming is the
        only decision being made. Prefilled when this preview came from a draft,
        so re-saving keeps its name unless you change it. */}
    <Modal
      open={savingDraft}
      onClose={() => setSavingDraft(false)}
      title={openedDraft ? "Save draft" : "Save this preview as a draft?"}
      footer={
        <div className="flex justify-end gap-2">
          <Button
            variant="secondary"
            onClick={() => setSavingDraft(false)}
            disabled={draftBusy}
          >
            Close
          </Button>
          <Button
            onClick={async () => {
              if (!plan || !onSaveDraft) return;
              setDraftBusy(true);
              setDraftError(null);
              try {
                await onSaveDraft(planToSave(plan), draftName.trim() || null, false);
                setSavingDraft(false);
                // The plan is on the server now, so there is nothing left to
                // lose by leaving — close the whole workspace rather than
                // dropping the user back into a preview they just parked.
                // Straight to onClose, not requestClose: the discard warning
                // exists for UNSAVED work, and asking "throw this away?" about
                // something just saved would be nonsense.
                onClose();
              } catch (err) {
                // The limit lands here: five kept drafts and this is a sixth.
                setDraftError(
                  err instanceof Error ? err.message : "Could not save the draft."
                );
              } finally {
                setDraftBusy(false);
              }
            }}
            disabled={draftBusy}
          >
            {draftBusy ? <LoadingDots size="sm" /> : "Confirm"}
          </Button>
        </div>
      }
    >
      <div className="space-y-3">
        <Input
          label="Name (optional)"
          value={draftName}
          onChange={(e: React.ChangeEvent<HTMLInputElement>) =>
            setDraftName(e.target.value)
          }
          placeholder="e.g. Advent, plan B"
          maxLength={80}
        />
        {/* What a draft actually buys you, and the one limit worth knowing
            BEFORE you spend a slot rather than after the save is refused. */}
        <div className="space-y-1.5 text-sm text-gray-500 dark:text-gray-400">
          <p>
            {openedDraft
              ? "This replaces the draft you opened, keeping the plan exactly as it stands now."
              : "This keeps the plan exactly as it stands. Reopen it any time from the Drafts button on the Create tab and carry on where you left off."}
          </p>
          <p>
            Your org can keep <strong>{MAX_DRAFTS}</strong> saved drafts at a
            time
            {openedDraft
              ? " — replacing this one doesn’t use another."
              : ". Once they’re full, delete one from the Drafts list to make room."}
          </p>
          <p>Closing the preview after saving won’t lose anything.</p>
        </div>
        {draftError && (
          <div className="space-y-2">
            <p className="text-sm font-medium text-red-600 dark:text-red-400">
              {draftError}
            </p>
            {/* The remedy, in place. Being told to "delete one first" and then
                having to close this, open the Drafts list, delete, come back
                and retype the name is the long way round for a one-click fix.
                Recovery rows are left out: they never occupied a slot, so
                deleting one frees nothing. */}
            {onDeleteDraft && keptDrafts.length > 0 && (
              <ul className="divide-y divide-gray-200 rounded-lg border border-gray-200 dark:divide-gray-700 dark:border-gray-700">
                {keptDrafts.map((draft) => (
                  <li key={draft.id} className="flex items-center gap-2 px-3 py-2">
                    <span className="min-w-0 flex-1 truncate text-sm text-gray-700 dark:text-gray-200">
                      {draftLabel(draft)}
                    </span>
                    {confirmingDraftId === draft.id ? (
                      <>
                        <button
                          type="button"
                          onClick={() => setConfirmingDraftId(null)}
                          disabled={deletingDraftId !== null}
                          className="shrink-0 rounded px-2 py-1 text-xs text-gray-500 hover:bg-gray-100 disabled:opacity-40 dark:text-gray-400 dark:hover:bg-gray-700"
                        >
                          Keep
                        </button>
                        <button
                          type="button"
                          onClick={async () => {
                            setDeletingDraftId(draft.id);
                            try {
                              await onDeleteDraft(draft.id);
                              setConfirmingDraftId(null);
                              // A slot just opened, so the refusal is stale.
                              setDraftError(null);
                            } finally {
                              setDeletingDraftId(null);
                            }
                          }}
                          disabled={deletingDraftId !== null}
                          className="shrink-0 rounded bg-red-600 px-2 py-1 text-xs font-medium text-white hover:bg-red-700 disabled:opacity-40"
                        >
                          {deletingDraftId === draft.id ? "Deleting…" : "Delete"}
                        </button>
                      </>
                    ) : (
                      <button
                        type="button"
                        aria-label={`Delete ${draftLabel(draft)}`}
                        title="Delete draft"
                        onClick={() => setConfirmingDraftId(draft.id)}
                        disabled={deletingDraftId !== null}
                        className="shrink-0 rounded p-1 text-red-500 hover:bg-red-50 disabled:opacity-40 dark:text-red-400 dark:hover:bg-red-950/40"
                      >
                        <DraftTrashIcon />
                      </button>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}
      </div>
    </Modal>

    {preview && (
      <Modal
        open={confirmSave}
        onClose={() => !busy && setConfirmSave(false)}
        title="Save these changes?"
        footer={
          <>
            <Button
              variant="secondary"
              onClick={() => setConfirmSave(false)}
              disabled={busy}
            >
              Close
            </Button>
            <Button onClick={() => onApply(sets)} loading={busy}>
              {planWarnings.total > 0 ? "Save anyway" : "Save Changes"}
            </Button>
          </>
        }
      >
        <div className="flex flex-col gap-3 text-sm text-gray-600 dark:text-gray-400">
          {/* A preview save is a BATCH: everything edited lands at once, and
              everyone whose seat changed is notified. Saying how much before
              it happens is the whole point of this step. */}
          <p>
            You&rsquo;re about to save {describePreviewSaves(pendingSaves)}{" "}
            in one batch. Everyone whose seat changes is notified, and
            it all lands together or not at all.
          </p>
          <RuleWarningList rows={warningRows} names={ruleNames} />
          {applyError && (
            <p role="alert" className="text-red-600 dark:text-red-400">
              {applyError}
            </p>
          )}
        </div>
      </Modal>
    )}

    {!preview && (
      <Modal
        open={confirmApply}
        onClose={() => !busy && setConfirmApply(false)}
        title="Some seats break a rule"
        footer={
          <>
            <Button
              variant="secondary"
              onClick={() => setConfirmApply(false)}
              disabled={busy}
            >
              Keep editing
            </Button>
            {/* Never disabled, on purpose: the rules are guidance for Auto
                schedule, and the admin is the one who decides. */}
            <Button onClick={() => onApply(applySets())} loading={busy}>
              Apply anyway
            </Button>
          </>
        }
      >
        <div className="flex flex-col gap-3 text-sm text-gray-600 dark:text-gray-400">
          <RuleWarningList rows={warningRows} names={ruleNames} />
        </div>
      </Modal>
    )}

    <Modal
      open={confirmDiscard}
      onClose={() => setConfirmDiscard(false)}
      title={preview ? "Discard your changes?" : "Discard this preview?"}
      footer={
        <>
          <Button variant="secondary" onClick={() => setConfirmDiscard(false)}>
            Keep {preview ? "editing" : "reviewing"}
          </Button>
          <Button variant="danger" onClick={onClose}>
            Discard
          </Button>
        </>
      }
    >
      <p className="text-sm text-gray-600 dark:text-gray-400">
        {preview ? (
          <>
            {/* The explicit {" "} is load-bearing: JSX drops the newline
                between an expression and the text after it, which ran the
                count straight into the next word. */}
            You have {describePreviewSaves(pendingSaves)}{" "}
            that haven&rsquo;t been saved. Leaving now throws them away and the calendar stays
            exactly as it is.
          </>
        ) : (
          <>
            This preview was never saved — {sets.length} staged set
            {sets.length === 1 ? "" : "s"} and any changes you&rsquo;ve made
            here will be lost, and you&rsquo;ll need to auto schedule again to
            get them back. Nothing on the calendar changes either way.
          </>
        )}
      </p>
    </Modal>
    </>
  );
}

/** One marked seat, as the save confirmation lists it. */
interface WarningRow {
  set: StagedSet;
  seat: { userId: string; role: string; borrowed: boolean };
  why: SeatWarning[];
  rowKey: string;
}

/**
 * The seats that break a rule, before a commit: which set, who, which role and
 * which rule, tagged Required or Preference.
 *
 * Read-only on purpose. It is here so nothing is a surprise after the fact, not
 * to argue — the button beside it says "anyway" and is never disabled.
 */
function RuleWarningList({
  rows,
  names,
}: {
  rows: WarningRow[];
  names: RuleNames;
}) {
  if (rows.length === 0) return null;
  const one = rows.length === 1;
  return (
    <div className="overflow-hidden rounded-md border border-yellow-300 dark:border-yellow-700/60">
      <p className="bg-yellow-50 px-3 py-2 text-xs font-semibold text-yellow-800 dark:bg-yellow-900/30 dark:text-yellow-200">
        ! {rows.length} seat{one ? "" : "s"} break{one ? "s" : ""} a scheduling
        rule
      </p>
      <ul className="divide-y divide-yellow-100 dark:divide-yellow-900/40">
        {rows.map((row) => {
          // A seat can break more than one rule; the harder tier labels the
          // row, since that's the one worth noticing.
          const required = row.why.some((w) => w.tier === "REQUIRED");
          return (
            <li key={row.rowKey} className="flex items-start gap-2 px-3 py-2">
              <span className="min-w-0 flex-1">
                <span className="block text-xs text-gray-500 dark:text-gray-400">
                  {formatDay(row.set.startsAt)} ·{" "}
                  {formatTime(row.set.startsAt)} ·{" "}
                  {row.set.label ?? "Worship Set"}
                </span>
                <span className="block font-medium text-gray-800 dark:text-gray-200">
                  {names.user(row.seat.userId)} — {names.role(row.seat.role)}
                  {/* A seat lent by another team isn't on the card above, so
                      the row says where it came from rather than naming a
                      slot that can't be found. */}
                  {row.seat.borrowed && " (guest team)"}
                </span>
                <span className="block text-yellow-800 dark:text-yellow-300">
                  {row.why
                    .map((w) => describeSeatWarning(w, names))
                    .join("; ")}
                </span>
              </span>
              <Badge tone={required ? "red" : "indigo"} size="sm">
                {warningTierLabel(required ? "REQUIRED" : "PREFERENCE")}
              </Badge>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

// One grey placeholder. The pulse lives on the containers so every block in a
// group breathes together rather than each on its own beat.
function SkeletonBlock({ className }: { className?: string }) {
  return (
    <div
      className={`animate-pulse bg-gray-200 dark:bg-gray-700 ${className ?? ""}`}
    />
  );
}

// The workspace body, before the plan lands: the same blocks in the same order
// as the real one — tally line, team-load panel, the two plan-wide buttons, a
// section heading, then a row of set cards running off the right edge. The
// point is that nothing MOVES when the plan arrives; the grey is simply
// replaced in place.
function WorkspaceSkeleton() {
  return (
    <div
      className="animate-pulse space-y-4"
      data-testid="workspace-skeleton"
      aria-hidden
    >
      {/* "24 sets · 199 assignments" */}
      <div className="h-4 w-56 rounded bg-gray-200 dark:bg-gray-700" />

      {/* Team load, four columns of five rows like the real panel. */}
      <div className="rounded-lg border border-gray-200 p-4 dark:border-gray-700">
        <div className="mb-4 flex items-center justify-between">
          <div className="h-3 w-20 rounded bg-gray-200 dark:bg-gray-700" />
          <div className="h-8 w-36 rounded-md bg-gray-200 dark:bg-gray-700" />
        </div>
        <div className="grid gap-x-8 gap-y-3.5 sm:grid-cols-2 lg:grid-cols-4">
          {Array.from({ length: 16 }, (_, i) => (
            <div key={i} className="space-y-1.5">
              <div className="h-3 w-24 rounded bg-gray-200 dark:bg-gray-700" />
              <div className="h-1.5 rounded-full bg-gray-200 dark:bg-gray-700" />
            </div>
          ))}
        </div>
        <div className="mt-4 h-3 w-40 rounded bg-gray-200 dark:bg-gray-700" />
      </div>

      {/* "Re-run auto schedule" + "Clear all people" */}
      <div className="flex gap-2">
        <div className="h-9 w-40 rounded-md bg-gray-200 dark:bg-gray-700" />
        <div className="h-9 w-32 rounded-md bg-gray-200 dark:bg-gray-700" />
      </div>

      {/* A set-type section heading, full-bleed the way the real one is. */}
      <div className="-mx-6 bg-gray-100 px-6 py-3 dark:bg-gray-700/40">
        <div className="h-4 w-48 rounded bg-gray-200 dark:bg-gray-700" />
      </div>

      {/* The card row, clipped at the edge like the real scroller. */}
      <div className="flex gap-3 overflow-hidden">
        {Array.from({ length: 6 }, (_, card) => (
          <div
            key={card}
            className="w-72 shrink-0 space-y-3 rounded-lg border-2 border-gray-200 p-3 dark:border-gray-700"
          >
            <div className="flex items-start justify-between gap-2">
              <div className="space-y-1.5">
                <div className="h-3.5 w-32 rounded bg-gray-200 dark:bg-gray-700" />
                <div className="h-2.5 w-40 rounded bg-gray-200 dark:bg-gray-700" />
              </div>
              <div className="h-5 w-14 shrink-0 rounded-full bg-gray-200 dark:bg-gray-700" />
            </div>
            {Array.from({ length: 6 }, (_, row) => (
              <div key={row} className="space-y-1.5">
                <div className="h-2 w-20 rounded bg-gray-200 dark:bg-gray-700" />
                <div className="h-9 rounded-md bg-gray-200 dark:bg-gray-700" />
              </div>
            ))}
          </div>
        ))}
      </div>
    </div>
  );
}

// Trash glyph for the in-dialog draft list. A copy of DraftsModal's rather than
// a shared import: twelve lines of path data are cheaper to repeat than an
// icons module is to introduce for two callers.
function DraftTrashIcon() {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.8}
      strokeLinecap="round"
      strokeLinejoin="round"
      className="h-4 w-4"
      aria-hidden
    >
      <path d="M3 6h18M8 6V4h8v2M19 6l-1 14H6L5 6" />
      <path d="M10 11v6M14 11v6" />
    </svg>
  );
}

// The Help button: blue, but a tint rather than a fill, so it reads as its own
// thing beside the solid commit button it sits next to.
function HelpButton({ onClick }: { onClick: () => void }) {
  return (
    <Button variant="info" onClick={onClick}>
      <span className="flex items-center gap-1.5">
        <svg
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth={2}
          strokeLinecap="round"
          strokeLinejoin="round"
          className="h-4 w-4"
          aria-hidden
        >
          <circle cx="12" cy="12" r="9" />
          <path d="M9.6 9.5a2.5 2.5 0 0 1 4.9.6c0 1.7-2.5 2.4-2.5 2.4M12 17h.01" />
        </svg>
        Help
      </span>
    </Button>
  );
}

// An arrow curving back on itself — the universal "undo", and the whole message
// of the flash that carries it.
function UndoIcon() {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={2.2}
      strokeLinecap="round"
      strokeLinejoin="round"
      className="h-3.5 w-3.5"
      aria-hidden
    >
      <path d="M9 14 4 9l5-5" />
      <path d="M4 9h10a6 6 0 0 1 0 12h-3" />
    </svg>
  );
}

// One row of the Team load panel: name, a bar scaled to the busiest person, and
// ONE number — how many slots that person holds in whatever window the picker
// is showing. The busiest people get an amber bar so over-use is easy to spot.
//
// The whole row is a button: pressing it adds that person's sets to what the
// cards below are narrowed to. `selected` is this person being one of the
// picked — drawn as a tinted, outlined row so the names the plan is being read
// through are obvious even with the banner scrolled off.
function LoadBar({
  name,
  count,
  peak,
  isMD,
  selected,
  onClick,
}: {
  name: string;
  count: number;
  peak: number;
  isMD: boolean;
  selected: boolean;
  onClick: () => void;
}) {
  const pct = peak > 0 ? Math.round((count / peak) * 100) : 0;
  // Flag the heaviest tier (≥80% of the peak, and more than one set) so a long
  // list still reads at a glance.
  const heavy = peak > 1 && count >= peak * 0.8;
  return (
    <li className="text-sm">
      <button
        type="button"
        onClick={onClick}
        aria-pressed={selected}
        title={
          selected
            ? `${name}'s sets are being shown — click to take them back out`
            : `Also show the sets ${name} is on`
        }
        // The row keeps its old geometry when unselected: a 1px transparent
        // border and the same padding as the tint, so picking a name recolours
        // the row in place instead of nudging the four-column grid around it.
        className={`w-full rounded-md border px-1.5 py-1 text-left transition-colors ${
          selected
            ? "border-indigo-500 bg-indigo-50 dark:border-indigo-400 dark:bg-indigo-500/15"
            : "border-transparent hover:bg-gray-100 dark:hover:bg-gray-700/50"
        }`}
      >
        <div className="mb-0.5 flex items-baseline justify-between gap-2">
          <span className="truncate text-gray-800 dark:text-gray-100">
            {name}
            {isMD && (
              <span className="ml-1 text-xs font-medium text-indigo-600 dark:text-indigo-400">
                MD
              </span>
            )}
          </span>
          <span
            className={`shrink-0 text-xs font-semibold tabular-nums ${
              heavy
                ? "text-amber-600 dark:text-amber-400"
                : "text-gray-500 dark:text-gray-400"
            }`}
          >
            {count}
          </span>
        </div>
        <div className="h-1.5 w-full overflow-hidden rounded-full bg-gray-100 dark:bg-gray-600">
          <div
            className={`h-full rounded-full ${
              heavy ? "bg-amber-500" : "bg-indigo-500"
            }`}
            style={{ width: `${pct}%` }}
          />
        </div>
      </button>
    </li>
  );
}

// The ⟳ button in a card's top-right corner: auto-schedule this ONE set's
// empty slots, leaving everyone already on it exactly where they are. Greyed
// out (and saying so) when the roster is already full, so the button always
// tells you whether there's a hole to fill.
// Lock or unlock every seat on one card. Like the plan-wide toggle, it always
// offers the move that changes something: anything unlocked → Lock, all locked
// → Unlock. Dead on an empty card, where there are no seats to pin.
function LockSetButton({
  seats,
  locked,
  disabled,
  onClick,
}: {
  seats: number;
  locked: number;
  disabled: boolean;
  onClick: () => void;
}) {
  const allLocked = seats > 0 && locked === seats;
  const label =
    seats === 0
      ? "Nobody on this set to lock"
      : allLocked
        ? "Unlock this set, so Auto schedule may re-propose anyone on it"
        : `Lock this set's ${seats} seat${seats === 1 ? "" : "s"}, so Auto schedule leaves it alone`;
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled || seats === 0}
      title={label}
      aria-label={label}
      aria-pressed={allLocked}
      className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-xs
        transition-colors disabled:cursor-not-allowed disabled:opacity-40
        disabled:hover:bg-transparent ${
          allLocked
            ? "bg-indigo-100 text-indigo-700 hover:bg-indigo-200 dark:bg-indigo-900/40 dark:text-indigo-300"
            : "text-gray-400 hover:bg-indigo-50 hover:text-indigo-600 dark:hover:bg-indigo-900/30 dark:hover:text-indigo-400"
        }`}
    >
      {allLocked ? "🔒" : "🔓"}
    </button>
  );
}

function FillSetButton({
  openSlots,
  disabled,
  onClick,
}: {
  openSlots: number;
  disabled: boolean;
  onClick: () => void;
}) {
  const full = openSlots === 0;
  const label = full
    ? "Every slot on this set is filled"
    : `Auto schedule this set's ${openSlots} empty slot${
        openSlots === 1 ? "" : "s"
      } — nobody already on it moves`;
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled || full}
      title={label}
      aria-label={label}
      className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-gray-400
        transition-colors hover:bg-indigo-50 hover:text-indigo-600
        disabled:cursor-not-allowed disabled:opacity-40 disabled:hover:bg-transparent
        disabled:hover:text-gray-400 dark:hover:bg-indigo-900/30 dark:hover:text-indigo-400"
    >
      <RefreshIcon />
    </button>
  );
}

// Two arrows chasing each other round a circle — the usual "refill this"
// glyph. Drawn rather than pulled in, like every other icon in the app.
function RefreshIcon() {
  return (
    <svg viewBox="0 0 20 20" fill="none" aria-hidden="true" className="h-4 w-4">
      <path
        d="M16.5 8.5A6.5 6.5 0 004.9 5.6M3.5 11.5a6.5 6.5 0 0011.6 2.9"
        stroke="currentColor"
        strokeWidth="1.75"
        strokeLinecap="round"
      />
      {/* The arrowheads: one at the top-left of the upper arc, one at the
          bottom-right of the lower, so the pair reads as a loop. */}
      <path
        d="M4.5 2.5v3.2h3.2M15.5 17.5v-3.2h-3.2"
        stroke="currentColor"
        strokeWidth="1.75"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

// The 🔒 column to the LEFT of a slot's dropdown: shown when you picked this
// person yourself (auto schedule will then keep them), and clicking it hands
// the slot back to the scheduler without emptying it. It keeps its width when
// there's no lock to draw, so every dropdown on a card starts at the same edge.
function LockCell({
  locked,
  onUnlock,
}: {
  locked: boolean;
  // Absent on an empty slot — there's nothing to unlock, the cell is a spacer.
  onUnlock?: () => void;
}) {
  return (
    <span className="flex w-4 shrink-0 justify-center text-xs">
      {locked && (
        <button
          type="button"
          onClick={onUnlock}
          aria-label="Unlock this slot"
          title="You picked this person — auto schedule will keep them. Click to unlock."
          className="leading-none text-indigo-600 hover:opacity-70 dark:text-indigo-400"
        >
          🔒
        </button>
      )}
    </span>
  );
}

// The load column to the RIGHT: how many sets this person is on in the plan.
// Fixed at the width of a two-digit count and right-aligned, and drawn (empty)
// for unfilled slots too — the point is that every dropdown in the column ends
// at the same edge, not that the number is snug.
// The ✕ at the head of a slot row: drops that slot from this one set. Same
// look, hit area and position (leftmost) as SetDetailModal's slot ✕, so the
// gesture reads the same in both places.
function SlotDeleteButton({
  label,
  disabled,
  onClick,
}: {
  label: string;
  disabled: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      aria-label={label}
      title={label}
      className="shrink-0 rounded p-0.5 text-xs leading-none text-gray-400
        hover:bg-red-50 hover:text-red-600 disabled:opacity-50
        dark:hover:bg-red-900/30 dark:hover:text-red-400"
    >
      ✕
    </button>
  );
}

function LoadCell({ count }: { count?: number }) {
  return (
    <span
      className="w-7 shrink-0 text-right text-xs tabular-nums text-gray-400"
      title={
        count === undefined
          ? undefined
          : `On ${count} set${count === 1 ? "" : "s"} this run`
      }
    >
      {count === undefined ? "" : `×${count}`}
    </span>
  );
}

// The banner glyph for the two rule chips. A drawn circled "!" rather than a
// bare "!" character: beside the "⚠" the other two banners lead with, a lone
// exclamation mark reads as punctuation that lost its sentence rather than as
// the mark it is naming. The seats themselves still carry a plain "!" — that
// one sits inside a badge, which gives it the frame this one has to draw.
function RuleAlertIcon() {
  return (
    <svg
      viewBox="0 0 20 20"
      fill="none"
      aria-hidden="true"
      className="mr-1 inline-block h-4 w-4 shrink-0 align-[-0.1875rem]"
    >
      <circle cx="10" cy="10" r="7.25" stroke="currentColor" strokeWidth="1.5" />
      <path
        d="M10 6.25v4.5"
        stroke="currentColor"
        strokeWidth="1.75"
        strokeLinecap="round"
      />
      <circle cx="10" cy="13.75" r="0.9" fill="currentColor" />
    </svg>
  );
}
