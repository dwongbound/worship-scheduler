"use client";
// Modal showing a set's full team roster, grouped by role with empty slots
// visible.
//   • Admins can swap/remove/add people (any change resets that slot to
//     PENDING), auto-fill the open slots, remove individual role slots (the
//     "✕" beside each row), and edit the notes.
//   • The set's worship leader can also edit the notes.
//   • Everyone else sees it read-only.
//
// EDITS ARE STAGED. Nothing here reaches the server until "Save" in the sticky
// footer: every control writes to a local working copy of the set (`draft`),
// which the whole render reads through the shadowed `set` below, so a change
// looks exactly as it will once saved. Save then diffs the copy against the
// original (lib/setDraft.ts) and issues only the calls that changed, then CLOSES
// the modal — a save is the end of the job (a failed one keeps the modal and
// the staged edits up, with the error in a toast). Close, ✕, Escape and the
// backdrop all route through a confirmation that LISTS the unsaved changes
// first. Two things stay immediate, because neither can be
// staged honestly: deleting the set, messaging the team on Slack (that one
// leaves the building the moment you click it), and sending a note — the notes
// box is a composer with a send arrow, empty every time the modal opens, whose
// log below it holds everything written so far.
//
// There's no activity log here: a set's history is part of the org-wide Team
// Activity view (components/TeamActivityModal.tsx, on the admin Team tab),
// which is filterable and covers every set rather than one.
import { LockIcon, WarnIcon } from "@/components/common/Glyphs";
import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import {
  DndContext,
  closestCenter,
  KeyboardSensor,
  PointerSensor,
  useSensor,
  useSensors,
  type DragEndEvent,
} from "@dnd-kit/core";
import {
  SortableContext,
  arrayMove,
  sortableKeyboardCoordinates,
  useSortable,
  verticalListSortingStrategy,
} from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import AiConsidered from "./AiConsidered";
import AiWorking from "./AiWorking";
import { useAiReady } from "./useAiReady";
import { useSetScreen } from "./assistant/screens/set";
import AiIcon from "./common/AiIcon";
import Modal from "./common/Modal";
import Button from "./common/Button";
import Dropdown from "./common/Dropdown";
import InfoTooltip from "./common/InfoTooltip";
import Checkbox from "./common/Checkbox";
import SlackIcon from "./common/SlackIcon";
import AttentionDot from "./common/AttentionDot";
import SetPractices from "./SetPractices";
import Toast, { type ToastMessage } from "./common/Toast";
import SlotCapacityEditor from "./SlotCapacityEditor";
import StatusBadge from "./StatusBadge";
import PlayerSelect, {
  PLAYER_SELECT_WIDTH,
  type PlayerOption,
} from "./PlayerSelect";
import {
  ACOUSTIC_GUITAR,
  GROUP_CHAT_LEAD_OPTIONS,
  MAX_SONGS_PER_SET,
  MAX_SONG_TITLE_LENGTH,
  MD_ROLES,
  SONG_KEYS,
  normalizeSongKey,
  type BandRole,
  type Instrument,
} from "@/lib/constants";
import {
  DEFAULT_TEAM_ROLES,
  slottedRoles,
  resolveTeamCapacities,
  roleLabel,
  teamSupportsMD,
} from "@/lib/teamRoles";
import { formatDay, formatTime, shortDateTimeLabel } from "@/lib/dates";
import {
  defaultMDId,
  eligibleMDIds,
  isValidMD,
  type MDAssignment,
} from "@/lib/md";
import {
  availabilityRules,
  availableGuestMembers,
  buildSchedule,
  isUserAvailable,
  type ExistingAssignment,
  type FixedSet,
} from "@/lib/scheduler";
import {
  ruleSentence,
  type RuleNames,
  type SchedulingRule,
} from "@/lib/schedulingRules";
import { isActiveForSet, ruleHeldRoles } from "@/lib/stagedPlan";
import {
  metricToParam,
  serveMonthLabel,
  SET_LOAD_METRIC,
} from "@/lib/loadMetrics";
import { schedulableRolesByTeam } from "@/lib/roster";
import {
  describeSetChanges,
  diffAssignments,
  newLocalId,
  type SetSnapshot,
} from "@/lib/setDraft";
import { buildPlayerOptions } from "@/lib/playerOptions";
import { describeNotesChange, noteTextFromDetail } from "@/lib/setNotes";
import type { AiReport } from "@/lib/aiSchedule";
import { requestAiSchedule } from "@/lib/aiScheduleClient";
import { fetchJsonArray, orgHeaders } from "@/lib/api";
import { isUnbounded, openSeats } from "@/lib/guestTeams";
import GuestTeamsModal, { type GuestTeamDraft } from "./GuestTeamsModal";
import { fetchSlackStatus } from "@/lib/slackStatus";
import type {
  ApiAdminUser,
  ApiAssignment,
  ApiSet,
  ApiSetGuestTeam,
  ApiSetHistoryEvent,
  ApiTeam,
} from "@/lib/types";

// One roster seat as lib/md.ts reads it. A seat waiting on an admin's approval
// (a taken cover, an accepted swap) already shows the taker, but still belongs
// to the person handing it over — so the MD stays with them until the handoff
// is real, instead of vanishing the moment someone offers to cover.
function mdSeat(a: ApiAssignment): MDAssignment {
  return {
    userId: a.user.id,
    role: a.role,
    isMD: a.user.isMD,
    pendingFrom: a.pendingFromUser
      ? { userId: a.pendingFromUser.id, isMD: a.pendingFromUser.isMD }
      : null,
  };
}

interface SetDetailModalProps {
  set: ApiSet | null; // null = closed
  onClose: () => void;
  currentUserId?: string;
  isAdmin?: boolean;
  users?: ApiAdminUser[]; // for the admin assignment dropdowns
  onChanged?: () => void | Promise<void>; // refetch after an edit
}

// The rules holding a seat open, in the exact words the rules editor shows —
// nothing added. The mark beside it already says it's held; what the reader
// needs from the (i) is WHICH rule to go and change.
function heldReason(held: SchedulingRule[], names: RuleNames): string {
  return held.map((r) => ruleSentence(r.params, names)).join("; ");
}

// Shared "nothing held" answer for the rule marker below, so a set in an org
// with no required rules allocates nothing per render.
const EMPTY_HELD = new Map<Instrument, SchedulingRule[]>();

