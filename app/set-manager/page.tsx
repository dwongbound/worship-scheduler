"use client";
// "My Schedule" tab — everything I'm on, split by what each set is waiting on:
//   1. Covers / Swaps — cover requests I could take, targeted swaps proposed
//      to me, and my own slots mid-handoff (cover offered, swap in progress,
//      or taken and awaiting an admin's approval). Everything in flight.
//   2. Pending — sets needing MY confirmation, individually or all at once.
//   3. Confirmed — settled sets, with the .ics exports.
// One horizon dropdown at the top governs all three (default 3 months); it
// also sizes the /api/sets fetch, so every row shown can open its Details
// modal. Anything past it is counted next to the dropdown, never silently
// dropped.
import {
  ReactNode,
  Suspense,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useSearchParams } from "next/navigation";
import { roleLabel } from "@/lib/teamRoles";
import { useSession } from "next-auth/react";
import Badge from "@/components/common/Badge";
import Banner from "@/components/common/Banner";
import Button from "@/components/common/Button";
import Card from "@/components/common/Card";
import CardActions from "@/components/common/CardActions";
import LoadFailed from "@/components/common/LoadFailed";
import LoadingDots from "@/components/common/LoadingDots";
import ExportIcsButton from "@/components/ExportIcsButton";
import DeclineSwapModal, {
  type DeclineKind,
} from "@/components/DeclineSwapModal";
import RequestCoverModal from "@/components/RequestCoverModal";
import SetDetailModal from "@/components/SetDetailModal";
import SwapModal from "@/components/SwapModal";
import { usePageLoading } from "@/components/LoadingProvider";
import { usePullToRefresh } from "@/components/PullToRefresh";
import StatusBadge from "@/components/StatusBadge";
import { useMyScheduleScreen } from "@/components/assistant/screens/mySchedule";
import { SWAPS_CHANGED_EVENT } from "@/components/Navbar";
import { ORGS_CHANGED_EVENT, useOrgs } from "@/components/OrgProvider";
import { fetchJsonArray, orgHeaders } from "@/lib/api";
import { keepPage, keptPage, pageKey, unlessSame } from "@/lib/pageCache";
import Select from "@/components/common/Select";
import { SET_MANAGER_HORIZONS } from "@/lib/constants";
import { formatDay, formatTime, toYmd } from "@/lib/dates";
import { SET_PARAM } from "@/lib/setLink";
import type {
  ApiAdminUser,
  ApiIncomingSwap,
  ApiMyAssignment,
  ApiSet,
  ApiSwapRequest,
} from "@/lib/types";

// How long a linked row keeps its ring once you're done with the modal.
const HIGHLIGHT_MS = 4000;

// Would a horizon of N months from today include this set? Built the same way
// as the page's own horizonEnd, so "widen far enough to cover it" and the list
// itself always agree about what's in range.
function withinMonths(startsAt: string, months: number): boolean {
  const end = new Date();
  end.setMonth(end.getMonth() + months);
  end.setHours(23, 59, 59, 999);
  return new Date(startsAt).getTime() <= end.getTime();
}

// useSearchParams() must sit under a Suspense boundary, so the page export just
// wraps the real component in one (same shape as the calendar).
export default function SetManagerPage() {
  return (
    <Suspense>
      <SetManagerView />
    </Suspense>
  );
}

/** Everything the page draws, as the server last answered it. */
interface MySchedule {
  mine: ApiMyAssignment[];
  openSwaps: ApiSwapRequest[];
  allSets: ApiSet[];
  incoming: ApiIncomingSwap[];
}