export default function SetDetailModal({
  set: savedSet,
  onClose,
  currentUserId,
  isAdmin = false,
  users = [],
  onChanged,
}: SetDetailModalProps) {
  // The working copy every edit writes to. null = untouched since it opened (or
  // since the last save), in which case the render falls straight through to
  // the server's version.
  const [draft, setDraft] = useState<ApiSet | null>(null);
  // Everything below — render and derived state alike — reads the set through
  // this one name, so staging cost the rest of the component nothing.
  const set = draft ?? savedSet;
  const [notesDraft, setNotesDraft] = useState("");
  // The notes log shown under the textarea. Deliberately ONLY notes events —
  // the roster's own history lives in the Team tab's activity log, and mixing
  // the two here buried the handful of lines anyone opens this for.
  const [notesHistory, setNotesHistory] = useState<ApiSetHistoryEvent[]>([]);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  // Deleting the set raises a stacked confirm modal — the same weight as every
  // other irreversible step here, rather than an inline row you can hit twice.
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  // Stacked "you have unsaved changes" warning, raised by any attempt to leave
  // with staged edits (Close, ✕, Escape, the backdrop).
  const [confirmingDiscard, setConfirmingDiscard] = useState(false);
  // Filled slot whose "✕" was clicked — a confirm modal asks before removing
  // the person along with their slot. (Empty slots are removed right away.)
  const [slotToDelete, setSlotToDelete] = useState<ApiAssignment | null>(null);
  // Slack "message team" state. The button is shown to everyone (anyone on the
  // team can start the group chat); it's disabled until this org connects Slack.
  const [slackConfigured, setSlackConfigured] = useState(false);
  // The result of the last "Create Group" click, shown as a floating toast rather
  // than inline text — the outcome is transient, and a line of copy appearing
  // under the action bar shoved the whole modal body down.
  const [toast, setToast] = useState<ToastMessage | null>(null);
  // Flips the Slack button to a checkmark for a moment after a successful post,
  // so the confirmation lives on the control you clicked rather than as a line
  // of text that shifts the layout.
  const [slackDone, setSlackDone] = useState(false);
  const slackDoneTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  // Don't fire setState after the modal closes mid-timeout.
  useEffect(
    () => () => {
      if (slackDoneTimer.current) clearTimeout(slackDoneTimer.current);
    },
    []
  );

  // The worship leader's setlist, edited as local draft rows ({ title, key })
  // and saved as a whole list (PUT replaces). key "" = unspecified. Synced from
  // the set below so a save-refetch (or opening another set) reflows it.
  // Each row carries a stable `id` so dnd-kit can track it across reorders
  // (existing songs reuse their db id; new blank rows get a generated one). The
  // id is local-only — saves send just { title, key }.
  const [songDraft, setSongDraft] = useState<
    { id: string; title: string; key: string }[]
  >([]);

  // "Change Roles": the stacked modal for editing this set's team shape (how
  // many of each role it wants) plus the Require-MD flag. Null = closed;
  // opening seeds the draft from the set.
  const [rolesDraft, setRolesDraft] = useState<{
    capacities: Record<BandRole, number>;
    requiresMD: boolean;
  } | null>(null);

  // "Other teams": the stacked editor for which OTHER teams lend people to this
  // set. Null = closed. The org's teams are fetched lazily the first time an
  // admin opens it — most set views never need them.
  const [guestDraft, setGuestDraft] = useState<GuestTeamDraft[] | null>(null);
  const [orgTeams, setOrgTeams] = useState<ApiTeam[] | null>(null);

  // The notes box is a COMPOSER, not a field: it starts empty every time a set
  // opens, the way a message box does. What's already been written lives in the
  // notes log below it, so an empty box never means "the notes were lost".
  useEffect(() => {
    setNotesDraft("");
  }, [savedSet?.id]);

  // The saved setlist, as the comparable shape. Doubles as the songs editor's
  // reseed trigger and as one half of the unsaved-changes diff. Everything is
  // run through the same cleaning the server does (trim, drop blank titles,
  // normalize the key) so a row that can't be saved — a blank "+ Add song", a
  // key with no title — never reads as a pending change.
  const savedSongs = (savedSet?.songs ?? []).map((s) => ({
    title: s.title,
    key: s.key ?? "",
  }));
  const savedSongsKey = JSON.stringify(savedSongs);

  // Load the songs editor whenever a different set opens, or the saved setlist
  // changes under it (i.e. our own save landed). Keyed on the CONTENT, not the
  // songs array's identity, so an unrelated refetch can't reset a draft the
  // user is mid-typing.
  useEffect(() => {
    setSongDraft(
      (savedSet?.songs ?? []).map((s) => ({
        id: s.id,
        title: s.title,
        key: s.key ?? "",
      }))
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [savedSet?.id, savedSongsKey]);

  // The setlist as it stands in the editor, cleaned the same way — this is what
  // gets saved and what the diff compares against `savedSongs`.
  const draftSongs = songDraft
    .map((r) => ({
      title: r.title.trim().slice(0, MAX_SONG_TITLE_LENGTH),
      key: normalizeSongKey(r.key) ?? "",
    }))
    .filter((r) => r.title !== "");
  const songsChanged = JSON.stringify(draftSongs) !== savedSongsKey;

  // Reset every staged edit + the confirmations and Slack feedback whenever a
  // different set opens (or the modal closes) — a toast about set A shouldn't
  // outlive it, and neither should a half-made edit to it.
  useEffect(() => {
    setDraft(null);
    setConfirmingDiscard(false);
    setConfirmingDelete(false);
    setSlotToDelete(null);
    setRolesDraft(null);
    setGuestDraft(null);
    setToast(null);
  }, [savedSet?.id]);

  // The notes log, reloaded whenever a different set opens and again right
  // after a note is sent. Asking the endpoint for NOTES_CHANGED alone keeps a
  // busy set's whole roster history off the wire.
  const refetchNotesHistory = (id: string) => {
    setHistoryLoading(true);
    fetch(`/api/sets/${id}/history?types=NOTES_CHANGED`)
      .then((r) => (r.ok ? r.json() : []))
      .then((d) => setNotesHistory(Array.isArray(d) ? d : []))
      .catch(() => setNotesHistory([]))
      .finally(() => setHistoryLoading(false));
  };

  const openSetId = savedSet?.id;
  useEffect(() => {
    // Blank the previous set's entries so one set's notes can never flash under
    // another's textarea while the new list is in flight.
    setNotesHistory([]);
    if (!openSetId) return;
    refetchNotesHistory(openSetId);
    // Deps are the set id alone. refetchNotesHistory is redefined every render,
    // so listing it (as the rule wants) would re-fetch the log on every
    // keystroke in the composer above it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [openSetId]);

  // The org's teams, for the guest-team picker. Fetched once the editor is
  // first opened (not on every calendar load) and only for the set's own org,
  // so another tenant's teams can never be offered as guests.
  useEffect(() => {
    if (!guestDraft || orgTeams || !set?.org?.id) return;
    let cancelled = false;
    fetchJsonArray<ApiTeam>(`/api/teams?orgId=${set.org.id}`)
      .then((teams) => !cancelled && setOrgTeams(teams))
      .catch(() => !cancelled && setOrgTeams([]));
    return () => {
      cancelled = true;
    };
  }, [guestDraft, orgTeams, set?.org?.id]);

  // The AI's look over an Auto schedule here (runAi, below). Dropped when
  // another set opens: its answer was about this one.
  const aiReady = useAiReady(isAdmin ? set?.org?.id : null);
  const [aiWorking, setAiWorking] = useState(false);
  const [aiReport, setAiReport] = useState<AiReport | null>(null);
  const [aiNotice, setAiNotice] = useState("");
  const aiAbort = useRef<AbortController | null>(null);
  useEffect(() => {
    setAiReport(null);
    setAiNotice("");
    return () => {
      aiAbort.current?.abort();
      setAiWorking(false);
    };
  }, [openSetId]);
  const skipAi = useCallback(() => {
    aiAbort.current?.abort();
    setAiWorking(false);
    setAiNotice("AI was skipped. These picks use your other rules only.");
  }, []);

  // The org's scheduling rules plus what "Auto schedule" needs to obey them for
  // THIS set (the sets around it, a month of bookings either side). Admins
  // only, fetched once per opened set; until it lands — or if it can't be read
  // — the fill is plain rotation, exactly as before rules existed.
  const [ruleData, setRuleData] = useState<{
    rules: SchedulingRule[];
    fixedSets: FixedSet[];
    periodBookings: ExistingAssignment[];
  } | null>(null);
  const ruleOrgId = set?.org?.id ?? "";
  useEffect(() => {
    setRuleData(null);
    if (!isAdmin || !openSetId || !ruleOrgId) return;
    let cancelled = false;
    fetch(`/api/orgs/${ruleOrgId}/rules?forSet=${encodeURIComponent(openSetId)}`)
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (cancelled || !d) return;
        setRuleData({
          rules: d.rules ?? [],
          fixedSets: (d.fixedSets ?? []).map((f: FixedSet & { startsAt: string }) => ({
            ...f,
            startsAt: new Date(f.startsAt),
          })),
          periodBookings: (d.periodBookings ?? []).map(
            (b: { userId: string; startsAt: string; teamId?: string | null }) => ({
              userId: b.userId,
              startsAt: new Date(b.startsAt),
              teamId: b.teamId ?? null,
            })
          ),
        });
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [isAdmin, openSetId, ruleOrgId]);

  // Is the Slack bot configured for this org? Drives whether the "Create Group"
  // button is enabled (it's shown to everyone regardless).
  // Only fetch while a set is actually open — this modal is always mounted (with
  // set=null) on the calendar page, so gating on `set` avoids a wasted request
  // (and a doubled one under React's dev Strict Mode) on every calendar load.
  // Keyed on the ORG ID, not the set object: with edits staged, `set` is a new
  // object on every keystroke, and depending on it re-asked Slack whether it was
  // configured for every character typed into the notes box.
  const slackStatusOrgId = set?.org?.id ?? "";
  useEffect(() => {
    if (!set) return;
    let cancelled = false;
    // Per-org: the "Create Group" button only works if the set's OWN org has
    // connected Slack, so ask about that org specifically.
    fetchSlackStatus(slackStatusOrgId).then(
      (s) => !cancelled && setSlackConfigured(s.enabled)
    );
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [slackStatusOrgId]);

  // Flatten every user's unavailability into scheduler rules once, so the
  // dropdowns can flag who can't serve at this set's time. (Hook stays above
  // the early return so hook order is stable.)
  const rules = useMemo(() => availabilityRules(users), [users]);

  // ── The ×n load count ──────────────────────────────────────────────────
  // How busy each person already is, which orders the assignment dropdowns
  // least-scheduled-first and feeds the in-browser auto fill. ALWAYS the
  // calendar month this set falls in: one set is one month's problem, and a
  // picker offering "past 3 months" or "±2 weeks" here was 176px of control
  // for a question nobody asked of a single set — on a phone it took the whole
  // action bar by itself. The review workspace keeps its picker, because a
  // plan spans months and no single month describes it.
  //
  // Counted server-side rather than from whatever the calendar happened to
  // fetch, and the same endpoint and vocabulary as that panel
  // (lib/loadMetrics.ts).
  //
  // (All of this sits above the early return to keep hook order stable.)
  const metricKey = metricToParam(SET_LOAD_METRIC);
  // The month in words, for the (i) and for the ×N badge's own title.
  const serveMonth = serveMonthLabel(set?.startsAt ?? new Date());
  // Tallies keyed by SET + month. The set has to be part of the key because
  // the month is THAT set's, so another set's numbers aren't reusable.
  //
  // Keying beats clearing on a set change: this modal stays mounted between
  // sets, and a clear-on-open effect could only empty the cache in a LATER
  // render than the fetch effect reads it in — so opening a second set found a
  // stale hit, skipped its fetch, and then had the hit cleared out from under
  // it, leaving the ×n badges blank until the admin re-picked the window.
  const [loadCache, setLoadCache] = useState<
    Record<string, Record<string, number>>
  >({});

  const setStartsAt = set?.startsAt;
  const loadOrgId = set?.org?.id;
  // One cache entry per (set, window) pair — see loadCache above.
  const loadCacheKey = `${savedSet?.id ?? ""}:${metricKey}`;
  useEffect(() => {
    // Only admins see the ×n at all, and the endpoint is admin-only.
    if (!isAdmin || !loadOrgId || !setStartsAt || loadCache[loadCacheKey]) return;
    let cancelled = false;
    const params = new URLSearchParams({
      metric: metricKey,
      // The date the neighbourhood windows centre on: THIS set's, not today's.
      ref: setStartsAt,
    });
    fetch(`/api/admin/team-load?${params}`, { headers: orgHeaders(loadOrgId) })
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error("failed"))))
      .then((d) => {
        if (!cancelled) {
          setLoadCache((prev) => ({ ...prev, [loadCacheKey]: d.counts ?? {} }));
        }
      })
      // A failed window just means no ×n — the dropdowns still work, they're
      // only ordered by availability and name instead.
      .catch(() => {
        if (!cancelled) setLoadCache((prev) => ({ ...prev, [loadCacheKey]: {} }));
      });
    return () => {
      cancelled = true;
    };
    // loadCache is read above but deliberately not a dep: it's the "have we
    // already got this window?" guard, and listing it would re-run this effect
    // on every write to the cache — including its own.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isAdmin, loadOrgId, setStartsAt, loadCacheKey]);

  // Undefined until the window lands — buildPlayerOptions then leaves the ×n
  // off entirely rather than showing one window's numbers under another's name.
  const windowCounts = loadCache[loadCacheKey];
  const serveCounts = useMemo<Map<string, number> | undefined>(
    () => (windowCounts ? new Map(Object.entries(windowCounts)) : undefined),
    [windowCounts]
  );

  // Song-reorder sensors: a pointer sensor (mouse + touch) with a small
  // activation distance so focusing a row's handle doesn't start a drag, plus a
  // keyboard sensor for accessibility. Kept above the early return so hook
  // order stays stable.
  const songSensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 5 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates })
  );

  // What the assistant may see and do here. The edits not saved yet are worked
  // out below, past this return, so they are read through a ref.
  const stagedWords = useRef<string[]>([]);
  useSetScreen(set, stagedWords, onClose);

  if (!set) return null;
  // Narrowed copy of the id for closures (nested functions below don't
  // retain TS's null-check narrowing of the `set` prop itself).
  const currentSetId = set.id;

  // The set's own team shape (falls back to the global default per role).
  // This set's roles come from ITS TEAM's catalog — two teams can offer
  // entirely different ones. A team-less set falls back to the built-ins.
  const catalog = set.team?.roles?.length ? set.team.roles : DEFAULT_TEAM_ROLES;
  const rosterRoles = slottedRoles(catalog);
  // The roster above is the OWNING team's. Seats borrowed from a guest team
  // are rendered in their own blocks lower down and must not be counted here —
  // a visiting choir doesn't fill this team's own choir slots.
  const ownAssignments = set.assignments.filter((a) => !a.guestTeamId);
  // How many distinct people are on the SAVED set — what the delete confirm
  // warns about. Staged edits don't count: deleting throws them away anyway.
  const savedAssignedCount = new Set(
    (savedSet ?? set).assignments.map((a) => a.user.id)
  ).size;
  const capacities = resolveTeamCapacities(catalog, set.slotCapacities);
  // How a rule's ids read as words, for the "held by a rule" tooltip. A rule
  // naming a recurring set or another set falls back to the generic wording
  // RuleNames allows — the sentence still reads.
  const ruleNames: RuleNames = {
    team: (id) => (id === (set.teamId ?? set.team?.id) ? set.team?.name ?? "this team" : "another team"),
    user: (id) => users.find((u) => u.id === id)?.name ?? "someone",
    role: (key) => roleLabel(key, catalog),
    template: () => "a recurring set",
    set: () => "another set",
  };
  // What to call a role here — this team's own label, with the built-in name
  // (then a humanized key) as the fallback for a role it has since dropped.
  const labelFor = (role: string) => roleLabel(role, catalog);
  // How many people already stand in each role. The "Change Roles" editor
  // floors each count here, so shrinking the shape can never orphan someone.
  const assignedByRole = Object.fromEntries(
    rosterRoles.map((role) => [
      role.key,
      ownAssignments.filter((a) => a.role === role.key).length,
    ])
  ) as Record<BandRole, number>;

  // MD picker data. Eligible = an assignee who is an MD, plays an MD-capable
  // role (keys/electric/bass), and isn't the worship leader (see lib/md.ts).
  const mdAssignments = set.assignments.map(mdSeat);
  // MD is a catalog role now, so a team can simply not have one — and then no
  // MD surface appears on its sets at all: no picker, no "* (MD)" marker, no
  // warning, and no "Require MD" in Change Roles. A leftover requiresMD flag on
  // such a set is ignored rather than acted on.
  const supportsMD = teamSupportsMD(catalog);
  const eligibleMdIds = new Set(eligibleMDIds(mdAssignments));
  // The chosen MD, but only if still valid for the current roster (a stale id
  // — e.g. after their slot was removed — reads as "no MD").
  const mdUserId =
    supportsMD && isValidMD(set.mdUserId, mdAssignments) ? set.mdUserId : null;
  // A required-MD set is "unclosed" until one is chosen.
  const missingMD = supportsMD && set.requiresMD && !mdUserId;
  // Distinct assignees, for the MD dropdown (a person with several slots once).
  const distinctAssignees = Array.from(
    new Map(set.assignments.map((a) => [a.user.id, a.user])).values()
  );
  // Everyone the MD line might have to name. That's the assignees plus anyone
  // still owed a seat that's mid-handoff: they stay the MD until an admin
  // approves the handoff, but the roster already shows the taker in their place.
  const mdNameById = new Map<string, string>([
    ...set.assignments.map((a) => [a.user.id, a.user.name] as const),
    ...set.assignments.flatMap((a) =>
      a.pendingFromUser
        ? [[a.pendingFromUser.id, a.pendingFromUser.name] as const]
        : []
    ),
  ]);

  // This set as the scheduler sees it, for availability checks.
  const calcSet = {
    id: set.id,
    startsAt: new Date(set.startsAt),
    durationMinutes: set.durationMinutes,
  };

  // How the person already in a seat should read in that seat's open list.
  // buildPlayerOptions excludes them from the candidates (they're already
  // here), so PlayerSelect draws their row from this instead — without it the
  // current pick is the only name in the list with no "unavailable" pill.
  // The ×n counts this set too (the window includes it), so the person in the
  // seat reads on the same scale as the candidates under them rather than
  // looking like they serve less. While the window is still loading there's no
  // count to show, exactly as for the candidates.
  const selectedFlags = (userId: string, teamId: string | null | undefined) => ({
    available: isUserAvailable(userId, calcSet, rules),
    inactive: !isActiveForSet(users.find((u) => u.id === userId) ?? { id: userId }, teamId),
    ...(serveCounts ? { count: serveCounts.get(userId) ?? 0 } : {}),
  });

  const isSetWorshipLeader =
    !!currentUserId &&
    set.assignments.some(
      (a) => a.role === "WORSHIP_LEADER" && a.user.id === currentUserId
    );
  const canEditNotes = isAdmin || isSetWorshipLeader;
  const canEditTeam = isAdmin;
  // The setlist may be managed by an org admin OR anyone assigned to the set
  // (any band member can help build the setlist).
  const isSetMember =
    !!currentUserId && set.assignments.some((a) => a.user.id === currentUserId);
  const canEditSongs = isAdmin || isSetMember;
  // Starting the set's group chat is for the people it's about: an org admin,
  // or someone actually playing on it. It was open to any org member, which
  // meant anyone browsing the calendar could create a private channel, invite
  // a roster they're not part of, and post into it.
  const canMessageTeam = isAdmin || isSetMember;
  // Anyone with any editable surface gets the Close/Save footer; a pure
  // viewer gets a plain Close, since there's nothing here for them to stage.
  const canEditAnything = canEditNotes || canEditTeam || canEditSongs;

  // Options for a role's dropdown. We offer this set's team members who play
  // THIS role (per their Team-tab instruments) and aren't already filling it
  // here (a person may hold several roles on one set, so we only exclude the
  // role they already fill). Each is flagged with whether they're free at this
  // set's time, whether they're active on this team, and how many times they're
  // scheduled nearby; the list sorts available-and-active first, then
  // least-scheduled-first, so unavailable/inactive people sink to the bottom
  // (but stay selectable — an admin can override).
  // The set's worship leader(s) can't double as MD, so they never get the
  // "MD" hint even in an MD-capable role's dropdown.
  const worshipLeaderIds = new Set(
    set.assignments
      .filter((a) => a.role === "WORSHIP_LEADER")
      .map((a) => a.user.id)
  );
  const eligibleFor = (role: Instrument): PlayerOption[] => {
    // In an MD-capable role, mark the musical directors — picking them here
    // makes them an eligible MD for the set.
    const roleAllowsMD = (MD_ROLES as Instrument[]).includes(role);
    return buildPlayerOptions({
      users,
      role,
      teamId: set.teamId ?? set.team?.id,
      set: calcSet,
      rules,
      // Whoever already fills this exact role here (a person may hold several
      // roles on one set, so only this role's occupants are excluded).
      exclude: new Set(
        ownAssignments.filter((a) => a.role === role).map((a) => a.user.id)
      ),
      serveCounts,
      isMDHere: (u) =>
        roleAllowsMD &&
        !!users.find((x) => x.id === u.id)?.isMD &&
        !worshipLeaderIds.has(u.id),
    });
  };

  // Options for ONE borrowed seat. Same availability/load logic as the roster
  // above, but drawn from the GUEST team's members rather than this set's own —
  // that's the whole point of a guest team.
  //
  // Anyone already on the set in any seat is excluded, not just sunk: a person
  // playing keys for the host team can't also stand in the visiting choir, and
  // offering them would only invite a double-booking. (Contrast the roster's
  // own dropdowns, where an unavailable person stays pickable so an admin can
  // deliberately override.)
  const guestOptionsFor = (
    guest: ApiSetGuestTeam,
    role: Instrument
  ): PlayerOption[] =>
    buildPlayerOptions({
      users,
      role,
      teamId: guest.teamId,
      set: calcSet,
      rules,
      exclude: new Set(set.assignments.map((a) => a.user.id)),
      serveCounts,
    });

  // ── Staged edits ───────────────────────────────────────────────────────
  // Every control below writes to the working copy instead of the server. The
  // first edit of a session forks `savedSet`; from then on it's the draft that
  // gets patched, and the render sees the change immediately because `set`
  // points at it.
  const patchDraft = (next: (s: ApiSet) => ApiSet) =>
    setDraft((d) => next(d ?? set));
  const patchAssignments = (next: (rows: ApiAssignment[]) => ApiAssignment[]) =>
    patchDraft((s) => ({ ...s, assignments: next(s.assignments) }));

  // Swap the person in a seat. The seat KEEPS ITS ID, so a saved one is later
  // updated in place (its history and swap state follow the seat, not the
  // person), and it drops back to PENDING — the new person hasn't confirmed.
  const reassign = (assignmentId: string, userId: string) => {
    const user = users.find((u) => u.id === userId);
    if (!user) return;
    patchAssignments((rows) =>
      rows.map((a) =>
        a.id === assignmentId
          ? {
              ...a,
              status: "PENDING" as const,
              user: { id: user.id, name: user.name, isMD: user.isMD },
            }
          : a
      )
    );
  };

  const removeAssignment = (assignmentId: string) =>
    patchAssignments((rows) => rows.filter((a) => a.id !== assignmentId));

  // `guestTeamId` marks the new seat as borrowed from that guest row; omitting
  // it (the roster's own dropdowns) creates an ordinary owning-team seat.
  const addAssignment = (
    role: Instrument,
    userId: string,
    guestTeamId?: string
  ) => {
    const user = users.find((u) => u.id === userId);
    if (!user) return;
    patchAssignments((rows) => [
      ...rows,
      {
        // A local id until it's saved — that's what tells the save an INSERT
        // from an UPDATE (lib/setDraft.ts).
        id: newLocalId(),
        role,
        status: "PENDING" as const,
        user: { id: user.id, name: user.name, isMD: user.isMD },
        guestTeamId: guestTeamId ?? null,
      },
    ]);
  };

  // Remove ONE slot of a role from this set (capacity − 1). For a filled slot
  // pass its assignmentId — the person comes out of the seat with it.
  const deleteSlot = (role: Instrument, assignmentId?: string) => {
    setSlotToDelete(null);
    patchDraft((s) => {
      // Materialize the shape before editing it: a set with no override is
      // still following its team's defaults, and lowering one role has to
      // pin the rest rather than silently re-inherit them later.
      const shape = resolveTeamCapacities(catalog, s.slotCapacities);
      return {
        ...s,
        slotCapacities: {
          ...shape,
          [role]: Math.max(0, (shape[role] ?? 0) - 1),
        },
        assignments: assignmentId
          ? s.assignments.filter((a) => a.id !== assignmentId)
          : s.assignments,
      };
    });
  };

  // The pool every fill draws from: everyone, with the roles they play on each
  // team — minus the teams they're paused on, the same rule the server's
  // callers apply (lib/roster.ts).
  const schedulerPool = () =>
    users.map((u) => ({
      id: u.id,
      isMD: u.isMD,
      rolesByTeam: schedulableRolesByTeam(
        u.teams.map((t) => ({ teamId: t.id, roles: t.roles, active: t.active }))
      ),
    }));

  // Roles whose open slot a REQUIRED scheduling rule is holding — the same
  // check the review workspace marks "!" with, so "Auto schedule" leaving a
  // seat empty reads the same way in both places. Empty (and free) unless the
  // org actually has a required rule; see lib/stagedPlan.ts ruleHeldRoles.
  const heldByRule =
    (ruleData?.rules ?? []).some((r) => r.enabled && r.tier === "REQUIRED")
      ? ruleHeldRoles(
          {
            startsAt: set.startsAt,
            label: set.label ?? null,
            durationMinutes: set.durationMinutes,
            requiresMD: set.requiresMD,
            mdUserId,
            slotCapacities: set.slotCapacities ?? null,
            existing: true,
            setId: set.id,
            teamId: set.teamId ?? set.team?.id ?? null,
            templateId:
              ruleData?.fixedSets.find((f) => f.setId === set.id)?.templateId ?? null,
            assignments: ownAssignments.map((a) => ({
              userId: a.user.id,
              role: a.role,
            })),
          },
          schedulerPool(),
          rules,
          catalog,
          {
            schedulingRules: ruleData?.rules ?? [],
            fixedSets: ruleData?.fixedSets ?? [],
            periodBookings: ruleData?.periodBookings ?? [],
          }
        )
      : EMPTY_HELD;

  // Fill this set's OWN empty slots, keeping everyone already assigned in place
  // (their seats are constraints the fill works around). Never removes or moves
  // anyone, so there's nothing to confirm.
  //
  // Runs the SAME pure algorithm the server does (lib/scheduler.ts) rather than
  // calling an endpoint, because a staged roster has nothing on the server to
  // fill yet — and being pure, it's instant, so there's nothing to spin on.
  const autoScheduleOwnRoster = () => {
    const proposals = buildSchedule(
      [
        {
          ...calcSet,
          teamId: set.teamId ?? set.team?.id ?? null,
          roles: catalog,
          capacities,
          requiresMD: set.requiresMD,
          // This set's own row from the rule context names its recurring set
          // (recognised server-side, the way the generator would).
          setId: set.id,
          templateId:
            ruleData?.fixedSets.find((f) => f.setId === set.id)?.templateId ?? null,
          preAssigned: ownAssignments.map((a) => ({
            userId: a.user.id,
            role: a.role,
            isMD: a.user.isMD,
          })),
        },
      ],
      schedulerPool(),
      rules,
      // How often each person serves in the selected window — the same signal
      // the dropdowns sort by, so the fill and the manual picks agree on who's
      // fresh. Empty until that window lands, which only costs the fill its
      // balancing tiebreak.
      new Map(serveCounts ?? []),
      [],
      new Map(),
      {
        schedulingRules: ruleData?.rules ?? [],
        fixedSets: ruleData?.fixedSets ?? [],
        periodBookings: ruleData?.periodBookings ?? [],
      }
    );
    if (proposals.length === 0) return;

    const seats = proposals.flatMap((p) => {
      const user = users.find((u) => u.id === p.userId);
      if (!user) return [];
      return [
        {
          id: newLocalId(),
          role: p.role,
          status: "PENDING" as const,
          user: { id: user.id, name: user.name, isMD: user.isMD },
          guestTeamId: null,
        },
      ];
    });

    // One update for the whole fill, so the MD can be derived from the roster
    // it produces. Designating one here is what the server's autofill route
    // used to do: the fill may have just seated the only person eligible to
    // lead, and without this a required-MD set still reads as unled. A valid
    // hand-picked MD is left exactly as it is.
    patchDraft((current) => {
      const assignments = [...current.assignments, ...seats];
      const roster = assignments.map(mdSeat);
      const needsNewMD =
        supportsMD && current.requiresMD && !isValidMD(current.mdUserId, roster);
      return {
        ...current,
        assignments,
        mdUserId: needsNewMD ? defaultMDId(roster) : current.mdUserId,
      };
    });
    if (aiReady) void runAi(seats);
  };

  // Let the AI look over the seats a fill just proposed (never the people who
  // were already here). They are on screen already, so they're what stays if
  // it's skipped or can't answer.
  const runAi = async (proposed: ApiSet["assignments"]) => {
    const orgId = set.org?.id;
    if (!orgId) return;
    const abort = new AbortController();
    aiAbort.current = abort;
    setAiReport(null);
    setAiNotice("");
    setAiWorking(true);
    try {
      const { edits, report } = await requestAiSchedule(
        orgId,
        [
          {
            key: set.id,
            setId: set.id,
            startsAt: calcSet.startsAt.toISOString(),
            durationMinutes: calcSet.durationMinutes,
            label: set.label,
            teamId: set.teamId ?? set.team?.id ?? null,
            templateId:
              ruleData?.fixedSets.find((f) => f.setId === set.id)?.templateId ?? null,
            requiresMD: set.requiresMD,
            slotCapacities: capacities,
            seats: [
              ...ownAssignments.map((a) => ({ userId: a.user.id, role: a.role, locked: true })),
              ...proposed.map((a) => ({ userId: a.user.id, role: a.role })),
            ],
            guestSeats: set.assignments
              .filter((a) => a.guestTeamId)
              .map((a) => ({ userId: a.user.id, role: a.role })),
            editable: true,
          },
        ],
        abort.signal
      );
      if (abort.signal.aborted) return;
      patchDraft((current) => {
        const fresh = new Set(proposed.map((a) => a.id));
        const assignments = [...current.assignments];
        for (const e of edits) {
          const at = assignments.findIndex(
            (a) => fresh.has(a.id) && a.user.id === e.outUserId && a.role === e.role
          );
          if (e.inUserId === null) {
            if (at >= 0) assignments.splice(at, 1);
            continue;
          }
          const user = users.find((u) => u.id === e.inUserId);
          if (!user) continue;
          const seat = {
            id: newLocalId(),
            role: e.role,
            status: "PENDING" as const,
            user: { id: user.id, name: user.name, isMD: user.isMD },
            guestTeamId: null,
          };
          fresh.add(seat.id);
          if (at >= 0) assignments[at] = seat;
          else assignments.push(seat);
        }
        const roster = assignments.map(mdSeat);
        const needsNewMD =
          supportsMD && current.requiresMD && !isValidMD(current.mdUserId, roster);
        return {
          ...current,
          assignments,
          mdUserId: needsNewMD ? defaultMDId(roster) : current.mdUserId,
        };
      });
      setAiReport(report);
    } catch (err) {
      if (abort.signal.aborted) return;
      setAiNotice(
        `${err instanceof Error ? err.message : "AI couldn't be reached."} These picks use your other rules only.`
      );
    } finally {
      if (aiAbort.current === abort) setAiWorking(false);
    }
  };

  // Fill ONE borrowed team's empty seats, and only those — each guest block has
  // its own button, and neither touches the other's people. Each of that team's
  // roles draws from its own pool, minus anyone already on this set in any seat.
  const autoScheduleGuest = (guestTeamId: string) => {
    const guest = (set.guestTeams ?? []).find((g) => g.id === guestTeamId);
    if (!guest) return;
    // Grows as we go, so one person can't be seated twice across the roles in
    // a single pass.
    const onSet = new Set(set.assignments.map((a) => a.user.id));

    for (const spec of guest.roles) {
      const seated = set.assignments.filter(
        (a) => a.guestTeamId === guest.id && a.role === spec.role
      ).length;
      const free = availableGuestMembers(
        calcSet,
        spec.role,
        guest.teamId,
        schedulerPool(),
        rules,
        onSet,
        serveCounts
      );
      // An unbounded role seats everyone free; a counted one fills its gap.
      const picks = isUnbounded(spec)
        ? free
        : free.slice(0, Math.max(0, (spec.count ?? 0) - seated));
      for (const userId of picks) {
        addAssignment(spec.role, userId, guest.id);
        onSet.add(userId);
      }
    }
  };

  // Drag-and-drop reorder (dnd-kit): apply the move on drop. The new order is
  // staged like every other setlist edit.
  const handleSongDragEnd = (event: DragEndEvent) => {
    const { active, over } = event;
    if (!over || active.id === over.id) return;
    setSongDraft((rows) => {
      const from = rows.findIndex((r) => r.id === active.id);
      const to = rows.findIndex((r) => r.id === over.id);
      if (from < 0 || to < 0) return rows;
      return arrayMove(rows, from, to);
    });
  };

  // Flip this set's private flag (admin only). Private = hidden from everyone
  // except org admins and the people assigned to it.
  const togglePrivate = (isPrivate: boolean) =>
    patchDraft((s) => ({ ...s, isPrivate }));

  // Take the "Change Roles" draft (this set's shape + the Require-MD flag).
  const saveRoles = () => {
    const rd = rolesDraft;
    setRolesDraft(null);
    if (!rd) return;
    // A shape that matches the team's default is stored as null (no override),
    // so the set keeps tracking that default if it ever changes.
    const isDefault =
      JSON.stringify(rd.capacities) ===
      JSON.stringify(resolveTeamCapacities(catalog, null));
    patchDraft((s) => ({
      ...s,
      slotCapacities: isDefault ? null : rd.capacities,
      requiresMD: rd.requiresMD,
    }));
  };

  // The current guest config as the editor's draft shape.
  const guestDraftFromSet = (): GuestTeamDraft[] =>
    (set.guestTeams ?? []).map((g) => ({ teamId: g.teamId, roles: g.roles }));

  // How many people already sit in one borrowed seat — the editor floors each
  // count here so shrinking a guest role can't orphan someone.
  const seatedInGuestRole = (teamId: string, role: string) => {
    const guest = (set.guestTeams ?? []).find((g) => g.teamId === teamId);
    if (!guest) return 0;
    return set.assignments.filter(
      (a) => a.guestTeamId === guest.id && a.role === role
    ).length;
  };

  // Take the guest-team editor's list. A row that's already on the set keeps
  // its id (so the seats standing in it stay attached); a newly borrowed team
  // gets a local one, which the save swaps for the server's.
  const saveGuestTeams = (next: GuestTeamDraft[]) => {
    setGuestDraft(null);
    patchDraft((s) => {
      const existing = s.guestTeams ?? [];
      const rows = next.map((row) => {
        const was = existing.find((g) => g.teamId === row.teamId);
        if (was) return { ...was, roles: row.roles };
        const team = (orgTeams ?? []).find((t) => t.id === row.teamId);
        return {
          id: newLocalId(),
          teamId: row.teamId,
          roles: row.roles,
          team: team ?? ({ id: row.teamId, name: "Team" } as ApiTeam),
        };
      });
      const keptIds = new Set(rows.map((g) => g.id));
      return {
        ...s,
        guestTeams: rows,
        // A team that's no longer lending takes its borrowed seats with it.
        assignments: s.assignments.filter(
          (a) => !a.guestTeamId || keptIds.has(a.guestTeamId)
        ),
      };
    });
  };

  // Set (or clear, with "") this set's designated MD.
  const setMD = (userId: string) =>
    patchDraft((s) => ({ ...s, mdUserId: userId || null }));

  // Set (or turn off, with null) when this set's private Slack channel is auto-
  // created ahead of time (admin only). The daily cron makes it once inside the
  // window; the manual "Create Group" button still works regardless.
  const setGroupChatLead = (value: number | null) =>
    patchDraft((s) => ({ ...s, groupChatLeadDays: value }));

  // Open a Slack group DM among this set's assigned team and post an intro.
  // Deliberately NOT staged — a message can't be un-sent, so it acts on what's
  // actually saved. (The Save-first guard lives on the button.)
  const messageTeamOnSlack = async () => {
    setBusy(true);
    setToast(null);
    try {
      const res = await fetch(`/api/sets/${set.id}/slack-group`, {
        method: "POST",
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setToast({
          text: data.error ?? "Could not message the team.",
          tone: "error",
        });
        return;
      }
      // One toast per click, plus the tick on the button itself. The caveat —
      // the chat went out but its Spotify playlist didn't — rides along in the
      // same message rather than as a second piece of feedback.
      setToast(
        data.playlistNote
          ? {
              text: `Team messaged on Slack. No Spotify playlist: ${data.playlistNote}`,
              tone: "info",
            }
          : { text: "Team messaged on Slack.", tone: "success" }
      );
      setSlackDone(true);
      if (slackDoneTimer.current) clearTimeout(slackDoneTimer.current);
      slackDoneTimer.current = setTimeout(() => setSlackDone(false), 2500);
    } finally {
      setBusy(false);
    }
  };

  // ── What's staged, and saving it ───────────────────────────────────────
  // Both sides of the comparison flattened to the same shape, so one pure
  // function can say what changed (lib/setDraft.ts).
  const snapshot = (
    source: ApiSet,
    notes: string,
    songs: { title: string; key: string }[]
  ): SetSnapshot => ({
    assignments: source.assignments.map((a) => ({
      id: a.id,
      role: a.role,
      user: { id: a.user.id, name: a.user.name },
      guestTeamId: a.guestTeamId ?? null,
    })),
    notes,
    songs,
    capacities: resolveTeamCapacities(catalog, source.slotCapacities),
    requiresMD: source.requiresMD,
    isPrivate: source.isPrivate,
    mdUserId: source.mdUserId,
    groupChatLeadDays: source.groupChatLeadDays ?? null,
    guestTeams: (source.guestTeams ?? []).map((g) => ({
      teamId: g.teamId,
      teamName: g.team?.name ?? "another team",
      roles: g.roles,
    })),
  });

  // `savedSet` is non-null here (the guard above returned when it wasn't); the
  // ?? is only to say so to the type checker.
  const original = savedSet ?? set;
  const before = snapshot(original, original.notes ?? "", savedSongs);
  // The MD goes in validated: pulling someone's seat can leave a stale id, and
  // "cleared the MD" is exactly what the admin needs to see before saving.
  // Notes aren't staged: the composer sends them on its own (see sendNote), so
  // both sides of the diff read the server's copy and an unsent note never
  // counts as an unsaved change.
  const after = { ...snapshot(set, set.notes ?? "", draftSongs), mdUserId };
  const nameFor = (userId: string) =>
    users.find((u) => u.id === userId)?.name ??
    set.assignments.find((a) => a.user.id === userId)?.user.name ??
    "someone";
  // The unsaved-changes list — also how the modal knows it has any.
  const changes = describeSetChanges(before, after, labelFor, nameFor);
  const dirty = changes.length > 0;
  stagedWords.current = notesDraft.trim() ? [...changes, "a note not sent"] : changes;

  // Why the Slack button is off, or null when it's live. Worked out here
  // rather than as a ternary chain in the JSX, and ordered the way you'd fix
  // them: who you are, then the org's setup, then your own unsaved edits.
  const slackDisabledReason = !canMessageTeam
    ? "Only an admin or someone playing on this set can start the group chat."
    : !slackConfigured
      ? "Connect Slack for this organization to start a group chat."
      : dirty
        ? "Save your changes first — the group is made from the roster as saved."
        : null;

  // Save every staged change. Ordering is load-bearing:
  //   1. guest teams, because a seat borrowed from a team added in this
  //      session needs that team's REAL row id, which only exists after this;
  //   2. the set's own plain fields, all in one PATCH;
  //   3. the roster — every removal, swap and addition in ONE request, applied
  //      server-side as a single transaction (see the roster route). Removals
  //      no longer have to go first to keep a shrunk role from being briefly
  //      over-full: nothing observes the middle of a transaction;
  //   4. the MD, which the server validates against the FINAL roster;
  //   5. the setlist.
  const saveAll = async () => {
    setBusy(true);
    setToast(null);
    try {
      const ops = diffAssignments(before.assignments, after.assignments);
      // A failed call stops the save where it is and leaves the draft intact,
      // so a half-applied save doesn't quietly read as a finished one — the
      // admin sees what went wrong with their edits still on screen. The roster
      // step below is all-or-nothing on its own (one server transaction), so a
      // failure there changes no seats at all.
      const send = async (url: string, init?: RequestInit) => {
        const res = await fetch(url, init);
        if (!res.ok) {
          const data = await res.json().catch(() => ({}));
          throw new Error(data.error ?? "Could not save your changes.");
        }
        return res;
      };
      const patchSet = (body: Record<string, unknown>) =>
        send(`/api/sets/${currentSetId}`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
        });

      // teamId → the guest row id the server ended up with.
      const guestIdByTeam = new Map<string, string>();
      const guestsChanged =
        JSON.stringify(before.guestTeams.map((g) => [g.teamId, g.roles])) !==
        JSON.stringify(after.guestTeams.map((g) => [g.teamId, g.roles]));
      if (guestsChanged) {
        const res = await patchSet({
          guestTeams: after.guestTeams.map((g) => ({
            teamId: g.teamId,
            roles: g.roles,
          })),
        });
        const rows = await res.json().catch(() => []);
        if (Array.isArray(rows)) {
          for (const row of rows) guestIdByTeam.set(row.teamId, row.id);
        }
      }

      // Every plain column the admin touched, in ONE request — the route
      // applies them together (see app/api/sets/[id]/route.ts).
      const fields: Record<string, unknown> = {};
      if (JSON.stringify(before.capacities) !== JSON.stringify(after.capacities)) {
        fields.slotCapacities = set.slotCapacities;
      }
      if (before.requiresMD !== after.requiresMD) {
        fields.requiresMD = after.requiresMD;
      }
      if (before.isPrivate !== after.isPrivate) {
        fields.isPrivate = after.isPrivate;
      }
      if (before.groupChatLeadDays !== after.groupChatLeadDays) {
        fields.groupChatLeadDays = after.groupChatLeadDays;
      }
      if (Object.keys(fields).length > 0) await patchSet(fields);

      // A borrowed seat points at a guest ROW. If that row was only staged
      // locally, the guest PATCH above has just created it for real, so the
      // local id has to be swapped for the one the server assigned.
      const serverGuestId = (localId: string | null | undefined) => {
        if (!localId) return null;
        const row = (set.guestTeams ?? []).find((g) => g.id === localId);
        if (!row) return localId;
        return guestIdByTeam.get(row.teamId) ?? localId;
      };

      // The whole roster diff in one request. It used to be a call per seat,
      // which made an eight-slot auto-fill eight round trips — and eight
      // separate Slack messages for one click on Save.
      const rosterChanged =
        ops.removed.length > 0 ||
        ops.reassigned.length > 0 ||
        ops.added.length > 0;
      if (rosterChanged) {
        await send(`/api/admin/sets/${currentSetId}/roster`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            removed: ops.removed,
            reassigned: ops.reassigned,
            added: ops.added.map((a) => ({
              role: a.role,
              userId: a.userId,
              guestTeamId: serverGuestId(a.guestTeamId),
            })),
          }),
        });
      }

      if (before.mdUserId !== after.mdUserId) {
        await patchSet({ mdUserId: after.mdUserId });
      }
      if (songsChanged) {
        await send(`/api/sets/${currentSetId}/songs`, {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ songs: draftSongs }),
        });
      }

      await onChanged?.();
      // Back to following the server's copy — the refetched set IS the truth
      // now, and the drafts reseed from it if the modal is reopened.
      setDraft(null);
      // Saving is the end of the job, so it closes the modal. Only a SUCCESSFUL
      // save gets here: a failed call throws above and lands in the catch,
      // which keeps the modal (and the staged edits) on screen.
      onClose();
    } catch (err) {
      setToast({
        text: err instanceof Error ? err.message : "Could not save your changes.",
        tone: "error",
      });
    } finally {
      setBusy(false);
    }
  };

  // Leaving with staged edits asks first, listing exactly what would be lost.
  // Every exit funnels through here: Close, the ✕, Escape and the backdrop.
  const attemptClose = () => {
    if (dirty) setConfirmingDiscard(true);
    else onClose();
  };
  const discardAndClose = () => {
    setConfirmingDiscard(false);
    setDraft(null);
    onClose();
  };

  // Post the note in the composer. IMMEDIATE, like the Slack message and unlike
  // every staged edit here: the box is a "send this" control, so the arrow
  // sends it rather than parking it in the draft. The set's notes column holds
  // the latest note; the log under the box keeps the earlier ones.
  const noteReady = notesDraft.trim().length > 0 && !busy;
  const sendNote = async () => {
    if (!noteReady) return;
    const text = notesDraft.trim();
    // The line the server will log, worked out here from the SAME pure helper
    // it uses (lib/setNotes.ts) so the optimistic entry below reads identically.
    const summary = describeNotesChange(set.notes, text);
    setBusy(true);
    setToast(null);
    try {
      const res = await fetch(`/api/sets/${currentSetId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ notes: text }),
      });
      if (!res.ok) {
        // Say what the server said — "Set not found" (a set deleted, or a page
        // left open across a dev reseed) is a very different problem from a
        // permission one, and a generic message hides both.
        const data = await res.json().catch(() => ({}));
        throw new Error(data.error ?? "Could not send that note.");
      }
      setNotesDraft(""); // sent — the box empties for the next one
      // Show it in the log AT ONCE, without waiting on either round trip: a
      // stand-in row goes in now, and the refetch below swaps in the server's
      // real one (same text, real id and timestamp) when it lands.
      if (summary) {
        setNotesHistory((prev) => [
          {
            id: `pending-${Date.now()}`,
            type: "NOTES_CHANGED",
            role: null,
            detail: summary,
            actor: currentUserId
              ? { id: currentUserId, name: nameFor(currentUserId) }
              : null,
            targetUser: null,
            previousUser: null,
            createdAt: new Date().toISOString(),
          },
          ...prev,
        ]);
      }
      // Not awaited: the log is already right, and the calendar behind the
      // modal can catch up in its own time.
      refetchNotesHistory(currentSetId);
      await onChanged?.();
    } catch (err) {
      setToast({
        text: err instanceof Error ? err.message : "Could not send that note.",
        tone: "error",
      });
    } finally {
      setBusy(false);
    }
  };

  // Delete the whole set (assignments cascade). Closes the modal afterwards.
  const deleteSet = async () => {
    setBusy(true);
    try {
      await fetch(`/api/sets/${set.id}`, { method: "DELETE" });
      await onChanged?.();
      onClose();
    } finally {
      setBusy(false);
    }
  };

  return (
    // While a confirm is stacked on top, Escape/overlay on the outer modal only
    // dismiss that confirm (both modals listen for Escape). Otherwise closing
    // goes through the unsaved-changes guard.
    <Modal
      open
      size="xl"
      onClose={
        slotToDelete
          ? () => setSlotToDelete(null)
          : confirmingDelete
            ? () => setConfirmingDelete(false)
            : confirmingDiscard
              ? () => setConfirmingDiscard(false)
              : attemptClose
      }
      title={set.label ?? "Worship Set"}
      titleAccessory={
        /* On the title line: the set's org (matters in "All orgs" views), its
           team, and — for a private set — a bare lock icon. Sits right of the
           title rather than down on the date line. */
        (set.org || set.team || set.isPrivate) && (
          <span className="flex items-center gap-2">
            {set.org && (
              <span className="inline-flex items-center rounded-full bg-indigo-50 px-2 py-0.5 text-xs font-medium text-indigo-700 dark:bg-indigo-900/40 dark:text-indigo-300">
                {set.org.name}
              </span>
            )}
            {set.team && (
              <span className="inline-flex items-center rounded-full bg-gray-100 px-2 py-0.5 text-xs font-medium text-gray-600 dark:bg-gray-700 dark:text-gray-300">
                {set.team.name}
              </span>
            )}
            {/* Private = only admins + assigned people ever see this modal. */}
            {set.isPrivate && (
              <span
                title="Private"
                aria-label="Private"
                className="inline-flex items-center rounded-full bg-amber-100 px-2 py-0.5 text-xs leading-none text-amber-800 dark:bg-amber-900/40 dark:text-amber-300"
              >
                <LockIcon className="h-3 w-3" />
              </span>
            )}
          </span>
        )
      }
      subtitle={
        <>
          {formatDay(set.startsAt)} · {formatTime(set.startsAt)}
        </>
      }
      footer={
        /* Sticky action row. Delete sits far left — away from Save, since it's
           the one button here that can't be taken back — and Close/Save at the
           right, Save last. Someone who can't edit anything just gets Close. */
        <div className="flex w-full items-center gap-2">
          {isAdmin && (
            <Button
              size="sm"
              variant="dangerOutline"
              onClick={() => setConfirmingDelete(true)}
              disabled={busy}
            >
              Delete set
            </Button>
          )}
          {/* On a phone this group takes the rest of the row and its buttons
              split it at full touch height, leaving Delete the small one. */}
          <div className="ml-auto flex flex-1 items-center justify-end gap-2 sm:flex-none [&>button]:min-h-11 [&>button]:flex-1 sm:[&>button]:min-h-0 sm:[&>button]:flex-none">
            {canEditAnything ? (
              <>
                {/* Unsaved-changes count, so "Save" isn't the only clue that
                    something is pending. */}
                {dirty && (
                  <span className="text-xs text-gray-500 dark:text-gray-400">
                    {changes.length} unsaved change
                    {changes.length === 1 ? "" : "s"}
                  </span>
                )}
                <Button
                  size="sm"
                  variant="secondary"
                  onClick={attemptClose}
                  disabled={busy}
                >
                  Close
                </Button>
                <Button
                  size="sm"
                  onClick={saveAll}
                  disabled={!dirty}
                  loading={busy}
                >
                  Save
                </Button>
              </>
            ) : (
              <Button size="sm" variant="secondary" onClick={onClose}>
                Close
              </Button>
            )}
          </div>
        </div>
      }
    >
      {/* Action bar right below the title: Auto schedule on the left; Create
          Group + the overflow (⋮) menu on the right. Four controls, which is
          what keeps it to ONE row at phone width — it used to carry a 176px
          window picker as well, and the wrap that caused put the ⋮ at the far
          left of a second row, where its right-anchored menu opened off the
          side of the screen. The (i) tooltip opens DOWNWARD so it isn't
          clipped by the top of the modal. */}
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2 border-b border-gray-200 pb-3 dark:border-gray-700">
        <div className="flex flex-wrap items-center gap-1.5">
          {canEditTeam && (
            <>
              <Button
                size="sm"
                variant="secondary"
                onClick={autoScheduleOwnRoster}
                disabled={busy}
              >
                {aiReady && <AiIcon />}
                Auto schedule
              </Button>
              <InfoTooltip
                side="bottom"
                text={
                  <>
                    Fills this set&apos;s <strong>empty slots</strong>{" "}
                    with available team members, preferring people who
                    aren&apos;t already serving much. People already assigned
                    keep their roles — the fill works around them.{" "}
                    &quot;Serving much&quot; is counted over{" "}
                    <strong>{serveMonth}</strong>, the month this set falls in:
                    that&apos;s the ×N beside each name, and the least-scheduled,
                    available people are listed first. Seats borrowed from other
                    teams have their own Auto schedule button, on their block
                    below.
                  </>
                }
              />
            </>
          )}
        </div>
        {/* ml-auto, not just the parent's justify-between: when this group
            DOES wrap to a second row (a 360px phone is ~10px short of fitting
            all four controls), justify-between leaves it at the START of that
            row, which is how the "⋮" ended up at the far left with its
            right-anchored menu hanging off the screen. Pinned right, a wrapped
            row reads as deliberate and the menu opens where it belongs. */}
        <div className="ml-auto flex items-center gap-2">
          {/* Still SHOWN to everyone rather than hidden from onlookers: the
              set's group chat is a thing that exists, and a missing button
              reads as "broken" where a disabled one with a reason reads as
              "not yours".
              The reason sits on this WRAPPER, not on the button: a disabled
              control doesn't reliably surface its own `title` (Safari skips
              tooltips on disabled elements entirely), which is exactly the
              case the reason exists for. The span is never disabled, so the
              hover always lands. */}
          <span
            className="inline-flex"
            data-testid="slack-team-action"
            title={slackDisabledReason ?? undefined}
          >
            <Button
              size="sm"
              variant="secondary"
              onClick={messageTeamOnSlack}
              disabled={busy || slackDisabledReason !== null}
            >
              <span className="flex items-center gap-1.5">
                {slackDone ? (
                  <>
                    <svg
                      aria-hidden
                      viewBox="0 0 20 20"
                      className="h-4 w-4 text-green-600 dark:text-green-400"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="2.5"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    >
                      <path d="M4 10.5l4 4 8-9" />
                    </svg>
                    Created
                  </>
                ) : (
                  <>
                    {/* Slack's own mark, a notch larger than its default so it
                        matches the tick it swaps with. */}
                    <SlackIcon className="h-4 w-4 shrink-0" />
                    Create Group
                  </>
                )}
              </span>
            </Button>
          </span>

          {/* Overflow menu: the less-common set actions. Admin-only toggles
              (Require MD / Choir / Private) plus the .ics export, which stays
              available to everyone (so the menu always has at least that item). */}
          <Dropdown
            align="right"
            hover
            // Wide enough for "Auto GC 1 week before ›" to stay on one line,
            // and overflow-visible so that row's submenu can escape the panel.
            widthClassName="w-56"
            menuClassName="overflow-visible"
            trigger={(menuOpen) => (
              <span
                aria-label="More actions"
                title="More actions"
                className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-gray-300 text-gray-600 transition-colors hover:bg-gray-50 hover:text-indigo-600 dark:border-gray-600 dark:text-gray-300 dark:hover:bg-gray-700 dark:hover:text-indigo-400"
              >
                {/* Three horizontal lines that morph into an "✕" when the menu
                    is open (top/bottom rotate to cross, middle fades out). */}
                <span aria-hidden className="relative block h-4 w-3.5">
                  <span
                    className={`absolute left-0 h-0.5 w-3.5 rounded bg-current transition-all duration-200 ${
                      menuOpen
                        ? "top-1/2 -translate-y-1/2 rotate-45"
                        : "top-[3px]"
                    }`}
                  />
                  <span
                    className={`absolute left-0 top-1/2 h-0.5 w-3.5 -translate-y-1/2 rounded bg-current transition-all duration-200 ${
                      menuOpen ? "opacity-0" : "opacity-100"
                    }`}
                  />
                  <span
                    className={`absolute left-0 h-0.5 w-3.5 rounded bg-current transition-all duration-200 ${
                      menuOpen
                        ? "bottom-1/2 translate-y-1/2 -rotate-45"
                        : "bottom-[3px]"
                    }`}
                  />
                </span>
              </span>
            )}
          >
            {canEditTeam && (
              <>
                {/* The team shape lives in its own modal — a role-by-role
                    editor is far too much for a menu row, and the Require-MD
                    flag belongs with it since it's the other thing that
                    decides who a set has room for. Borrowing another team's
                    people is its own modal (below) — it's about WHO may sit
                    here, not how many seats this team wants. */}
                <button
                  type="button"
                  disabled={busy}
                  onClick={() =>
                    setRolesDraft({
                      capacities,
                      requiresMD: set.requiresMD,
                    })
                  }
                  className="flex w-full items-center gap-2 whitespace-nowrap px-3 py-1.5 text-left text-sm
                    text-gray-700 hover:bg-gray-100 disabled:cursor-not-allowed disabled:opacity-50
                    dark:text-gray-200 dark:hover:bg-gray-700"
                >
                  <span aria-hidden className="w-4" />
                  Change Roles
                </button>
                {/* Other teams: borrow another team's people for this set only
                    (the choir team joining a Sunday set). Separate from Change
                    Roles because it edits a different question — not "how many
                    seats does this team want" but "who else may fill seats
                    here". */}
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => setGuestDraft(guestDraftFromSet())}
                  className="flex w-full items-center gap-2 whitespace-nowrap px-3 py-1.5 text-left text-sm
                    text-gray-700 hover:bg-gray-100 disabled:cursor-not-allowed disabled:opacity-50
                    dark:text-gray-200 dark:hover:bg-gray-700"
                >
                  <span aria-hidden className="w-4" />
                  Other teams
                  {(set.guestTeams ?? []).length > 0 && (
                    <span className="ml-auto rounded-full bg-purple-100 px-1.5 text-xs font-medium text-purple-700 dark:bg-purple-900/40 dark:text-purple-300">
                      {(set.guestTeams ?? []).length}
                    </span>
                  )}
                </button>
                <MenuToggle
                  label="Private"
                  on={set.isPrivate}
                  disabled={busy}
                  onClick={() => togglePrivate(!set.isPrivate)}
                />
              </>
            )}
            {/* Admin-only: when to auto-create this set's private Slack group
                chat ("Auto GC"). The daily cron makes it once inside the
                window; "Create Group" still makes it on demand. Only
                meaningful once the org has Slack. */}
            {canEditTeam && slackConfigured && (
              <GroupChatLeadMenu
                value={set.groupChatLeadDays ?? null}
                disabled={busy}
                onSelect={setGroupChatLead}
              />
            )}
            <a
              href={`/api/export/${set.id}`}
              download
              title="Export set (.ics)"
              className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-sm text-gray-700 hover:bg-gray-100 dark:text-gray-200 dark:hover:bg-gray-700"
            >
              <span aria-hidden className="w-4" />
              Export (.ics)
            </a>
          </Dropdown>
        </div>
      </div>
      {/* Slack result. Portals itself to the bottom of the screen and clears
          after a few seconds, so it floats over the modal instead of pushing
          this content around. */}
      <Toast toast={toast} onDismiss={() => setToast(null)} />

      {aiWorking && <AiWorking sets={1} onSkip={skipAi} />}
      {aiReport && (
        <div className="mb-4">
          <AiConsidered report={aiReport} />
        </div>
      )}
      {aiNotice && (
        <p
          role="status"
          className="mb-4 rounded-md bg-amber-50 px-3 py-2 text-sm text-amber-700 dark:bg-amber-900/30 dark:text-amber-300"
        >
          {aiNotice}
        </p>
      )}

      {/* Amber warning while a required-MD set still has no musical director;
          nothing once an MD is on the team (the * MD marker says enough). */}
      {missingMD && (
        <p className="mb-4 rounded-md bg-amber-50 px-3 py-2 text-sm text-amber-800 dark:bg-amber-900/30 dark:text-amber-300">
          <WarnIcon className="mr-1.5 h-4 w-4 align-[-3px]" />
          This set requires an MD but none is assigned yet.
        </p>
      )}

      <ul className="space-y-3">
        {rosterRoles.map(({ key: role }) => {
          const filled = ownAssignments.filter((a) => a.role === role);
          const capacity = capacities[role];
          const openSlots = Math.max(0, capacity - filled.length);
          // Asked for when a list opens, not for every seat on every render.
          const options = () => eligibleFor(role);

          // Roles this set doesn't want (capacity 0) and has nobody in are
          // hidden entirely — no point showing an empty "0/0" row.
          if (capacity === 0 && filled.length === 0) return null;

          // An empty seat here is what makes the calendar's dot red, so mark
          // the role with the same red to say WHICH hole it is. Acoustic is
          // exempt for the reason setStatus ignores it (lib/setStatus.ts): an
          // empty acoustic seat is the normal outcome, not a hole to fill.
          const isHole = openSlots > 0 && role !== ACOUSTIC_GUITAR;

          return (
            <li key={role} className="text-sm">
              <span className="font-medium">
                {labelFor(role)}
                {capacity > 1 && (
                  <span className="ml-1 text-xs text-gray-500 dark:text-gray-400">
                    ({filled.length}/{capacity})
                  </span>
                )}
                {isHole && (
                  <AttentionDot
                    label="Open slot — this is why the set shows red"
                    className="ml-1.5 h-1.5 w-1.5"
                  />
                )}
                {isHole && heldByRule.has(role) && (
                  <>
                    <span className="ml-1.5 text-xs font-semibold text-indigo-700 dark:text-indigo-400">
                      ! held by a rule
                    </span>
                    {/* WHICH rule, in its own words — the mark is only
                        actionable once you know what to go and change. */}
                    <span className="ml-1 align-middle">
                      <InfoTooltip
                        text={heldReason(heldByRule.get(role) ?? [], ruleNames)}
                      />
                    </span>
                  </>
                )}
              </span>

              <ul className="mt-1 space-y-1 pl-4">
                {filled.map((a) =>
                  canEditTeam ? (
                    // Selecting "None" removes the person; picking another
                    // reassigns (which resets the slot to PENDING). The "✕"
                    // deletes this whole slot — confirmed first, since the
                    // person goes with it.
                    <li key={a.id} className={FILLED_ROW}>
                      <SlotDeleteButton
                        label={`Remove ${labelFor(role)} slot (${a.user.name})`}
                        disabled={busy}
                        onClick={() => setSlotToDelete(a)}
                      />
                      <PlayerSelect
                        countWindow={serveMonth}
                        widthClass={FILLED_SELECT_WIDTH}
                        selected={{
                          id: a.user.id,
                          name: a.user.name,
                          // Inside the box with the name, so the status badge
                          // beside it lands in the same place on every row.
                          tag: a.user.id === mdUserId ? "* (MD)" : undefined,
                          ...selectedFlags(a.user.id, set.teamId ?? set.team?.id),
                        }}
                        options={options}
                        disabled={busy}
                        onChange={(userId) =>
                          userId
                            ? reassign(a.id, userId)
                            : removeAssignment(a.id)
                        }
                      />
                      <StatusBadge status={a.status} />
                    </li>
                  ) : (
                    // Read-only view: the name sits in a box that mirrors
                    // PlayerSelect's trigger (same width, border, padding and
                    // radius) so admin and non-admin rosters line up visually.
                    // No chevron and no button element — it isn't interactive,
                    // and a chevron would advertise a menu that doesn't exist.
                    <li key={a.id} className="flex items-center gap-2">
                      <div className={`flex ${PLAYER_SELECT_WIDTH} items-center gap-1 rounded border border-gray-300 bg-white px-2 py-1 text-sm dark:border-gray-600 dark:bg-gray-800`}>
                        <span className="truncate">{a.user.name}</span>
                        {a.user.id === mdUserId && (
                          <span className="shrink-0 font-medium text-indigo-700 dark:text-indigo-400">
                            * (MD)
                          </span>
                        )}
                      </div>
                      <StatusBadge status={a.status} />
                    </li>
                  )
                )}

                {/* Empty slots: a dash (read) or a "None"-default dropdown that
                    assigns someone when picked (admin). */}
                {Array.from({ length: openSlots }).map((_, i) =>
                  canEditTeam ? (
                    // Empty slot: its "✕" removes the slot right away (nobody
                    // is affected, so no confirm step).
                    <li key={`add-${i}`} className="flex items-center gap-2">
                      <SlotDeleteButton
                        label={`Remove empty ${labelFor(role)} slot`}
                        disabled={busy}
                        onClick={() => deleteSlot(role)}
                      />
                      <PlayerSelect
                        countWindow={serveMonth}
                        selected={null}
                        options={options}
                        disabled={busy}
                        dashed
                        onChange={(userId) =>
                          userId && addAssignment(role, userId)
                        }
                      />
                    </li>
                  ) : (
                    // Matching dashed box for an unfilled slot, so a read-only
                    // roster is a clean column of boxes rather than boxes
                    // interrupted by bare dashes. Mirrors PlayerSelect's
                    // `dashed` empty state.
                    <li key={`empty-${i}`}>
                      <div className={`${PLAYER_SELECT_WIDTH} rounded border border-dashed border-gray-300 px-2 py-1 text-sm text-gray-500 dark:border-gray-600 dark:text-gray-400`}>
                        Unfilled
                      </div>
                    </li>
                  )
                )}
              </ul>
            </li>
          );
        })}
      </ul>

      {/* Other teams: teams lending people to this set (e.g. the choir
          team joining a Sunday-team set). Each borrowed team gets its own
          block, because a role key only means something within its team's
          catalog — a guest "Choir" and this team's own "Choir" are different
          seats, told apart by the assignment's guestTeamId.

          A role with a count renders fixed slots like the roster above; one
          marked "as many as available" renders whoever is on it plus a single
          spare add row, since there's no target to derive empty slots from.
          That unbounded seat is what the hardcoded choir section used to be. */}
      {(set.guestTeams ?? []).map((guest) => {
        const guestCatalog = guest.team.roles?.length
          ? guest.team.roles
          : DEFAULT_TEAM_ROLES;
        // Only show a guest block that has something to show: any seat, or an
        // admin who can add one.
        const seats = guest.roles.filter(
          (spec) =>
            canEditTeam ||
            set.assignments.some(
              (a) => a.guestTeamId === guest.id && a.role === spec.role
            )
        );
        if (seats.length === 0) return null;

        return (
          <div
            key={guest.id}
            data-testid={`guest-team-${guest.teamId}`}
            className="mt-4 border-t border-gray-200 pt-4 text-sm dark:border-gray-700"
          >
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
              <span className="flex items-center gap-1.5 font-medium">
                {guest.team.name}
                {canEditTeam && (
                  <InfoTooltip text="People borrowed from another team for this set only. Manage which teams and roles under Other teams in the (⋮) menu." />
                )}
              </span>
              {/* This block's own fill, deliberately separate from the action
                  bar's: it seats only the borrowed roles above, and the main
                  button leaves them alone. Same non-destructive rule — it fills
                  empty seats and never moves anyone already here. */}
              {canEditTeam && (
                <Button
                  size="sm"
                  variant="secondary"
                  onClick={() => autoScheduleGuest(guest.id)}
                  disabled={busy}
                  title={`Fill ${guest.team.name}'s empty seats on this set — the rest of the roster is left alone`}
                >
                  Auto schedule
                </Button>
              )}
            </div>

            <ul className="mt-1 space-y-3 pl-1">
              {seats.map((spec) => {
                const filled = set.assignments.filter(
                  (a) => a.guestTeamId === guest.id && a.role === spec.role
                );
                const unbounded = isUnbounded(spec);
                // Unbounded seats show one spare row to add into; counted ones
                // show exactly the slots still open.
                const openRows = unbounded
                  ? canEditTeam
                    ? 1
                    : 0
                  : openSeats(spec, filled.length);
                const options = () => guestOptionsFor(guest, spec.role);

                return (
                  <li key={spec.role}>
                    <span className="font-medium">
                      {roleLabel(spec.role, guestCatalog)}
                      <span className="ml-1 text-xs text-gray-500 dark:text-gray-400">
                        {unbounded
                          ? `(${filled.length} · as many as available)`
                          : spec.count > 1
                            ? `(${filled.length}/${spec.count})`
                            : ""}
                      </span>
                      {/* A borrowed seat nobody's in counts toward the set's
                          red the same way an own-team one does — including
                          acoustic, since borrowing it is an explicit ask. */}
                      {openSeats(spec, filled.length) > 0 && (
                        <AttentionDot
                          label="Open slot — this is why the set shows red"
                          className="ml-1.5 h-1.5 w-1.5"
                        />
                      )}
                    </span>

                    <ul className="mt-1 space-y-1 pl-4">
                      {filled.map((a) =>
                        canEditTeam ? (
                          <li key={a.id} className={FILLED_ROW}>
                            <SlotDeleteButton
                              label={`Remove ${a.user.name} from ${guest.team.name}`}
                              disabled={busy}
                              onClick={() => removeAssignment(a.id)}
                            />
                            <PlayerSelect
                              countWindow={serveMonth}
                              widthClass={FILLED_SELECT_WIDTH}
                              selected={{
                                id: a.user.id,
                                name: a.user.name,
                                ...selectedFlags(a.user.id, guest.teamId),
                              }}
                              options={options}
                              disabled={busy}
                              onChange={(userId) =>
                                userId
                                  ? reassign(a.id, userId)
                                  : removeAssignment(a.id)
                              }
                            />
                            <StatusBadge status={a.status} />
                          </li>
                        ) : (
                          <li key={a.id} className="flex items-center gap-2">
                            <div className={`${PLAYER_SELECT_WIDTH} rounded border border-gray-300 bg-white px-2 py-1 text-sm dark:border-gray-600 dark:bg-gray-800`}>
                              <span className="truncate">{a.user.name}</span>
                            </div>
                            <StatusBadge status={a.status} />
                          </li>
                        )
                      )}

                      {/* Open seats. The add row has no "✕" (there's nothing to
                          remove yet), so an invisible spacer keeps its dropdown
                          in line with the filled rows above. */}
                      {canEditTeam &&
                        Array.from({ length: openRows }).map((_, i) => (
                          <li
                            key={`guest-add-${i}`}
                            className="flex items-center gap-2"
                          >
                            <span
                              aria-hidden
                              className="invisible rounded p-0.5 text-xs leading-none"
                            >
                              ✕
                            </span>
                            <PlayerSelect
                              countWindow={serveMonth}
                              selected={null}
                              options={options}
                              disabled={busy}
                              dashed
                              onChange={(userId) =>
                                userId &&
                                addAssignment(spec.role, userId, guest.id)
                              }
                            />
                          </li>
                        ))}
                      {!canEditTeam &&
                        Array.from({ length: openRows }).map((_, i) => (
                          <li key={`guest-empty-${i}`}>
                            <div className={`${PLAYER_SELECT_WIDTH} rounded border border-dashed border-gray-300 px-2 py-1 text-sm text-gray-500 dark:border-gray-600 dark:text-gray-400`}>
                              Unfilled
                            </div>
                          </li>
                        ))}
                    </ul>
                  </li>
                );
              })}
            </ul>
          </div>
        );
      })}

      {/* MD picker (only for sets that require one). One MD per set, chosen from
          the assignees — clickable only for those who qualify (an MD playing
          keys/electric/bass, never the worship leader). */}
      {supportsMD && set.requiresMD && (
        <div className="mt-5 border-t border-gray-200 pt-4 dark:border-gray-700">
          {canEditTeam ? (
            <div className="space-y-1.5">
              {/* The eligibility rule (who can be MD) lives in the header's (i)
                  tooltip rather than as inline body text. */}
              <span className="flex items-center gap-1.5 text-sm font-medium text-gray-700 dark:text-gray-300">
                Musical director
                <InfoTooltip text="The MD must be a musical director who plays keys, electric guitar, or bass — and never the worship leader." />
              </span>
              {eligibleMdIds.size === 0 ? (
                <p className="text-sm text-gray-500 dark:text-gray-400">
                  None of the people assigned to this set can be MD yet.
                </p>
              ) : (
                <PlayerSelect
                  countWindow={serveMonth}
                  selected={
                    mdUserId
                      ? { id: mdUserId, name: mdNameById.get(mdUserId) ?? "" }
                      : null
                  }
                  // Only eligible assignees are offered (ineligible people can't
                  // be MD; the zero-eligible case is handled by the message above).
                  options={distinctAssignees
                    .filter((u) => eligibleMdIds.has(u.id) && u.id !== mdUserId)
                    .map((u) => ({ id: u.id, name: u.name, available: true }))}
                  disabled={busy}
                  onChange={(userId) => setMD(userId)}
                />
              )}
            </div>
          ) : (
            <p className="text-sm">
              <span className="font-medium">Musical director:</span>{" "}
              {mdUserId ? mdNameById.get(mdUserId) ?? "—" : "none yet"}
            </p>
          )}
        </div>
      )}

      {/* Songs: the worship leader's setlist (title + key). Editable by admins
          and anyone assigned to the set; everyone else sees it read-only. Feeds
          the collaborative Spotify playlist auto-created with the group chat. */}
      <div className="mt-5 border-t border-gray-200 pt-4 dark:border-gray-700">
        <p className="mb-1 text-xs font-semibold uppercase tracking-wide text-gray-500 dark:text-gray-400">
          Songs
        </p>
        {canEditSongs ? (
          <div className="space-y-2">
            {/* Drag a row by its handle to reorder; the numbered badge shows its
                position. Only the handle carries the drag listeners, so the
                inputs stay fully editable and touch drag works (dnd-kit pointer
                sensor). Changes auto-save (debounced) — there's no save button. */}
            <DndContext
              sensors={songSensors}
              collisionDetection={closestCenter}
              onDragEnd={handleSongDragEnd}
            >
              <SortableContext
                items={songDraft.map((r) => r.id)}
                strategy={verticalListSortingStrategy}
              >
                {songDraft.map((row, i) => (
                  <SortableSongRow
                    key={row.id}
                    row={row}
                    position={i + 1}
                    onTitle={(v) =>
                      setSongDraft((rows) =>
                        rows.map((r) => (r.id === row.id ? { ...r, title: v } : r))
                      )
                    }
                    onKey={(v) =>
                      setSongDraft((rows) =>
                        rows.map((r) => (r.id === row.id ? { ...r, key: v } : r))
                      )
                    }
                    onRemove={() =>
                      setSongDraft((rows) => rows.filter((r) => r.id !== row.id))
                    }
                  />
                ))}
              </SortableContext>
            </DndContext>
            {/* Capped at what the server accepts. Past the cap the PUT 400s,
                which — with an auto-save that retries whenever draft and saved
                disagree — would mean re-POSTing a doomed list forever. */}
            <Button
              size="sm"
              variant="secondary"
              disabled={songDraft.length >= MAX_SONGS_PER_SET}
              onClick={() =>
                setSongDraft((rows) => [
                  ...rows,
                  { id: crypto.randomUUID(), title: "", key: "" },
                ])
              }
            >
              + Add song
            </Button>
          </div>
        ) : (set.songs ?? []).length > 0 ? (
          <ol className="list-decimal space-y-0.5 pl-5 text-sm text-gray-700 dark:text-gray-300">
            {(set.songs ?? []).map((s) => (
              <li key={s.id}>
                {s.title}
                {s.key && (
                  <span className="ml-1 text-gray-500 dark:text-gray-400">({s.key})</span>
                )}
              </li>
            ))}
          </ol>
        ) : (
          <p className="text-sm text-gray-500 dark:text-gray-400">No songs yet.</p>
        )}

        {/* Spotify: the collaborative playlist is created automatically when the
            set's group chat is made (see lib/slack.ts), so there's no manual
            button — just a link to open it once it exists. */}
        {set.spotifyPlaylistUrl && (
          <div className="mt-3">
            <a
              href={set.spotifyPlaylistUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="text-sm font-medium text-green-600 hover:underline dark:text-green-400"
            >
              Open Spotify playlist ↗
            </a>
          </div>
        )}
      </div>

      {/* Practices: extra calendar events for this set's roster. Under Songs
          because that's the rest of "what this set is", and NOT part of the
          staged draft — each add or delete sends or cancels a real invite, so
          it acts immediately, like Delete set and sending a note. */}
      <SetPractices
        setId={set.id}
        practices={set.practices ?? []}
        isAdmin={isAdmin}
        onChanged={async () => {
          await onChanged?.();
        }}
      />

      {/* Notes (bottom): editable by admins + the worship leader. */}
      <div className="mt-5 border-t border-gray-200 pt-4 dark:border-gray-700">
        <p className="mb-1 text-xs font-semibold uppercase tracking-wide text-gray-500 dark:text-gray-400">
          Notes
        </p>
        {canEditNotes ? (
          // Box + send arrow, like a message composer: the arrow only lights up
          // once there's something to send, and Enter sends (⇧Enter for a new
          // line) so a one-line note never needs the mouse.
          <div className="flex items-end gap-2">
            <textarea
              value={notesDraft}
              onChange={(e) => setNotesDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.shiftKey) {
                  e.preventDefault();
                  sendNote();
                }
              }}
              rows={2}
              placeholder="e.g. Communion Sunday — extra song at the end"
              className="w-full rounded-lg border border-gray-300 bg-white px-3 py-2 text-sm
                focus:border-indigo-500 focus:outline-none focus:ring-1 focus:ring-indigo-500
                dark:border-gray-600 dark:bg-gray-800"
            />
            <button
              type="button"
              onClick={sendNote}
              disabled={!noteReady}
              aria-label="Send note"
              title={noteReady ? "Send note" : "Write a note to send"}
              className="mb-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-full
                bg-indigo-600 text-lg leading-none text-white transition-colors
                hover:bg-indigo-500 disabled:cursor-not-allowed disabled:bg-gray-200
                disabled:text-gray-400 dark:disabled:bg-gray-700 dark:disabled:text-gray-500"
            >
              →
            </button>
          </div>
        ) : set.notes ? (
          <p className="whitespace-pre-wrap text-sm text-gray-700 dark:text-gray-300">
            {set.notes}
          </p>
        ) : (
          <p className="text-sm text-gray-500 dark:text-gray-400">No notes.</p>
        )}

        {/* What's been written, newest first — the box above only ever sends,
            so this is where every note lives. Each one is its own bubble, read
            as a message rather than a log row (no heading, no rules between
            them). Roster changes aren't shown here; those live in the Team
            tab's activity log. */}
        <div className="mt-3">
          {/* "Loading…" only on a FIRST load. A refresh after sending keeps the
              existing bubbles on screen and swaps them in place — blanking the
              list and back moved everything under it and yanked the modal's
              scroll position out from under the reader. */}
          {historyLoading && notesHistory.length === 0 ? (
            <p className="text-sm text-gray-500 dark:text-gray-400">Loading…</p>
          ) : notesHistory.length === 0 ? (
            <p className="text-sm text-gray-500 dark:text-gray-400">No notes yet.</p>
          ) : (
            <ul className="max-h-56 space-y-2 overflow-y-auto pr-1">
              {notesHistory.map((event) => (
                <li
                  key={event.id}
                  data-testid="note-entry"
                  className="rounded-2xl bg-gray-100 px-3 py-2 dark:bg-gray-700/50"
                >
                  {/* Who and when, then the note itself — the message reads
                      plainly, without the log's "added a note:" wrapper or the
                      quotes around it (see lib/setNotes.ts). */}
                  <p className="text-xs text-gray-500 dark:text-gray-400">
                    {event.actor?.name ?? "Someone"} —{" "}
                    {shortDateTimeLabel(event.createdAt)}
                  </p>
                  <p className="mt-0.5 whitespace-pre-wrap text-sm text-gray-700 dark:text-gray-200">
                    {noteTextFromDetail(event.detail)}
                  </p>
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>


      {/* Stacked "unsaved changes": the one thing standing between a staged
          edit and losing it. It LISTS the changes rather than saying "you have
          unsaved changes", so discarding is a decision about known work — and
          "Keep editing" is the default-looking button, not the destructive one. */}
      {confirmingDiscard && (
        <Modal
          open
          onClose={() => setConfirmingDiscard(false)}
          title="Discard your changes?"
          subtitle="These edits haven't been saved to the set."
          footer={
            <>
              <Button
                size="sm"
                variant="secondary"
                onClick={() => setConfirmingDiscard(false)}
              >
                Keep editing
              </Button>
              <Button size="sm" variant="danger" onClick={discardAndClose}>
                Discard changes
              </Button>
            </>
          }
        >
          <ul className="list-disc space-y-1 pl-5 text-sm text-gray-700 dark:text-gray-300">
            {changes.map((line, i) => (
              <li key={i}>{line}</li>
            ))}
          </ul>
        </Modal>
      )}

      {/* Stacked "Change Roles": this set's team shape, plus the Require-MD
          flag. Each role's count floors at the people already standing in it,
          so an edit here can never quietly drop someone from the set. */}
      {rolesDraft && (
        <Modal
          open
          onClose={() => setRolesDraft(null)}
          title="Change roles"
          subtitle="How many of each role this set wants"
          footer={
            <>
              <Button
                size="sm"
                variant="secondary"
                onClick={() => setRolesDraft(null)}
                disabled={busy}
              >
                Close
              </Button>
              <Button size="sm" onClick={saveRoles} loading={busy}>
                Save
              </Button>
            </>
          }
        >
          <SlotCapacityEditor
            catalog={catalog}
            value={rolesDraft.capacities}
            mins={assignedByRole}
            disabled={busy}
            onChange={(next) =>
              setRolesDraft((d) => (d ? { ...d, capacities: next } : d))
            }
          />

          <div className="mt-4 space-y-2 border-t border-gray-200 pt-4 dark:border-gray-700">
            {/* Only where the team's catalog still has MD — delete the role
                and the whole notion goes with it. */}
            {supportsMD && (
              <Checkbox
                label="Require MD"
                checked={rolesDraft.requiresMD}
                disabled={busy}
                onChange={(e) =>
                  setRolesDraft((d) =>
                    d ? { ...d, requiresMD: e.target.checked } : d
                  )
                }
              />
            )}
          </div>

          {/* Back to the org's default shape — only offered while this set
              actually carries an override. */}
          {set.slotCapacities && (
            <button
              type="button"
              disabled={busy}
              onClick={() =>
                setRolesDraft((d) =>
                  d
                    ? { ...d, capacities: resolveTeamCapacities(catalog, null) }
                    : d
                )
              }
              className="mt-4 text-sm font-medium text-indigo-700 hover:underline disabled:opacity-60 dark:text-indigo-400"
            >
              Reset to the default team shape
            </button>
          )}
        </Modal>
      )}

      {/* Stacked "Other teams" editor. Teams offered exclude the set's own —
          a set can't borrow from itself. */}
      {guestDraft && (
        <GuestTeamsModal
          open
          onClose={() => setGuestDraft(null)}
          teams={(orgTeams ?? []).filter((t) => t.id !== (set.teamId ?? set.team?.id))}
          value={guestDraft}
          seatedCount={seatedInGuestRole}
          onSave={saveGuestTeams}
          busy={busy}
        />
      )}

      {/* Stacked confirm for deleting the whole set. A modal rather than an
          inline "Confirm delete" row: this is the one action here that can't
          be undone, so it gets its own surface, names the set it's about, and
          says how many people go with it. */}
      {confirmingDelete && (
        <Modal
          open
          onClose={() => setConfirmingDelete(false)}
          title="Delete this set?"
          subtitle={`${formatDay(set.startsAt)} · ${formatTime(set.startsAt)}`}
          footer={
            <>
              <Button
                size="sm"
                variant="secondary"
                onClick={() => setConfirmingDelete(false)}
                disabled={busy}
              >
                Keep set
              </Button>
              <Button
                size="sm"
                variant="danger"
                onClick={deleteSet}
                loading={busy}
              >
                Delete set
              </Button>
            </>
          }
        >
          <p className="text-sm text-gray-600 dark:text-gray-400">
            {set.label ?? "This set"} and its whole roster will be removed.
            {savedAssignedCount > 0 && (
              <>
                {" "}
                {savedAssignedCount}{" "}
                {savedAssignedCount === 1 ? "person is" : "people are"} scheduled
                on it.
              </>
            )}{" "}
            This can't be undone.
          </p>
        </Modal>
      )}

      {/* Stacked confirm for removing a slot that still has a person in it. */}
      {slotToDelete && (
        <Modal
          open
          onClose={() => setSlotToDelete(null)}
          title={`Remove ${labelFor(slotToDelete.role)} slot?`}
        >
          <p className="text-sm text-gray-600 dark:text-gray-400">
            {slotToDelete.user.name} is assigned to this{" "}
            {labelFor(slotToDelete.role)} slot. Removing the slot also
            removes them from this set.
          </p>
          <div className="mt-4 flex justify-end gap-2">
            <Button
              size="sm"
              variant="secondary"
              onClick={() => setSlotToDelete(null)}
              disabled={busy}
            >
              Close
            </Button>
            <Button
              size="sm"
              variant="danger"
              onClick={() => deleteSlot(slotToDelete.role, slotToDelete.id)}
              disabled={busy}
            >
              Remove slot
            </Button>
          </div>
        </Modal>
      )}
    </Modal>
  );
}

// A toggle row inside the overflow (⋮) menu. A leading check marks the "on"
// state; it's aria-hidden so the button's accessible name is just `label`.
function MenuToggle({
  label,
  on,
  disabled,
  title,
  onClick,
}: {
  label: string;
  on: boolean;
  disabled?: boolean;
  title?: string;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      title={title}
      aria-pressed={on}
      className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-sm text-gray-700
        hover:bg-gray-100 disabled:cursor-not-allowed disabled:opacity-50
        dark:text-gray-200 dark:hover:bg-gray-700"
    >
      <span
        aria-hidden
        className="w-4 text-center text-indigo-700 dark:text-indigo-400"
      >
        {on ? "✓" : ""}
      </span>
      {label}
    </button>
  );
}

// The "Auto GC …" row inside the overflow (⋮) menu: shows the set's current
// group-chat lead time on one line and flies out a list of choices on hover.
// The flyout opens to the RIGHT, matching the direction the row's chevron
// points.
function GroupChatLeadMenu({
  value,
  disabled,
  onSelect,
}: {
  value: number | null;
  disabled: boolean;
  onSelect: (days: number | null) => void;
}) {
  const [open, setOpen] = useState(false);
  // Like the menus it lives inside: hover reveals the flyout, but a click
  // LATCHES it open so the pointer can leave the row without it snapping shut.
  const latched = useRef(false);

  // "No Auto GC" when off, otherwise "Auto GC " + the matching option label
  // ("3 days before" / "1 week before"). A lead time set outside this menu
  // (e.g. from a template) still reads correctly via the fallback.
  const selected = GROUP_CHAT_LEAD_OPTIONS.find((o) => o.days === value);
  let rowLabel = "No Auto GC";
  if (value != null) {
    rowLabel = `Auto GC ${selected?.label ?? `${value} days before`}`;
  }

  return (
    <div
      className="relative border-t border-gray-200 dark:border-gray-700"
      onMouseEnter={() => setOpen(true)}
      onMouseLeave={() => {
        if (!latched.current) setOpen(false);
      }}
    >
      <button
        type="button"
        disabled={disabled}
        // A tap/click latches the flyout open (and the next one closes it) —
        // which is also what makes this work on touch, where there's no hover.
        // The stopPropagation keeps that tap from closing the whole (⋮) menu,
        // which closes on any click inside it.
        onClick={(e) => {
          e.stopPropagation();
          latched.current = !latched.current;
          setOpen(latched.current);
        }}
        className="flex w-full items-center gap-2 whitespace-nowrap px-3 py-1.5 text-left text-sm
          text-gray-700 hover:bg-gray-100 disabled:cursor-not-allowed disabled:opacity-50
          dark:text-gray-200 dark:hover:bg-gray-700"
      >
        <span aria-hidden className="w-4" />
        <span className="flex-1">{rowLabel}</span>
        <span aria-hidden className="text-gray-500 dark:text-gray-400">
          ›
        </span>
      </button>

      {open && (
        // Phones: drop the list below the row — there's no room to fly out
        // beside an already right-pinned menu on a narrow screen. Wider
        // screens: fly out to the right, the way the row's `›` points, where
        // `pl-1` keeps the gap between row and flyout hoverable so the pointer
        // can cross it without the flyout closing.
        <div className="absolute right-0 top-full z-50 pt-1 sm:left-full sm:right-auto sm:top-0 sm:pl-1 sm:pt-0">
          <div className="w-40 overflow-hidden rounded-lg border border-gray-200 bg-white py-1 shadow-lg dark:border-gray-700 dark:bg-gray-800">
            {GROUP_CHAT_LEAD_OPTIONS.map((option) => (
              <button
                key={option.label}
                type="button"
                disabled={disabled}
                // No stopPropagation here: letting the click bubble closes the
                // (⋮) menu, which is what you want after picking.
                onClick={() => {
                  if (option.days !== value) onSelect(option.days);
                }}
                className="flex w-full items-center gap-2 whitespace-nowrap px-3 py-1.5 text-left text-sm
                  text-gray-700 hover:bg-gray-100 disabled:cursor-not-allowed disabled:opacity-50
                  dark:text-gray-200 dark:hover:bg-gray-700"
              >
                <span
                  aria-hidden
                  className="w-3 text-center text-indigo-700 dark:text-indigo-400"
                >
                  {option.days === value ? "✓" : ""}
                </span>
                {option.label}
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

// A seat with someone in it, for an admin: ✕, person, status. On a phone the
// status drops under the person when the two don't fit side by side, and lines
// up with them (the row's padding is the ✕ column, which the ✕ hangs back into).
const FILLED_ROW =
  "flex items-center gap-2 max-sm:flex-wrap max-sm:gap-y-1 max-sm:pl-7 max-sm:[&>button:first-child]:-ml-7";
const FILLED_SELECT_WIDTH = "max-sm:max-w-56 max-sm:flex-auto sm:w-64";

// The small "✕" to the left of each slot row (admin only): deletes that one
// slot of the role from this set.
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
      className="touch-area rounded p-0.5 text-xs leading-none max-sm:p-1.5 text-gray-500 dark:text-gray-400
        hover:bg-red-50 hover:text-red-600 disabled:opacity-50
        dark:hover:bg-red-900/30 dark:hover:text-red-400"
    >
      ✕
    </button>
  );
}

// One editable, draggable song row. The drag listeners live only on the grip
// handle so the title/key inputs stay fully usable; dnd-kit's transform/
// transition animate it while sorting.
function SortableSongRow({
  row,
  position,
  onTitle,
  onKey,
  onRemove,
}: {
  row: { id: string; title: string; key: string };
  position: number;
  onTitle: (value: string) => void;
  onKey: (value: string) => void;
  onRemove: () => void;
}) {
  const {
    attributes,
    listeners,
    setNodeRef,
    transform,
    transition,
    isDragging,
  } = useSortable({ id: row.id });

  const style: CSSProperties = {
    transform: CSS.Transform.toString(transform),
    transition,
    // Lift the row above its siblings while it's being dragged.
    zIndex: isDragging ? 10 : undefined,
    opacity: isDragging ? 0.6 : undefined,
  };

  return (
    <div ref={setNodeRef} style={style} className="flex items-center gap-2">
      {/* Drag handle (grip + 1-based position). `touch-none` lets the pointer
          sensor own touch gestures instead of the browser scrolling. */}
      <span
        {...attributes}
        {...listeners}
        aria-label="Drag to reorder"
        className="flex shrink-0 cursor-grab touch-none items-center gap-1 text-gray-500 dark:text-gray-400 focus:outline-none active:cursor-grabbing"
      >
        <GripIcon />
        <span className="w-4 text-right text-sm font-medium tabular-nums text-gray-500 dark:text-gray-400">
          {position}
        </span>
      </span>
      <input
        value={row.title}
        onChange={(e) => onTitle(e.target.value)}
        placeholder="Song title"
        className="min-w-0 flex-1 rounded-lg border border-gray-300 bg-white px-3 py-1.5 text-sm
          focus:border-indigo-500 focus:outline-none focus:ring-1 focus:ring-indigo-500
          dark:border-gray-600 dark:bg-gray-800"
      />
      <select
        value={row.key}
        onChange={(e) => onKey(e.target.value)}
        aria-label="Key"
        className="rounded-lg border border-gray-300 bg-white px-2 py-1.5 text-sm
          focus:border-indigo-500 focus:outline-none focus:ring-1 focus:ring-indigo-500
          dark:border-gray-600 dark:bg-gray-800"
      >
        <option value="">Key</option>
        {SONG_KEYS.map((k) => (
          <option key={k} value={k}>
            {k}
          </option>
        ))}
      </select>
      <button
        type="button"
        onClick={onRemove}
        aria-label="Remove song"
        className="touch-area px-1 max-sm:py-1.5 text-gray-500 dark:text-gray-400 hover:text-red-600"
      >
        ✕
      </button>
    </div>
  );
}

// Six-dot grab handle shown at the left of each editable song row.
function GripIcon() {
  return (
    <svg
      viewBox="0 0 20 20"
      fill="currentColor"
      aria-hidden="true"
      className="h-4 w-4"
    >
      <circle cx="7" cy="5" r="1.5" />
      <circle cx="13" cy="5" r="1.5" />
      <circle cx="7" cy="10" r="1.5" />
      <circle cx="13" cy="10" r="1.5" />
      <circle cx="7" cy="15" r="1.5" />
      <circle cx="13" cy="15" r="1.5" />
    </svg>
  );
}