function SetManagerView() {
  const { data: session } = useSession();
  // Navbar org switcher: "all" or one org — filters both sections.
  const { orgs, viewOrgId, isAdminOf } = useOrgs();
  const searchParams = useSearchParams();
  // Coming back to this tab starts from what it last showed, while the lists
  // are asked for again. Not when a link names a set: whether it's on the page
  // has to be judged on the real answer.
  const cacheKey = pageKey("/set-manager", session?.user?.id, viewOrgId);
  const [lastShown] = useState(() =>
    searchParams.has(SET_PARAM) ? undefined : keptPage<MySchedule>(cacheKey)
  );
  const [mine, setMine] = useState<ApiMyAssignment[] | null>(
    lastShown?.mine ?? null
  );
  const [openSwaps, setOpenSwaps] = useState<ApiSwapRequest[] | null>(
    lastShown?.openSwaps ?? null
  );
  // Targeted trades awaiting MY accept/reject (shown under Covers / Swaps).
  const [incoming, setIncoming] = useState<ApiIncomingSwap[] | null>(
    lastShown?.incoming ?? null
  );
  // The assignment I'm offering in the swap picker (null = picker closed).
  // The assignment whose "Request cover" reason modal is open, or null.
  const [coverForId, setCoverForId] = useState<string | null>(null);
  const [swapAssignment, setSwapAssignment] = useState<ApiMyAssignment | null>(
    null
  );
  // Full sets (with rosters) for the "Details" modal — the /api/assignments and
  // /api/swaps payloads omit assignments, so we fetch the sets alongside them
  // and look one up by id when a Details button is clicked.
  const [allSets, setAllSets] = useState<ApiSet[] | null>(
    lastShown?.allSets ?? null
  );
  // The set whose roster modal is open (its id), or null. Opened by a row's
  // "Details" button and nothing else — unlike the calendar, a link into THIS
  // tab points at a row, not at a modal (see below). adminUsersByOrg feeds the
  // modal's assignment dropdowns for orgs I administer (empty = read-only).
  const [detailSetId, setDetailSetId] = useState<string | null>(null);
  // ?set=<id> means "show me this set in the list": the row is scrolled to and
  // ringed, and nothing opens over it — the point of landing here rather than
  // on the calendar is the button ON that row (take a cover, accept a swap,
  // confirm a spot). `linkError` explains a link we can't honour; the refs
  // below keep the lookup and the scroll to once each.
  const linkedSetId = searchParams.get(SET_PARAM);
  const [linkError, setLinkError] = useState("");
  const [highlightSetId, setHighlightSetId] = useState<string | null>(null);
  const resolvedLinks = useRef<Set<string>>(new Set());
  const scrolledFor = useRef<string | null>(null);
  const [adminUsersByOrg, setAdminUsersByOrg] = useState<
    Record<string, ApiAdminUser[]>
  >({});
  // How far ahead "My sets" looks, in months (see SET_MANAGER_HORIZONS). It
  // bounds BOTH the visible list and the /api/sets window fetched below, so a
  // row can never appear without its full set loaded behind it.
  const [horizonMonths, setHorizonMonths] = useState(
    SET_MANAGER_HORIZONS[0].months
  );
  // The horizon as a concrete end-of-day timestamp: the cutoff for the list and
  // the `to` of the /api/sets fetch. Memoized so reload() keeps a stable
  // identity between renders.
  const horizonEnd = useMemo(() => {
    const d = new Date();
    d.setMonth(d.getMonth() + horizonMonths);
    d.setHours(23, 59, 59, 999);
    return d;
  }, [horizonMonths]);

  // Id of the row currently updating (shows inline dots), and a flag for the
  // bulk "confirm all" button — so a mutation never remounts the whole page.
  const [busyId, setBusyId] = useState<string | null>(null);
  // WHICH action that row is running. The row keeps its buttons while one is in
  // flight and the pressed button wears the dots, so the action area doesn't
  // collapse into a lone spinner (and back) on every click.
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [confirmingAll, setConfirmingAll] = useState(false);
  // The handoff whose decline modal is open (null = none): a targeted swap
  // proposal or an open cover request, with who's waiting on the answer so the
  // note box can name its reader. `kind` picks both the modal's words and
  // which endpoint the confirm posts to — the two declines mean different
  // things (a swap is settled by it, a cover stays open to everyone else).
  const [declining, setDeclining] = useState<{
    id: string;
    kind: DeclineKind;
    proposer: string;
  } | null>(null);
  // The last load didn't arrive, so an empty section can't be trusted.
  const [loadFailed, setLoadFailed] = useState(false);
  const myId = session?.user?.id;
  // Rows show an org chip while several orgs are mixed together.
  const showOrgChips = viewOrgId === "all" && (orgs?.length ?? 0) > 1;

  const reload = useCallback(async () => {
    // Wait until the org context has loaded before fetching. viewOrgId starts
    // at its "all" default and only settles to the persisted org once /api/orgs
    // resolves; fetching before then would fire once unscoped and again after
    // it settles. `orgs` in the deps re-runs this the moment it does.
    if (!orgs) return;
    // Every endpoint returns an array, or [] when it fails. A failure keeps
    // whatever is already on screen and says so, rather than showing "None."
    let failed = false;
    const onFail = () => {
      failed = true;
    };
    const orgParam = viewOrgId === "all" ? "" : `?orgId=${viewOrgId}`;
    const [mineData, swapsData, setsData, incomingData] = await Promise.all([
      fetchJsonArray<ApiMyAssignment>(`/api/assignments${orgParam}`, undefined, onFail),
      fetchJsonArray<ApiSwapRequest>(`/api/swaps${orgParam}`, undefined, onFail),
      // Only /api/sets takes a window; the other three are already scoped to
      // upcoming rows and are small, so they're fetched whole and trimmed to
      // the horizon client-side below.
      fetchJsonArray<ApiSet>(
        `/api/sets${orgParam ? `${orgParam}&` : "?"}from=${toYmd(
          new Date()
        )}&to=${toYmd(horizonEnd)}`,
        undefined,
        onFail
      ),
      fetchJsonArray<ApiIncomingSwap>(
        `/api/swaps/proposals/incoming${orgParam}`,
        undefined,
        onFail
      ),
    ]);
    setLoadFailed(failed);
    if (failed) {
      setMine((shown) => shown ?? []);
      setOpenSwaps((shown) => shown ?? []);
      setAllSets((shown) => shown ?? []);
      setIncoming((shown) => shown ?? []);
      return;
    }
    keepPage<MySchedule>(cacheKey, {
      mine: mineData,
      openSwaps: swapsData,
      allSets: setsData,
      incoming: incomingData,
    });
    setMine((shown) => unlessSame(shown, mineData));
    setOpenSwaps((shown) => unlessSame(shown, swapsData));
    setAllSets((shown) => unlessSame(shown, setsData));
    setIncoming((shown) => unlessSame(shown, incomingData));
    // Nudge the navbar to refresh its red dot.
    window.dispatchEvent(new Event(SWAPS_CHANGED_EVENT));
  }, [orgs, viewOrgId, horizonEnd, cacheKey]);

  // Accept or reject a targeted swap proposed to me. `note` is the optional
  // reason typed into the decline modal; it only ever rides along with a
  // reject, and ends up leading the proposer's "swap declined" DM.
  async function respondSwap(
    proposalId: string,
    action: "accept" | "reject",
    note?: string
  ) {
    setBusyId(proposalId);
    setBusyAction(action);
    try {
      await fetch(`/api/swaps/proposals/${proposalId}/respond`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action, note }),
      });
      await reload();
    } finally {
      setBusyId(null);
      setBusyAction(null);
    }
  }

  // Say "not me" to an OPEN cover request. Nothing about the slot changes —
  // it stays the owner's, and open to everyone else who plays the role — but
  // the card leaves my list and the owner gets my note.
  async function declineCover(assignmentId: string, note: string) {
    setBusyId(assignmentId);
    setBusyAction("decline");
    try {
      await fetch(`/api/swaps/${assignmentId}/decline`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ note }),
      });
      await reload();
    } finally {
      setBusyId(null);
      setBusyAction(null);
    }
  }

  // Both declines go through a modal so the note can be offered; accepting or
  // taking doesn't, because there's nothing to explain about saying yes.
  async function confirmDecline(note: string) {
    const target = declining;
    if (!target) return;
    if (target.kind === "cover") {
      await declineCover(target.id, note);
    } else {
      await respondSwap(target.id, "reject", note);
    }
    setDeclining(null);
  }

  // Withdraw a swap I proposed (restores both slots to their prior status).
  async function cancelSwap(proposalId: string) {
    setBusyId(proposalId);
    setBusyAction("cancelSwap");
    try {
      await fetch(`/api/swaps/proposals/${proposalId}`, { method: "DELETE" });
      await reload();
    } finally {
      setBusyId(null);
      setBusyAction(null);
    }
  }

  // One admin-users fetch per org I administer — feeds the Details modal's
  // assignment dropdowns (mirrors the calendar page). Non-admin orgs stay
  // absent, so the modal opens read-only for them.
  useEffect(() => {
    const adminOrgIds = (orgs ?? []).filter((o) => o.isAdmin).map((o) => o.id);
    if (adminOrgIds.length === 0) return;
    Promise.all(
      adminOrgIds.map(
        async (orgId) =>
          [
            orgId,
            await fetchJsonArray<ApiAdminUser>("/api/admin/users", {
              headers: orgHeaders(orgId),
            }),
          ] as const
      )
    ).then((pairs) => setAdminUsersByOrg(Object.fromEntries(pairs)));
  }, [orgs]);

  useEffect(() => {
    reload();
    // Joining a new org (navbar "Add an org…") widens the "All orgs" view.
    window.addEventListener(ORGS_CHANGED_EVENT, reload);
    return () => window.removeEventListener(ORGS_CHANGED_EVENT, reload);
  }, [reload]);

  // Pulling down on a phone refetches this tab in place.
  usePullToRefresh(reload);

  // Every list the page draws from. Nothing renders until all four have landed,
  // so this is also what tells the deep-link effect below that an absent row is
  // genuinely absent rather than merely not painted yet.
  const listsReady = Boolean(mine && openSwaps && allSets && incoming);
  // What the assistant may see and do here.
  useMyScheduleScreen({
    ready: listsReady,
    sets: allSets,
    mineCount: mine?.length ?? 0,
    months: horizonMonths,
    setMonths: setHorizonMonths,
    openSet: setDetailSetId,
    refresh: reload,
  });

  // Is this set on the page right now? Asked of the DOM rather than of the
  // three lists separately, because "is there a row for it" is exactly what the
  // highlight cares about — every row below is tagged with its set's id.
  const rowExistsFor = (setId: string) =>
    document.querySelector(`[data-set-row="${CSS.escape(setId)}"]`) !== null;

  // ── ?set=<id> links ───────────────────────────────────────────────────
  // A link here points at a ROW, not a modal: it scrolls to the set and rings
  // it, leaving that row's own button (take, accept, confirm) in reach. The
  // ring fades on its own — see HIGHLIGHT_MS.
  useEffect(() => {
    if (!linkedSetId) return;
    setHighlightSetId(linkedSetId);
  }, [linkedSetId]);

  // Scroll to it once its row exists — which may be after the horizon widens
  // below, so this waits on the data rather than firing on the id alone.
  useEffect(() => {
    if (!highlightSetId || scrolledFor.current === highlightSetId) return;
    const row = document.querySelector(
      `[data-set-row="${CSS.escape(highlightSetId)}"]`
    );
    if (!row) return; // no row yet — either still loading, or there'll never be
    scrolledFor.current = highlightSetId;
    row.scrollIntoView({ block: "center", behavior: "smooth" });
  }, [highlightSetId, mine, openSwaps, incoming, allSets]);

  // The ring is temporary: long enough to catch the eye on arrival, then gone.
  useEffect(() => {
    if (!highlightSetId) return;
    const timer = setTimeout(() => setHighlightSetId(null), HIGHLIGHT_MS);
    return () => clearTimeout(timer);
  }, [highlightSetId]);

  // A linked set with no row on this page needs explaining rather than silence.
  // The list runs from today to the horizon, so the set may be further out (in
  // which case widening the horizon brings it in — the same move the "further
  // out" hint asks for by hand) or simply not one of mine.
  useEffect(() => {
    if (!linkedSetId || !listsReady) return; // nothing drawn yet
    if (rowExistsFor(linkedSetId)) return; // it's on the page — nothing to do
    if (resolvedLinks.current.has(linkedSetId)) return; // asked once already
    resolvedLinks.current.add(linkedSetId);
    let cancelled = false;
    (async () => {
      const res = await fetch(`/api/sets/${linkedSetId}`);
      if (cancelled) return;
      if (!res.ok) {
        // A 404 covers both "gone" and "not yours to see" — the endpoint
        // deliberately doesn't say which.
        setLinkError(
          "That set couldn't be found. It may have been deleted, or it isn't one you can see."
        );
        return;
      }
      const found: ApiSet = await res.json();
      if (cancelled) return;
      // Only a set in the FUTURE can be pulled in by widening — the list starts
      // at today, so a past set is missing no matter how far ahead we look.
      const upcoming = new Date(found.startsAt).getTime() >= Date.now();
      const wider = upcoming
        ? SET_MANAGER_HORIZONS.find(
            (h) =>
              h.months > horizonMonths && withinMonths(found.startsAt, h.months)
          )
        : undefined;
      if (wider) {
        setHorizonMonths(wider.months);
        return; // the reload will bring its row in
      }
      setLinkError(
        "That set isn't in this list — it's outside the range shown here, or " +
          "you're not on it. Open it on the calendar to see its roster."
      );
    })().catch(() => {
      if (!cancelled) setLinkError("That set couldn't be loaded — try again.");
    });
    return () => {
      cancelled = true;
    };
  }, [linkedSetId, listsReady, horizonMonths]);

  // A fresh ?set= gets a fresh chance to report its own problem.
  useEffect(() => setLinkError(""), [linkedSetId]);

  // PATCH one of my assignments: confirm / requestSwap / cancelSwap. Only the
  // acted-on row shows a loading state (busyId); the page stays mounted.
  // `reason` is the optional cover note (requestSwap only).
  async function act(assignmentId: string, action: string, reason?: string) {
    setBusyId(assignmentId);
    setBusyAction(action);
    try {
      await fetch(`/api/assignments/${assignmentId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action, reason }),
      });
      await reload();
    } finally {
      setBusyId(null);
      setBusyAction(null);
    }
  }

  async function confirmAll() {
    setConfirmingAll(true);
    try {
      await fetch("/api/assignments/confirm-all", { method: "POST" });
      await reload();
    } finally {
      setConfirmingAll(false);
    }
  }

  async function takeSwap(assignmentId: string) {
    setBusyId(assignmentId);
    setBusyAction("take");
    try {
      await fetch(`/api/swaps/${assignmentId}/take`, { method: "POST" });
      await reload();
    } finally {
      setBusyId(null);
      setBusyAction(null);
    }
  }

  // Full-page loader only for the initial data load — never for mutations.
  // Wait on allSets too so a Details click always finds its full set.
  usePageLoading(!listsReady);
  // Spelled out rather than `!listsReady`: this is also what narrows the four
  // states to non-null for everything below it.
  if (!mine || !openSwaps || !allSets || !incoming) return null;

  // The horizon, as one test every list on the page runs through. Rows are
  // trimmed here rather than server-side — only /api/sets takes a window; the
  // other three payloads are small and already scoped to upcoming rows, so
  // filtering in the client keeps the API surface unchanged.
  const withinHorizon = (startsAt: string) =>
    new Date(startsAt).getTime() <= horizonEnd.getTime();

  const visibleIncoming = incoming.filter((s) =>
    withinHorizon(s.receive.startsAt)
  );
  const visibleOpenSwaps = openSwaps.filter((s) => withinHorizon(s.set.startsAt));
  // My assignments, split by what each is waiting on — every status lands in
  // exactly one section, so no set is listed twice or not at all.
  const visibleMine = mine.filter((a) => withinHorizon(a.set.startsAt));
  const inFlight = visibleMine.filter(
    (a) =>
      a.status === "SWAP_REQUESTED" ||
      a.status === "PENDING_SWAP" ||
      a.status === "PENDING_APPROVAL"
  );
  const pending = visibleMine.filter((a) => a.status === "PENDING");
  // Counted over ALL my sets, not just the visible ones: confirm-all confirms
  // every pending assignment server-side, so scoping this number to the
  // horizon would advertise less than the button performs. The "further out"
  // note above accounts for the gap when the two differ.
  const pendingTotal = mine.filter((a) => a.status === "PENDING").length;
  const confirmed = visibleMine.filter((a) => a.status === "CONFIRMED");
  // Everything the horizon is holding back, across all three sections — said
  // out loud next to the dropdown so a short window never looks like an empty
  // schedule.
  const hiddenCount =
    mine.length -
    visibleMine.length +
    (incoming.length - visibleIncoming.length) +
    (openSwaps.length - visibleOpenSwaps.length);
  // The full set behind the open Details modal (null = closed / not found).
  const detailSet = allSets.find((s) => s.id === detailSetId) ?? null;

  // Everything a set's row needs to be found and lit up: the id a ?set= link
  // looks for, room to scroll clear of the sticky navbar, and the temporary
  // ring while this is the linked set. Spread onto the <li> of every row.
  const rowProps = (setId: string) => {
    const highlighted = highlightSetId === setId;
    const ring = highlighted
      ? "ring-2 ring-indigo-400 ring-offset-2 dark:ring-indigo-500 dark:ring-offset-gray-900"
      : "";
    return {
      "data-set-row": setId,
      // Reflects the ring for tests, which shouldn't have to read class names.
      "data-highlighted": highlighted ? "true" : undefined,
      className: `scroll-mt-24 block rounded-xl transition-shadow duration-500 ${ring}`,
    };
  };

  // Nothing arrived and nothing was here before: just say so, without three
  // sections each claiming to be empty.
  if (loadFailed && mine.length + openSwaps.length + incoming.length === 0) {
    return <LoadFailed onRetry={reload} />;
  }

  return (
    <div className="space-y-8">
      {/* A ?set= link that couldn't be opened says so — otherwise following a
          dead link just shows the list, with nothing to explain why. */}
      {linkError && (
        <Banner tone="amber" onDismiss={() => setLinkError("")}>
          {linkError}
        </Banner>
      )}
      {loadFailed && <LoadFailed onRetry={reload} />}

      {/* How far ahead the whole page looks. It sits above the sections rather
          than inside one because it governs all three — and it sizes the
          /api/sets fetch too, so widening it loads the sets behind the newly
          shown rows. */}
      <div className="flex flex-wrap items-center justify-end gap-3">
        {hiddenCount > 0 && (
          <span className="text-sm text-gray-500 dark:text-gray-400">
            {hiddenCount} further out — widen to see {hiddenCount === 1 ? "it" : "them"}
          </span>
        )}
        <div className="w-40">
          <Select
            label="How far ahead"
            hideLabel
            data-testid="horizon-select"
            value={horizonMonths}
            onChange={(e) => setHorizonMonths(Number(e.target.value))}
          >
            {SET_MANAGER_HORIZONS.map((h) => (
              <option key={h.months} value={h.months}>
                {h.label}
              </option>
            ))}
          </Select>
        </div>
      </div>

      {/* ── 1. Covers / swaps — everything mid-handoff ───────────────── */}
      <section>
        {/* Three kinds of row live here (incoming proposals, open cover
            requests, in-flight handoffs), so the count is simply how many are
            in the section. */}
        <SectionHeading
          title="Covers / Swaps"
          count={
            visibleIncoming.length + visibleOpenSwaps.length + inFlight.length
          }
        />
        {visibleOpenSwaps.length === 0 &&
          visibleIncoming.length === 0 &&
          inFlight.length === 0 && <EmptySection />}

        {/* Targeted swaps someone proposed to me — accept takes their set and
            hands them mine; reject leaves both unchanged. */}
        {visibleIncoming.length > 0 && (
          <ul className="mb-3 space-y-3">
            {visibleIncoming.map((s) => (
              <li key={s.id} {...rowProps(s.receive.id)}>
                <Card className="flex flex-wrap items-center justify-between gap-3 border-indigo-200 dark:border-indigo-800">
                  <div>
                    <p className="flex flex-wrap items-center gap-2 font-semibold">
                      <KindChip kind="swap" />
                      Take {s.receive.label ?? "Worship Set"} —{" "}
                      {roleLabel(s.role)}
                      {showOrgChips && <OrgChip name={s.receive.org.name} />}
                    </p>
                    <p className="text-sm text-gray-600 dark:text-gray-400">
                      {formatDay(s.receive.startsAt)} ·{" "}
                      {formatTime(s.receive.startsAt)} · {s.requestedBy.name}{" "}
                      takes your {s.giveUp.label ?? "Worship Set"} (
                      {formatDay(s.giveUp.startsAt)})
                    </p>
                    {s.reason && (
                      <p className="mt-1 text-sm italic text-gray-500 dark:text-gray-400">
                        “{s.reason}”
                      </p>
                    )}
                  </div>
                  <CardActions>
                    {busyId === s.id ? (
                      <LoadingDots className="text-indigo-700 dark:text-indigo-400" />
                    ) : (
                      <>
                        <Button
                          size="sm"
                          onClick={() => respondSwap(s.id, "accept")}
                        >
                          Accept
                        </Button>
                        <Button
                          size="sm"
                          variant="secondary"
                          onClick={() =>
                            setDeclining({
                              id: s.id,
                              kind: "swap",
                              proposer: s.requestedBy.name,
                            })
                          }
                        >
                          Reject
                        </Button>
                      </>
                    )}
                  </CardActions>
                </Card>
              </li>
            ))}
          </ul>
        )}

        {visibleOpenSwaps.length > 0 && (
          <ul className="space-y-3">
            {visibleOpenSwaps.map((swap) => (
              // id anchors the calendar's "Take this set →" link (#cover-<id>);
              // scroll-mt keeps it clear of the sticky navbar when jumped to.
              <li key={swap.id} id={`cover-${swap.id}`} {...rowProps(swap.set.id)}>
                <Card className="flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <p className="flex flex-wrap items-center gap-2 font-semibold">
                      <KindChip kind="cover" />
                      {swap.set.label ?? "Worship Set"} — {roleLabel(swap.role)}
                      {showOrgChips && swap.set.org && (
                        <OrgChip name={swap.set.org.name} />
                      )}
                    </p>
                    <p className="text-sm text-gray-600 dark:text-gray-400">
                      {formatDay(swap.set.startsAt)} ·{" "}
                      {formatTime(swap.set.startsAt)} · requested by{" "}
                      {swap.user.name}
                    </p>
                    {swap.reason && (
                      <p className="mt-1 text-sm italic text-gray-500 dark:text-gray-400">
                        “{swap.reason}”
                      </p>
                    )}
                  </div>
                  <CardActions>
                    <Button
                      size="sm"
                      variant="secondary"
                      onClick={() => setDetailSetId(swap.set.id)}
                    >
                      Details
                    </Button>
                    {busyId === swap.id ? (
                      <LoadingDots className="text-indigo-700 dark:text-indigo-400" />
                    ) : (
                      <>
                        {/* "Not me" — the request stays open to everyone
                            else, so this only clears MY list and tells the
                            person who asked. Sits left of Take so the
                            affirmative action keeps the end of the row. */}
                        <Button
                          size="sm"
                          variant="secondary"
                          onClick={() =>
                            setDeclining({
                              id: swap.id,
                              kind: "cover",
                              proposer: swap.user.name,
                            })
                          }
                        >
                          Decline
                        </Button>
                        <Button size="sm" onClick={() => takeSwap(swap.id)}>
                          Take this set
                        </Button>
                      </>
                    )}
                  </CardActions>
                </Card>
              </li>
            ))}
          </ul>
        )}

        {/* My OWN slots mid-handoff: cover offered, swap in progress, or taken
            and waiting on an admin. They sit here rather than under Pending
            because none of them is waiting on me. */}
        {inFlight.length > 0 && (
          <ul className="mt-3 space-y-3">
            {inFlight.map((a) => (
              <li key={a.id} {...rowProps(a.set.id)}>
                <AssignmentRow
                  a={a}
                  busy={busyId === a.id}
                  busyAction={busyId === a.id ? busyAction : null}
                  showOrgChips={showOrgChips}
                  onDetails={() => setDetailSetId(a.set.id)}
                  onRequestCover={() => setCoverForId(a.id)}
                  onSwap={() => setSwapAssignment(a)}
                  onAct={act}
                  onCancelSwap={cancelSwap}
                />
              </li>
            ))}
          </ul>
        )}
      </section>

      {/* ── 2. Pending — waiting on me ───────────────────────────────── */}
      <section>
        <SectionHeading title="Pending" count={pending.length}>
          {pendingTotal > 0 && (
            <Button
              onClick={confirmAll}
              disabled={confirmingAll}
              aria-label="Confirm all pending"
            >
              {confirmingAll ? (
                <LoadingDots size="sm" label="Confirming" />
              ) : (
                `Confirm all pending (${pendingTotal})`
              )}
            </Button>
          )}
        </SectionHeading>
        {pending.length === 0 ? (
          <EmptySection />
        ) : (
          <ul className="space-y-3">
            {pending.map((a) => (
              <li key={a.id} {...rowProps(a.set.id)}>
                <AssignmentRow
                  a={a}
                  busy={busyId === a.id}
                  busyAction={busyId === a.id ? busyAction : null}
                  showOrgChips={showOrgChips}
                  onDetails={() => setDetailSetId(a.set.id)}
                  onRequestCover={() => setCoverForId(a.id)}
                  onSwap={() => setSwapAssignment(a)}
                  onAct={act}
                  onCancelSwap={cancelSwap}
                />
              </li>
            ))}
          </ul>
        )}
      </section>

      {/* ── 3. Confirmed — settled, and exportable ───────────────────── */}
      <section>
        <SectionHeading title="Confirmed" count={confirmed.length}>
          {/* Plain link download: the browser sends session cookies along.
              Hidden on phones — no .ics export on narrow screens — and hidden
              with nothing confirmed, where it would only ever hand back an
              empty calendar. */}
          {confirmed.length > 0 && (
            <a href="/api/export" download className="hidden sm:block">
              <Button variant="secondary">Export all my sets (.ics)</Button>
            </a>
          )}
        </SectionHeading>
        {confirmed.length === 0 ? (
          <EmptySection />
        ) : (
          <ul className="space-y-3">
            {confirmed.map((a) => (
              <li key={a.id} {...rowProps(a.set.id)}>
                <AssignmentRow
                  a={a}
                  busy={busyId === a.id}
                  busyAction={busyId === a.id ? busyAction : null}
                  showOrgChips={showOrgChips}
                  onDetails={() => setDetailSetId(a.set.id)}
                  onRequestCover={() => setCoverForId(a.id)}
                  onSwap={() => setSwapAssignment(a)}
                  onAct={act}
                  onCancelSwap={cancelSwap}
                />
              </li>
            ))}
          </ul>
        )}
      </section>

      {/* Roster modal opened by any "Details" button. Admin powers are per set
          (only admins of the set's org can edit); everyone else sees it
          read-only. */}
      <SetDetailModal
        set={detailSet}
        onClose={() => setDetailSetId(null)}
        currentUserId={myId}
        isAdmin={isAdminOf(detailSet?.org?.id)}
        users={detailSet?.org ? adminUsersByOrg[detailSet.org.id] ?? [] : []}
        onChanged={reload}
      />

      {/* Targeted-swap picker opened by a "Swap" button. */}
      <SwapModal
        assignment={swapAssignment}
        onClose={() => setSwapAssignment(null)}
        onProposed={reload}
      />

      {/* "Request cover" reason prompt. */}
      <RequestCoverModal
        open={coverForId !== null}
        onClose={() => setCoverForId(null)}
        busy={busyId === coverForId}
        // Closes only once the PATCH is through, so the dots stay in the
        // dialog you pressed rather than on a row that reappears behind it.
        onConfirm={async (reason) => {
          const id = coverForId;
          if (!id) return;
          await act(id, "requestSwap", reason);
          setCoverForId(null);
        }}
      />

      {/* Decline prompt, shared by both kinds of handoff: the note is optional
          and rides along to whoever was waiting on the answer. Closes only
          once the POST is through, same as above. */}
      <DeclineSwapModal
        open={declining !== null}
        onClose={() => setDeclining(null)}
        busy={busyId === declining?.id}
        kind={declining?.kind}
        proposer={declining?.proposer}
        onConfirm={confirmDecline}
      />
    </div>
  );
}

// What an empty section says. One word, because the section heading beside it
// already carries a 0 — a sentence explaining what isn't there was three lines
// of reassurance the count had already given.
function EmptySection() {
  return <p className="text-sm text-gray-500 dark:text-gray-400">None.</p>;
}

// A section label plus whatever controls belong to that section. Deliberately
// quiet — these divide one page into three, so they're a small uppercase tag
// over a rule rather than three competing page titles.
// The longest section title. Rendered invisibly inside every heading to give
// them all one width — see the sizer in SectionHeading.
const WIDEST_TITLE = "Covers / Swaps";

function SectionHeading({
  title,
  count,
  children,
}: {
  title: string;
  // Every section shows one, including a zero — "0" is information ("nothing
  // here"), and a heading that sometimes has a badge and sometimes doesn't
  // makes the three read as different kinds of thing. Omitted counts as 0.
  count?: number;
  children?: ReactNode;
}) {
  return (
    <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
      {/* A rule under the label, ending in the same place for all three
          headings — but only as long as it has to be: an invisible copy of the
          LONGEST title sits in the label cell of every heading, so the rule
          measures itself against that rather than a hardcoded width. Rename a
          section and the alignment still holds. */}
      <h2 className="inline-flex items-center gap-4 border-b border-gray-300 pb-1.5 text-sm font-semibold uppercase tracking-wider text-gray-700 dark:border-gray-600 dark:text-gray-400">
        {/* Sizer and real title stack in one grid cell — the cell is as wide as
            the wider of the two, which is always the sizer. */}
        <span className="grid">
          <span
            aria-hidden
            className="invisible col-start-1 row-start-1 whitespace-nowrap"
          >
            {WIDEST_TITLE}
          </span>
          <span className="col-start-1 row-start-1 truncate">{title}</span>
        </span>
        {/* min-w so a one- and a two-digit count are the same width, and the
            rules still end together. */}
        <span className="inline-flex min-w-7 shrink-0 items-center justify-center rounded-full bg-gray-100 px-1.5 py-0.5 text-xs font-semibold tabular-nums text-gray-600 dark:bg-gray-700 dark:text-gray-300">
          {count ?? 0}
        </span>
      </h2>
      {children && <div className="flex items-center gap-2">{children}</div>}
    </div>
  );
}

// One of my assignments. Its actions come from its STATUS, not from the
// section it's listed in, so a row means the same thing wherever it lands.
function AssignmentRow({
  a,
  busy,
  busyAction,
  showOrgChips,
  onDetails,
  onRequestCover,
  onSwap,
  onAct,
  onCancelSwap,
}: {
  a: ApiMyAssignment;
  busy: boolean;
  // The action this row is running, or null. Drives WHICH button shows dots.
  busyAction: string | null;
  showOrgChips: boolean;
  onDetails: () => void;
  onRequestCover: () => void;
  onSwap: () => void;
  onAct: (assignmentId: string, action: string) => void;
  onCancelSwap: (proposalId: string) => void;
}) {
  return (
    // The whole row is the way into the set — there's no "Details" button any
    // more. On a hover-capable device it glows to say so (Tailwind's `hover:`
    // is already media-gated, so touch screens don't get a stuck highlight).
    // Enter/Space match the click for keyboard users.
    <Card
      role="button"
      tabIndex={0}
      onClick={onDetails}
      onKeyDown={(e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          onDetails();
        }
      }}
      className="flex cursor-pointer flex-wrap items-center justify-between gap-3 transition
        hover:border-indigo-300 hover:shadow-md hover:shadow-indigo-500/20
        focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500
        dark:hover:border-indigo-500 dark:hover:shadow-indigo-400/20"
    >
      <div>
        {/* Status chip rides up here next to the team/org chip so the action
            row below can't overflow the card on phones. */}
        <p className="flex flex-wrap items-center gap-2 font-semibold">
          {a.set.label ?? "Worship Set"} — {roleLabel(a.role)}
          {showOrgChips && a.set.org && <OrgChip name={a.set.org.name} />}
          <StatusBadge status={a.status} />
        </p>
        <p className="text-sm text-gray-600 dark:text-gray-400">
          {formatDay(a.set.startsAt)} · {formatTime(a.set.startsAt)}
        </p>
      </div>
      {/* The actions keep their own jobs: a click here must not also open the
          details modal behind them. */}
      <CardActions
        onClick={(e) => e.stopPropagation()}
      >
        {a.status === "PENDING_APPROVAL" ? (
          // Taken/accepted, now frozen until an admin approves it.
          <span className="text-xs text-gray-500 dark:text-gray-400">
            Waiting for admin approval
          </span>
        ) : a.status === "PENDING_SWAP" ? (
          // Frozen mid-trade: the requester can withdraw; the recipient acts
          // from the proposal card in this same section.
          a.pendingSwap?.isRequester ? (
            <Button
              size="sm"
              variant="secondary"
              onClick={() => onCancelSwap(a.pendingSwap!.proposalId)}
              loading={busyAction === "cancelSwap"}
            >
              Cancel swap
            </Button>
          ) : (
            <span className="text-xs text-gray-500 dark:text-gray-400">
              Respond above ↑
            </span>
          )
        ) : (
          <>
            {a.status !== "SWAP_REQUESTED" ? (
              <>
                {/* No dots here: the reason prompt stays up through the
                    PATCH and wears them itself. */}
                <Button
                  size="sm"
                  variant="secondary"
                  onClick={onRequestCover}
                  disabled={busy}
                >
                  Request cover
                </Button>
                {/* Targeted trade with a specific person's set. The request
                    itself is made inside the swap modal, so this one only ever
                    goes quiet while another action on the row runs. */}
                <Button
                  size="sm"
                  variant="secondary"
                  onClick={onSwap}
                  disabled={busy}
                >
                  Swap
                </Button>
              </>
            ) : (
              <Button
                size="sm"
                variant="secondary"
                onClick={() => onAct(a.id, "cancelSwap")}
                loading={busyAction === "cancelSwap"}
              >
                Cancel cover request
              </Button>
            )}
            {/* Confirm sits last so the primary action is rightmost. */}
            {a.status === "PENDING" && (
              <Button
                size="sm"
                onClick={() => onAct(a.id, "confirm")}
                loading={busyAction === "confirm"}
                disabled={busy}
              >
                Confirm
              </Button>
            )}
          </>
        )}
        {/* Per-set .ics download (confirmed sets only). */}
        {a.status === "CONFIRMED" && (
          <ExportIcsButton
            href={`/api/export/${a.set.id}`}
            label="Export this set (.ics)"
            size="sm"
          />
        )}
      </CardActions>
    </Card>
  );
}

// "Cover" or "Swap", leading every card in the Covers / Swaps section. The two
// ask for different answers — a cover is first-come to anyone who plays the
// role, a swap is a trade aimed at you alone — and the section mixes them, so
// which one you're looking at can't be left to the sentence that follows.
function KindChip({ kind }: { kind: DeclineKind }) {
  return kind === "swap" ? (
    <Badge tone="indigo">Swap</Badge>
  ) : (
    <Badge tone="blue">Cover</Badge>
  );
}

// Small pill naming a set's org — shown only in "All orgs" view when the
// user belongs to more than one.
function OrgChip({ name }: { name: string }) {
  return (
    <span className="inline-flex items-center rounded-full bg-indigo-50 px-2 py-0.5 text-xs font-medium text-indigo-700 dark:bg-indigo-900/40 dark:text-indigo-300">
      {name}
    </span>
  );
}
