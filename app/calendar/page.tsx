"use client";
// Calendar tab (default): a full month calendar with every set shown as a
// clickable slot chip (click → team roster modal) and .ics export. "See my
// sets" expands a resizable sidebar listing the sets I'm on (see MySetsPanel).
// The open set is mirrored in the URL as ?set=<id>, so its modal is the single
// source of truth: link a set (copy the URL) and it reopens straight to that
// set's roster.
//
// Admins also get "Preview Mode" (desktop only — it lives in the month grid's
// toolbar, which phones don't render): pick which set types to show, and the
// Create tab's review workspace opens over the sets that ALREADY exist, so a
// whole season's rosters read (and edit) as one screen. Edits are staged in the
// browser and only reach the calendar on "Save Changes", which pushes each
// changed set's roster diff through PATCH /api/admin/sets/:id/roster.
import { actingOrgId } from "@/lib/orgBranding";
import { useSession } from "next-auth/react";
import dynamic from "next/dynamic";
import { usePathname, useSearchParams } from "next/navigation";
import { Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import Banner from "@/components/common/Banner";
import LoadFailed from "@/components/common/LoadFailed";
import Modal from "@/components/common/Modal";
import Button from "@/components/common/Button";
import Select from "@/components/common/Select";
import { usePullToRefresh } from "@/components/PullToRefresh";
import { usePageLoading } from "@/components/LoadingProvider";
import { useOnceTrue } from "@/components/useOnceTrue";
import CalendarMonth from "@/components/CalendarMonth";
import { mergeSetWindows, missingRanges, unionRange } from "@/lib/sets";
import SetDetailModal from "@/components/SetDetailModal";
import CreateSetModal from "@/components/CreateSetModal";
import MySetsPanel from "@/components/MySetsPanel";
import ExportModal from "@/components/ExportModal";
import PreviewModeModal from "@/components/PreviewModeModal";
import DraftsModal from "@/components/DraftsModal";
import ShieldIcon from "@/components/common/ShieldIcon";
import type { SetTypeColors } from "@/components/SetTypePicker";
import { useCalendarScreen } from "@/components/assistant/screens/calendar";
import { SWAPS_CHANGED_EVENT } from "@/components/Navbar";
import { ORGS_CHANGED_EVENT, useOrgs } from "@/components/OrgProvider";
import { fetchJsonArray, orgHeaders } from "@/lib/api";
import {
  CALENDAR_WINDOW_AHEAD_DAYS,
  SETS_WINDOW_MAX_DAYS,
} from "@/lib/constants";
import { toYmd } from "@/lib/dates";
import { keepPage, keptPage, pageKey, unlessSame } from "@/lib/pageCache";
import { SET_PARAM } from "@/lib/setLink";
import { replaceUrl } from "@/lib/urlParam";
import { setStatus, type SetStatus } from "@/lib/setStatus";
import {
  applyDraftSets,
  buildPreviewPlan,
  previewCandidates,
  previewSaves,
  previewSetTypes,
} from "@/lib/calendarPreview";
import type { DraftSummary } from "@/lib/drafts";
import {
  DRAFT_PARAM,
  draftForSlug,
  draftSearch,
  draftSlug,
} from "@/lib/draftLink";
import { isPreviewWidth } from "@/lib/layout";
import type {
  ApiAdminUser,
  ApiSet,
  ApiSetTemplate,
  ApiSwapRequest,
  ApiTeam,
  StagedPlan,
  StagedSet,
} from "@/lib/types";

// The review workspace is the biggest thing this page can open and most visits
// never do, so its code waits until Preview Mode is opened or linked to
// (`workspaceNeeded`).
const StagedScheduleModal = dynamic(
  () => import("@/components/StagedScheduleModal")
);

const MS_PER_DAY = 24 * 60 * 60 * 1000;

// Sidebar resize bounds. Dragging the divider so the panel would be narrower
// than MIN_PANEL_WIDTH closes it (drag all the way right to dismiss).
const MIN_PANEL_WIDTH = 220;
const maxPanelWidth = () =>
  typeof window === "undefined" ? 600 : Math.round(window.innerWidth * 0.6);

/**
 * The days whose sets a month's view needs. The grid draws spillover days from
 * the neighbouring months, so a week is padded on each side or those chips
 * would be missing.
 */
function daysAroundMonth(firstOfMonth: Date): { start: number; end: number } {
  const y = firstOfMonth.getFullYear();
  const m = firstOfMonth.getMonth();
  return {
    start: new Date(y, m, -7).getTime(),
    end: new Date(y, m + 1, 7).getTime(),
  };
}

// useSearchParams() must sit under a Suspense boundary, so the page export
// just wraps the real component in one (see app/login/page.tsx).
export default function CalendarPage() {
  return (
    <Suspense>
      <CalendarView />
    </Suspense>
  );
}

function CalendarView() {
  const { data: session } = useSession();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  // Org context: the navbar switcher's view filter ("all" or one org), and
  // which orgs I administer (gates the admin affordances per set).
  const { orgs, viewOrgId, setViewOrg, adminOrgId, isAdminOf, isAdminAny } =
    useOrgs();
  const isAdmin = isAdminAny;

  // Coming back to this tab starts from what it last showed, while the sets are
  // asked for again. Not when a link names a set or a draft: whether that one
  // exists has to be judged on the real answer.
  const cacheKey = pageKey("/calendar", session?.user?.id, viewOrgId);
  const [lastShown] = useState(() =>
    searchParams.has(SET_PARAM) || searchParams.has(DRAFT_PARAM)
      ? undefined
      : keptPage<{ sets: ApiSet[]; swaps: ApiSwapRequest[] }>(cacheKey)
  );
  const [sets, setSets] = useState<ApiSet[] | null>(lastShown?.sets ?? null);
  // Cover requests the current user could take (already instrument-filtered by
  // /api/swaps). Powers the "you can cover this" hover popover on the calendar.
  const [takeableSwaps, setTakeableSwaps] = useState<ApiSwapRequest[]>(
    lastShown?.swaps ?? []
  );
  // The open set is derived from the URL's ?set=<id>, not its own state — that
  // way the URL and the modal can never drift apart.
  const selectedSetId = searchParams.get(SET_PARAM);
  const selectedSet = useMemo(
    () => (selectedSetId ? sets?.find((s) => s.id === selectedSetId) ?? null : null),
    [sets, selectedSetId]
  );
  // Deep-link plumbing (see the effects below): the month a linked set pushes
  // the grid to, why a link couldn't be opened, which ids have already been
  // looked up, and which were opened by a click rather than a link.
  const [linkedMonth, setLinkedMonth] = useState<Date | null>(null);
  const [linkError, setLinkError] = useState("");
  const resolvedLinks = useRef<Set<string>>(new Set());
  const clickedSetIds = useRef<Set<string>>(new Set());
  // ?draft=<slug>: the plan a link names (see the effect below), and the three
  // one-shot guards it needs — which slugs have already been followed, and
  // whether the two things a link has to fetch have been asked for.
  const linkedDraftSlug = searchParams.get(DRAFT_PARAM);
  const followedDraftLinks = useRef<Set<string>>(new Set());
  const askedPreviewRefs = useRef(false);
  const askedLinkedDrafts = useRef(false);
  // `openDraft` is defined past the early return below, so the effect that
  // follows a link holds it here instead.
  const openDraftRef = useRef<(id: string) => void>(() => {});
  // Day whose inline "+" (admin) create form is open, or null.
  const [createDate, setCreateDate] = useState<Date | null>(null);
  const [panelOpen, setPanelOpen] = useState(false);
  // Whether the export dialog (range picker + .ics/Excel) is open.
  const [exportOpen, setExportOpen] = useState(false);
  // ── Preview Mode (admin) ──────────────────────────────────────────────
  // Step 1 (the set-type picker) is open, and step 2's staged plan once
  // "See preview" builds it. `previewRefs` holds the recurring sets + team
  // catalogs the preview needs; they're fetched on the FIRST open rather than
  // with the page, since most visits never open this.
  const [previewOpen, setPreviewOpen] = useState(false);
  const [previewRefs, setPreviewRefs] = useState<{
    orgId: string;
    templates: ApiSetTemplate[];
    teams: ApiTeam[];
  } | null>(null);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [previewPlan, setPreviewPlan] = useState<StagedPlan | null>(null);
  // The calendar as it stands, which "Save Changes" diffs against. Normally
  // identical to the plan's own sets, but a REOPENED draft starts the
  // workspace from rosters that are already edits — diffing those against
  // themselves would read every seat as an addition and leave the people the
  // draft replaced sitting where they were.
  const [previewBase, setPreviewBase] = useState<StagedSet[] | null>(null);
  const [previewColors, setPreviewColors] = useState<SetTypeColors>({});
  // A "Save Changes" from the preview is in flight.
  const [previewSaving, setPreviewSaving] = useState(false);
  // Why the last preview save was refused, shown in its confirm dialog.
  const [previewError, setPreviewError] = useState("");
  // Preview Mode's own saved drafts (mode=preview — the generate flow's five
  // are a separate pile). Read when step 1 opens rather than with the page:
  // most calendar visits never reach Preview Mode at all.
  const [drafts, setDrafts] = useState<DraftSummary[]>([]);
  const [draftsOpen, setDraftsOpen] = useState(false);
  const [draftBusyId, setDraftBusyId] = useState<string | null>(null);
  // The draft this preview was opened FROM: its name prefills the save dialog
  // and the autosave writes back into it rather than the recovery slot.
  const [openedDraft, setOpenedDraft] = useState<{
    id: string;
    name: string | null;
  } | null>(null);
  // Sets a draft named that are no longer on the calendar. Said once, in a
  // dialog over the workspace, because a roster that silently didn't come back
  // is the one thing an admin would never think to check.
  const [draftMissing, setDraftMissing] = useState(0);
  // Whether this org's draft list has been read yet. `drafts` being empty is a
  // real answer ("no saved plans"), so it can't double as "not asked" — and a
  // ?draft= link has to know the difference before it says a slug is dead.
  const [draftsLoaded, setDraftsLoaded] = useState(false);
  // Step 1 is open, or a link or a draft is heading straight for step 2.
  const workspaceNeeded = useOnceTrue(
    previewOpen || draftsOpen || !!linkedDraftSlug || !!previewPlan
  );
  // Sidebar width; defaults to ~30% of the screen once mounted.
  const [panelWidth, setPanelWidth] = useState(420);
  // Per-org admin user lists (assignment dropdowns are scoped to the open
  // set's org; the person filter merges all of them).
  const [adminUsersByOrg, setAdminUsersByOrg] = useState<
    Record<string, ApiAdminUser[]>
  >({});
  // Calendar filters, both dropdowns. `filter` ("Show sets for"): "" = all
  // sets; "team:<teamId>" = one team's sets (anyone can pick these); otherwise
  // a userId — "My sets" for everyone, and admins can also pick any person.
  // statusFilter: "all" or one SetStatus.
  // The date window /api/sets is fetched with. It only ever WIDENS as you page
  // into months outside it, so paging back and forth inside the loaded range
  // refetches nothing. Kept in ms so the comparisons below are plain numbers.
  //
  // The opening window is deliberately lopsided. Forward, it's three months —
  // enough for the tab you just opened plus the planning anyone actually does,
  // and it grows if you scroll past it. Backward, it's exactly what the grid
  // asks for as it opens (handleViewMonthChange), so that opening the page is
  // one request for sets and not a second one for the days just before it.
  const [setsWindow, setSetsWindow] = useState(() => {
    const now = new Date();
    return {
      start: daysAroundMonth(now).start,
      end: now.getTime() + CALENDAR_WINDOW_AHEAD_DAYS * MS_PER_DAY,
    };
  });

  const [filter, setFilter] = useState("");
  const [statusFilter, setStatusFilter] = useState<SetStatus | "all">("all");

  // Switching the org view recreates refetchSets and re-runs its effect, so two
  // fetches can be in flight at once. Tag each with an id and let only the
  // latest commit — otherwise a slow "All orgs" response can land after (and
  // clobber) a newer per-org one, leaving the wrong org's sets on screen.
  const setsReqId = useRef(0);

  // The last full load of the window didn't arrive.
  const [loadFailed, setLoadFailed] = useState(false);

  // The span actually fetched so far, and the org view it was fetched for.
  // Widening the window then only has to ask for the days beyond this, rather
  // than re-downloading months already on screen. A ref, not state: it records
  // what has happened, and nothing renders from it.
  const loadedRef = useRef<{
    scope: string;
    start: number;
    end: number;
  } | null>(null);

  const fetchRange = useCallback(
    (start: number, end: number, onFail?: () => void) => {
      const orgParam = viewOrgId === "all" ? `?` : `?orgId=${viewOrgId}&`;
      const range = `from=${toYmd(new Date(start))}&to=${toYmd(new Date(end))}`;
      return fetchJsonArray<ApiSet>(`/api/sets${orgParam}${range}`, undefined, onFail);
    },
    [viewOrgId]
  );

  // The whole window, replacing what's on screen. The honest reload: mount, an
  // org switch, pull-to-refresh, and after any mutation — every case where
  // rows already held may have CHANGED, not just cases wanting more of them.
  const refetchSets = useCallback(async () => {
    // Wait until the org context has loaded before fetching. viewOrgId starts
    // at its "all" default and only settles to the persisted org once /api/orgs
    // resolves; fetching before then would fire once with the wrong scope and
    // again after it settles. `orgs` in the deps re-runs this the moment it does.
    if (!orgs) return;
    const reqId = ++setsReqId.current;
    const { start, end } = setsWindow;
    let failed = false;
    const [fresh, swaps] = await Promise.all([
      fetchRange(start, end, () => {
        failed = true;
      }),
      // /api/swaps has no window — open covers are always "upcoming" and the
      // list is small, so it's fetched whole regardless of the month in view.
      fetchJsonArray<ApiSwapRequest>(
        viewOrgId === "all" ? "/api/swaps" : `/api/swaps?orgId=${viewOrgId}`
      ),
    ]);
    if (reqId !== setsReqId.current) return; // superseded by a newer refetch
    // Nothing arrived: keep what's on screen and say so, rather than drawing
    // an empty month.
    setLoadFailed(failed);
    if (failed) {
      setSets((shown) => shown ?? []);
      return;
    }
    loadedRef.current = { scope: viewOrgId, start, end };
    keepPage(cacheKey, { sets: fresh, swaps });
    setSets((shown) => unlessSame(shown, fresh));
    setTakeableSwaps((shown) => unlessSame(shown, swaps));
  }, [orgs, viewOrgId, setsWindow, fetchRange, cacheKey]);

  // The org Preview Mode works in. Recurring sets and role catalogs are per
  // org, so the preview is always ONE org's: the one being viewed when that's
  // an org I administer, else my admin org (the Create tab's).
  const previewOrgId = actingOrgId(viewOrgId, adminOrgId, isAdminOf);
  // Named on the button when I administer more than one org, so "which org
  // will this preview?" is never a guess — under "All" it's my admin org.
  const adminOrgCount = (orgs ?? []).filter((o) => o.isAdmin).length;
  const previewOrgName =
    adminOrgCount > 1 ? orgs?.find((o) => o.id === previewOrgId)?.name : undefined;

  // Open step 1, fetching that org's recurring sets + teams the first time
  // (and again whenever the preview org changes).
  const reloadDrafts = useCallback(async () => {
    if (!previewOrgId) return;
    const res = await fetch("/api/admin/drafts?mode=preview", {
      headers: orgHeaders(previewOrgId),
    }).catch(() => null);
    setDrafts(res?.ok ? await res.json() : []);
    setDraftsLoaded(true);
  }, [previewOrgId]);

  // The recurring sets + team catalogs Preview Mode reads. Split out from
  // `openPreview` because a ?draft= link needs them without the picker: it is
  // going straight to the workspace.
  const loadPreviewRefs = useCallback(async () => {
    if (!previewOrgId || previewRefs?.orgId === previewOrgId) return;
    setPreviewLoading(true);
    try {
      const [templates, teams] = await Promise.all([
        fetchJsonArray<ApiSetTemplate>("/api/admin/templates", {
          headers: orgHeaders(previewOrgId),
        }),
        fetchJsonArray<ApiTeam>(`/api/teams?orgId=${previewOrgId}`),
      ]);
      setPreviewRefs({ orgId: previewOrgId, templates, teams });
    } finally {
      setPreviewLoading(false);
    }
  }, [previewOrgId, previewRefs]);

  const openPreview = useCallback(async () => {
    setPreviewOpen(true);
    void reloadDrafts();
    await loadPreviewRefs();
  }, [loadPreviewRefs, reloadDrafts]);

  // Confirm one of my assignments straight from its calendar hover popover
  // (same PATCH as MySetsPanel; fires SWAPS_CHANGED_EVENT so the navbar dot
  // refreshes).
  const confirmAssignment = useCallback(
    async (assignmentId: string) => {
      await fetch(`/api/assignments/${assignmentId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "confirm" }),
      });
      await refetchSets();
      window.dispatchEvent(new Event(SWAPS_CHANGED_EVENT));
    },
    [refetchSets]
  );

  // Open a set: mirror its id into the URL so the modal can be linked/shared.
  // The id is remembered as a CLICK, because a set opened from the grid already
  // has its month on screen — only a set that arrived as a link moves the view
  // (see the deep-link effects below).
  const selectSet = useCallback(
    (set: ApiSet) => {
      clickedSetIds.current.add(set.id);
      replaceUrl(`${pathname}?${SET_PARAM}=${encodeURIComponent(set.id)}`);
    },
    [pathname]
  );

  // Paging the month grid: widen the fetch window to cover the new month if it
  // isn't already loaded. Returning the SAME object when it's already covered
  // keeps refetchSets stable, so arrowing around inside the loaded range costs
  // no requests. When the union would exceed what the endpoint will serve, the
  // start slides forward — dropping old history rather than the month you're
  // looking at, which is what would otherwise re-create the empty-month wall.
  const loadMonth = useCallback((firstOfMonth: Date) => {
    const { start: gridStart, end: gridEnd } = daysAroundMonth(firstOfMonth);
    setSetsWindow((w) => {
      let start = Math.min(w.start, gridStart);
      const end = Math.max(w.end, gridEnd);
      if (start === w.start && end === w.end) return w; // already covered
      const maxSpan = SETS_WINDOW_MAX_DAYS * MS_PER_DAY;
      if (end - start > maxSpan) start = end - maxSpan;
      return { start, end };
    });
  }, []);
  // The month in the grid's heading, noted for the assistant. A ref: nothing
  // here draws from it.
  const shownMonth = useRef(new Date());
  const handleViewMonthChange = useCallback(
    (firstOfMonth: Date) => {
      shownMonth.current = firstOfMonth;
      loadMonth(firstOfMonth);
    },
    [loadMonth]
  );

  // Close the modal by dropping ?set from the URL. Through `replaceUrl`, not
  // `router.replace`, which drops a navigation to the pathname already on
  // screen and left a linked set's modal with no way out — see lib/urlParam.ts.
  const closeSet = useCallback(() => {
    replaceUrl(pathname);
  }, [pathname]);

  // Mirror the open draft into ?draft=<slug>, or clear it. Through
  // `draftSearch` so a ?set= link on the same URL survives either way.
  //
  // Writing the slug is NOT following a link, so it's marked as followed
  // first: the deep-link effect below reads the same param, and a plan that
  // had just been opened or saved would otherwise be re-opened by the page's
  // own write — which closed the Drafts list out from under whoever was
  // looking at it.
  const setDraftParam = useCallback(
    (slug: string | null) => {
      if (slug) followedDraftLinks.current.add(slug);
      replaceUrl(`${pathname}${draftSearch(searchParams.toString(), slug)}`);
    },
    [pathname, searchParams]
  );

  // ── ?set=<id> deep links ──────────────────────────────────────────────
  // A link can name a set this page hasn't loaded: one outside the fetch window
  // (a Slack DM about a set months out) or one in an org the view filter is
  // hiding. Ask the server where that set is, then move the page to it — switch
  // the org view, widen the window — and let the ordinary fetch bring it in.
  // The modal still opens from `sets`, so the open set has one source of truth.
  useEffect(() => {
    if (!selectedSetId || sets === null) return; // wait for the first load
    if (sets.some((s) => s.id === selectedSetId)) return; // already here
    if (resolvedLinks.current.has(selectedSetId)) return; // asked once already
    resolvedLinks.current.add(selectedSetId);
    let cancelled = false;
    (async () => {
      const res = await fetch(`/api/sets/${selectedSetId}`);
      if (cancelled) return;
      if (!res.ok) {
        // A 404 covers both "gone" and "not yours to see" — the endpoint
        // deliberately doesn't say which.
        setLinkError(
          "That set couldn't be opened. It may have been deleted, or it isn't one you can see."
        );
        return;
      }
      const linked: ApiSet = await res.json();
      if (cancelled) return;
      const when = new Date(linked.startsAt);
      // A link wins over the org filter — otherwise the modal never opens and
      // nothing on screen explains why.
      if (linked.org && viewOrgId !== "all" && linked.org.id !== viewOrgId) {
        setViewOrg(linked.org.id);
      }
      loadMonth(new Date(when.getFullYear(), when.getMonth(), 1));
    })().catch(() => {
      if (!cancelled) setLinkError("That set couldn't be loaded — try again.");
    });
    return () => {
      cancelled = true;
    };
  }, [selectedSetId, sets, viewOrgId, setViewOrg, loadMonth]);

  // Move the grid to a LINKED set's month, so closing the modal leaves you
  // looking at the set you followed rather than at today. Clicks are exempt:
  // their month is already the one on screen.
  useEffect(() => {
    if (!selectedSetId || clickedSetIds.current.has(selectedSetId)) return;
    const linked = sets?.find((s) => s.id === selectedSetId);
    if (!linked) return; // not loaded yet — the effect above is fetching it
    const when = new Date(linked.startsAt);
    // A fresh object each time: CalendarMonth honours a REQUEST rather than a
    // month, so re-asking for the same month after paging away still works.
    setLinkedMonth(new Date(when.getFullYear(), when.getMonth(), 1));
  }, [selectedSetId, sets]);

  // A fresh ?set= gets a fresh chance to report its own problem.
  useEffect(() => setLinkError(""), [selectedSetId]);

  useEffect(() => {
    const loaded = loadedRef.current;

    // Same org view, and the window has only grown: ask for the NEW DAYS and
    // fold them in. Paging into next month used to re-download every month
    // already on screen, and the bill grew with each step up to the 400-day cap.
    if (loaded && loaded.scope === viewOrgId) {
      const gaps = missingRanges(loaded, setsWindow);
      if (gaps.length === 0) return; // already covered — ask for nothing

      let cancelled = false;
      void (async () => {
        const batches = await Promise.all(
          gaps.map((gap) => fetchRange(gap.start, gap.end))
        );
        if (cancelled) return;
        // Record the UNION: the window slides forward at the 400-day cap, and
        // sets fetched before it slid are still held.
        loadedRef.current = {
          scope: viewOrgId,
          ...unionRange(loaded, setsWindow),
        };
        setSets((prev) => mergeSetWindows(prev ?? [], batches.flat()));
      })();
      return () => {
        cancelled = true;
      };
    }

    // First load, or the org view changed — everything, from scratch.
    refetchSets();
  }, [orgs, viewOrgId, setsWindow, fetchRange, refetchSets]);

  // Joining a new org (navbar "Add an org…") widens the "All orgs" view.
  //
  // Its OWN effect on purpose. This listener used to live at the end of the
  // one above, which meant it was only ever registered on the full-load path:
  // once the first load had happened every re-run took the gap path, returned
  // early, and left no listener at all — the previous run's cleanup having
  // already removed it. Joining an org then changed nothing on screen until a
  // reload. Registration must not depend on which branch a fetch takes.
  useEffect(() => {
    window.addEventListener(ORGS_CHANGED_EVENT, refetchSets);
    return () => window.removeEventListener(ORGS_CHANGED_EVENT, refetchSets);
  }, [refetchSets]);

  // Pulling down on a phone refetches this tab in place.
  usePullToRefresh(refetchSets);

  // One admin-users fetch per org I admin (the header names the org).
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
    setPanelWidth(Math.round(window.innerWidth * 0.3));
  }, []);

  // Drag the divider to resize. The sidebar is flush to the viewport's right
  // edge, so its width is just (viewport width − pointer x).
  const startResize = (e: React.PointerEvent) => {
    e.preventDefault();
    const endResize = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", endResize);
      document.body.style.userSelect = "";
      document.body.style.cursor = "";
    };
    const onMove = (ev: PointerEvent) => {
      const next = window.innerWidth - ev.clientX;
      // Dragged past the minimum toward the right edge → close the sidebar.
      if (next < MIN_PANEL_WIDTH) {
        setPanelOpen(false);
        endResize();
        return;
      }
      setPanelWidth(Math.min(next, maxPanelWidth()));
    };
    document.body.style.userSelect = "none";
    document.body.style.cursor = "col-resize";
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", endResize);
  };

  const myId = session?.user?.id;

  // Preview Mode's raw material: the upcoming sets the calendar has loaded for
  // the preview org, and the set types they fall into (one row per recurring
  // set, plus "Other"). Deliberately NOT run through the page's filters — the
  // picker in the dialog is this view's filter.
  //
  // Memoised because both walk every loaded set, and because the second is a
  // PROP of the preview dialog, whose "everything ticked" default re-fires
  // when the array's identity changes. Up here with the other hooks, not down
  // with the render helpers: everything below `if (!sets)` is past an early
  // return, where a hook would run on some renders and not others.
  const previewSets = useMemo(
    () => (sets && previewOrgId ? previewCandidates(sets, previewOrgId) : []),
    [sets, previewOrgId]
  );
  const previewTypes = useMemo(
    () => previewSetTypes(previewSets, previewRefs?.templates ?? []),
    [previewSets, previewRefs?.templates]
  );

  // ── ?draft=<slug> deep links ──────────────────────────────────────────
  // A draft's link is a slug of its NAME, so it reads as something in a
  // message rather than a cuid. Following one needs more than a ?set= link
  // does: Preview Mode's refs (the recurring sets and team catalogs), the
  // draft list to resolve the slug against, and the calendar itself, since a
  // draft is laid over the sets as they stand. So the effect waits for all
  // three and asks for what's missing, then opens the draft exactly ONCE —
  // running twice would throw away whatever has been edited since.
  //
  // It runs on every render (openDraft isn't memoized), so each step is also
  // guarded by a ref: without that, the frames while a fetch is in flight
  // would each start another one. And it has to sit ABOVE the `if (!sets)`
  // return below with the rest of the hooks, which is why it reaches `openDraft`
  // through a ref rather than calling it directly.
  useEffect(() => {
    const slug = linkedDraftSlug;
    if (!slug || !previewOrgId || sets === null) return;
    if (followedDraftLinks.current.has(slug)) return;
    // A draft link exists to be pasted into a message, so it WILL be opened on
    // a phone. The workspace can't be shown there (see PREVIEW_MIN_WIDTH), and
    // the Preview Mode button is simply absent at this width, so this is the
    // one way in that has to turn someone away itself — silently ignoring the
    // link would look like the link was broken. Checked BEFORE the three
    // fetches below, which are only worth making for a screen that can show
    // what they're for.
    if (!isPreviewWidth()) {
      followedDraftLinks.current.add(slug);
      setLinkError(
        "This plan is too wide for a phone screen. Open the link on a computer or tablet to see it."
      );
      return;
    }
    if (previewRefs?.orgId !== previewOrgId) {
      if (askedPreviewRefs.current) return;
      askedPreviewRefs.current = true;
      void loadPreviewRefs();
      return;
    }
    if (!draftsLoaded) {
      if (askedLinkedDrafts.current) return;
      askedLinkedDrafts.current = true;
      void reloadDrafts();
      return;
    }
    followedDraftLinks.current.add(slug);
    const match = draftForSlug(slug, drafts);
    if (match) openDraftRef.current(match.id);
    else
      setLinkError(
        "That draft link doesn't match a saved plan — it may have been renamed or deleted."
      );
  });

  // What the assistant may see and do here. `startPreview` is defined past the
  // early return below, so it is reached through a ref, as `openDraft` is.
  const startPreviewRef = useRef<(sets: ApiSet[]) => Promise<void>>(async () => {});
  useCalendarScreen({
    sets,
    myId,
    people: Object.values(adminUsersByOrg).flat(),
    filter,
    setFilter,
    status: statusFilter,
    setStatus: setStatusFilter,
    showMonth: setLinkedMonth,
    loadMonth,
    shownMonth,
    canPreview: !!previewOrgId,
    previewSets: previewRefs?.orgId === previewOrgId ? previewSets : null,
    loadPreview: loadPreviewRefs,
    startPreview: startPreviewRef,
    refresh: refetchSets,
  });

  usePageLoading(!sets);
  if (!sets) return null;

  // Apply the "Show sets for" filter (by team or by person) AND a status match
  // (statusFilter = "all" matches every status). filter = "" shows everything.
  const visibleSets = sets.filter((s) => {
    if (filter.startsWith("team:")) {
      // Team filter: only sets belonging to the chosen team.
      if ((s.teamId ?? s.team?.id) !== filter.slice("team:".length))
        return false;
    } else if (filter) {
      // Person filter: only sets the chosen user is assigned to.
      if (!s.assignments.some((a) => a.user.id === filter)) return false;
    }
    if (statusFilter !== "all" && setStatus(s) !== statusFilter) return false;
    return true;
  });

  // Teams to offer in the "Show sets for" dropdown — every distinct team that
  // has a set in view (derived from the loaded sets, so it naturally follows
  // the org view without a separate fetch). Sorted by name.
  const teamSeen = new Set<string>();
  const filterTeams = sets
    .flatMap((s) => (s.team ? [s.team] : []))
    .filter((t) => {
      if (teamSeen.has(t.id)) return false;
      teamSeen.add(t.id);
      return true;
    })
    .sort((a, b) => a.name.localeCompare(b.name));

  // People the admin person-filter can pick — every member across my admin
  // orgs (deduped), except the current user (covered by "My sets").
  const seen = new Set<string>();
  const otherPeople = Object.values(adminUsersByOrg)
    .flat()
    .filter((u) => {
      if (u.id === myId || seen.has(u.id)) return false;
      seen.add(u.id);
      return true;
    })
    .sort((a, b) => a.name.localeCompare(b.name));

  // "Save Changes" in the preview (after its batch confirm): every EDITED set's
  // roster diff, plus any MD it changed, goes to PUT /api/admin/sets/roster in
  // ONE request, applied as one transaction — so a failure leaves the calendar
  // exactly as it was and the preview open to retry. Sets the admin didn't
  // touch produce no diff and aren't sent. The server applies each MD after
  // its roster, which re-derives the MD as a side effect.
  const savePreview = async (edited: StagedSet[]) => {
    if (!previewPlan) return;
    const saves = previewSaves(previewBase ?? previewPlan.sets, edited);
    if (saves.length === 0) return;
    setPreviewSaving(true);
    setPreviewError("");
    try {
      const res = await fetch("/api/admin/sets/roster", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          sets: saves.map(({ setId, ops, ...md }) => ({ setId, ...ops, ...md })),
        }),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => null);
        setPreviewError(data?.error ?? "Couldn't save these changes.");
        return;
      }
      // These rosters are on the calendar now, so the draft they came from is
      // spent: leaving it in the list would offer an admin a plan that has
      // already happened, and reopening it later would re-impose rosters
      // people have moved on from.
      if (openedDraft) await deleteDraft(openedDraft.id);
      setPreviewPlan(null);
      setPreviewBase(null);
      setOpenedDraft(null);
      setDraftParam(null);
      await refetchSets();
    } catch {
      setPreviewError("Couldn't save these changes.");
    } finally {
      setPreviewSaving(false);
    }
  };

  // Step 1 → step 2: turn the picked types into the staged plan the review
  // workspace reads. The staging itself is local, but the plan also needs the
  // BASELINE its "Auto schedule" fills against — the load tallies, who's booked
  // near the window, and what the scheduling rules read from outside it (a
  // LIMIT rule's other bookings, a SAME_PLAYER rule's partner set). The
  // generate flow ships that inside its plan; nothing is generated here, so we
  // fetch it.
  //
  // Fetched BEFORE the workspace opens, not folded in after: it resets its
  // staged edits whenever the `plan` prop changes identity, so a late arrival
  // would throw away whatever the admin had already done. Step 1 shows its own
  // "still loading" state meanwhile. A failed fetch opens the preview anyway —
  // a from-zero fill is worse than this one, but it beats not opening.
  const fetchBaseline = async (
    staged: StagedSet[]
  ): Promise<StagedPlan["baseline"] | undefined> => {
    if (staged.length === 0 || !previewOrgId) return undefined;
    const times = staged.map((s) => new Date(s.startsAt).getTime());
    const from = new Date(Math.min(...times)).toISOString();
    const to = new Date(Math.max(...times)).toISOString();
    setPreviewLoading(true);
    try {
      const res = await fetch(
        `/api/admin/schedule-baseline?from=${from}&to=${to}`,
        { headers: orgHeaders(previewOrgId) }
      );
      if (res.ok) return (await res.json())?.baseline ?? undefined;
    } catch {
      // Leave it undefined — see above.
    } finally {
      setPreviewLoading(false);
    }
    return undefined;
  };

  const startPreview = async (
    typeIds: string[],
    colors: SetTypeColors,
    from: ApiSet[] = previewSets
  ) => {
    const staged = buildPreviewPlan(
      from,
      previewRefs?.templates ?? [],
      typeIds
    );
    const baseline = await fetchBaseline(staged.sets);
    setOpenedDraft(null);
    setPreviewBase(staged.sets);
    setPreviewPlan(baseline ? { ...staged, baseline } : staged);
    setPreviewColors(colors);
    setPreviewOpen(false);
  };

  startPreviewRef.current = (from) =>
    startPreview(
      previewTypes.map((t) => t.id),
      {},
      from
    );

  /**
   * Park the open preview. Mirrors the Create tab's saver, with mode=preview so
   * these never mix with generate drafts: a preview opened FROM a draft is
   * PATCHed back into it, a fresh one autosaves into this org's preview
   * recovery slot, and a deliberate save takes one of its five keep-slots.
   */
  const saveDraft = async (
    plan: StagedPlan,
    name: string | null,
    silent: boolean
  ): Promise<boolean> => {
    if (!previewOrgId) return false;
    const headers = {
      "Content-Type": "application/json",
      ...orgHeaders(previewOrgId),
    };
    // An autosave sends only the plan, so it can never blank a chosen name.
    const body = silent ? { plan } : { plan, name };
    const res = openedDraft
      ? await fetch(`/api/admin/drafts/${openedDraft.id}`, {
          method: "PATCH",
          headers,
          body: JSON.stringify(body),
        })
      : await fetch("/api/admin/drafts", {
          method: "POST",
          headers,
          body: JSON.stringify({ ...body, mode: "preview", isRecovery: silent }),
        });
    if (!res.ok) {
      // The autosave stays quiet, including at the limit — but it reports the
      // miss back, so the "last saved" stamp never claims a save that didn't
      // happen.
      if (silent) return false;
      const data = await res.json().catch(() => null);
      throw new Error(data?.error ?? "Could not save the draft.");
    }
    const saved = await res.json().catch(() => null);
    // A deliberate save becomes the draft we're now in, so a second Save Draft
    // replaces it rather than spending another slot.
    if (!silent && saved?.id) setOpenedDraft({ id: saved.id, name: saved.name });
    if (saved?.id) {
      const next = [saved, ...drafts.filter((d) => d.id !== saved.id)];
      setDrafts(next);
      // Naming a plan names its link, so a deliberate save re-points the URL.
      // An autosave doesn't: the recovery slot is a safety net, not a plan
      // anyone would send someone else.
      if (!silent) setDraftParam(draftSlug(saved, next));
    }
    return true;
  };

  /**
   * Open a saved roster back into the workspace. The draft is laid over the
   * calendar AS IT STANDS NOW (applyDraftSets) rather than reopened as it was
   * saved: the sets it names have gone on living, and a diff computed against
   * stale rows would be a diff against a calendar that no longer exists.
   */
  const openDraft = async (id: string) => {
    if (!previewOrgId) return;
    setDraftBusyId(id);
    try {
      const res = await fetch(`/api/admin/drafts/${id}`, {
        headers: orgHeaders(previewOrgId),
      });
      if (!res.ok) return;
      const data = await res.json();
      const saved = data.plan as StagedPlan;
      // Every type, not the picker's selection: the draft itself says which
      // sets matter, and leaving its sets out would silently drop rosters.
      const current = buildPreviewPlan(
        previewSets,
        previewRefs?.templates ?? [],
        previewTypes.map((t) => t.id)
      );
      const { sets: merged, missing } = applyDraftSets(
        current.sets,
        saved.sets ?? []
      );
      const baseline = await fetchBaseline(merged);
      setOpenedDraft({ id: data.id, name: data.name });
      setDraftMissing(missing.length);
      // The LIVE rosters stay the save diff's base — `merged` is where the
      // admin starts editing, not what the calendar currently holds.
      setPreviewBase(current.sets);
      setPreviewPlan({ ...current, sets: merged, ...(baseline ? { baseline } : {}) });
      setDraftsOpen(false);
      setPreviewOpen(false);
      // The URL now names this plan, so the workspace can be linked to.
      setDraftParam(draftSlug({ id: data.id, name: data.name, isRecovery: data.isRecovery }, drafts));
    } finally {
      setDraftBusyId(null);
    }
  };

  openDraftRef.current = (id: string) => void openDraft(id);

  const deleteDraft = async (id: string) => {
    if (!previewOrgId) return;
    await fetch(`/api/admin/drafts/${id}`, {
      method: "DELETE",
      headers: orgHeaders(previewOrgId),
    });
    // The draft we're editing just went away — stop writing back into it, and
    // drop the link that named it.
    if (openedDraft?.id === id) setDraftParam(null);
    setOpenedDraft((current) => (current?.id === id ? null : current));
    setDrafts((current) => current.filter((draft) => draft.id !== id));
  };


  // Header + calendar. Rendered either centered (panel closed) or as the
  // flex-1 left side that the sidebar pushes over (panel open).
  const mainColumn = (
    <div className="flex min-w-0 flex-1 flex-col gap-4">
      {/* Screen-reader page title — the visual layout leads with the filters. */}
      <h1 className="sr-only">Calendar</h1>
      {/* Filters (by person + set status) with the actions pushed to the right,
          all bottom-aligned so the buttons line up with the dropdowns. */}
      <div className="flex flex-wrap items-end gap-3">
        <div className="w-52">
          <Select
            label="Show sets for"
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
          >
            <option value="">All sets</option>
            {myId && <option value={myId}>My sets</option>}
            {/* Team filters first, grouped so they read as a distinct block.
                Anyone can filter by team — teams no longer gate visibility. */}
            {filterTeams.length > 0 && (
              <optgroup label="Teams">
                {filterTeams.map((t) => (
                  <option key={t.id} value={`team:${t.id}`}>
                    {t.name}
                  </option>
                ))}
              </optgroup>
            )}
            {/* Per-person filter stays admin-only. */}
            {isAdmin && otherPeople.length > 0 && (
              <optgroup label="People">
                {otherPeople.map((u) => (
                  <option key={u.id} value={u.id}>
                    {u.name}
                  </option>
                ))}
              </optgroup>
            )}
          </Select>
        </div>
        <div className="w-52">
          <Select
            label="Set status"
            value={statusFilter}
            onChange={(e) =>
              setStatusFilter(e.target.value as SetStatus | "all")
            }
          >
            <option value="all">All statuses</option>
            <option value="understaffed">Needs people</option>
            <option value="confirmed">Confirmed</option>
            <option value="unconfirmed">Unconfirmed</option>
            <option value="cover">Cover requested</option>
          </Select>
        </div>

        {/* Actions: right-aligned, bottom-aligned with the dropdown controls. */}
        <div className="ml-auto flex items-center gap-2">
          {/* Admin-only, and desktop-only for free: this whole toolbar lives
              inside the md+ month-grid column (phones get MySetsPanel alone).
              Amber + shield is how the app marks admin surfaces. */}
          {isAdmin && (
            <Button variant="admin" onClick={openPreview}>
              <ShieldIcon />
              Preview Mode
              {previewOrgName && <span className="font-normal opacity-80">· {previewOrgName}</span>}
            </Button>
          )}
          {/* Opens the export dialog (range picker + .ics/Excel). An export
              glyph, not a chevron: nothing drops down from this button — it
              opens a dialog — and a down-arrow promised a menu that was never
              there. */}
          <Button variant="secondary" onClick={() => setExportOpen(true)}>
            Export
            <ExportIcon />
          </Button>
          {/* Rightmost: expands the "My sets" sidebar. */}
          <Button
            onClick={() => setPanelOpen((open) => !open)}
            aria-expanded={panelOpen}
          >
            Upcoming Sets
            <ExpanderChevron open={panelOpen} />
          </Button>
        </div>
      </div>

      {/* The month calendar fills the leftover height; it scrolls internally
          rather than growing the page. Click any slot chip for its full team. */}
      <div className="min-h-0 flex-1">
        <CalendarMonth
          sets={visibleSets}
          myId={myId}
          onSelectSet={selectSet}
          onConfirm={confirmAssignment}
          takeableSwaps={takeableSwaps}
          isAdmin={isAdmin}
          onCreateOnDay={setCreateDate}
          onViewMonthChange={handleViewMonthChange}
          focusMonth={linkedMonth}
        />
      </div>
    </div>
  );

  return (
    <>
      {/* A ?set= link that couldn't be opened says so — otherwise following a
          dead link just shows the calendar, with nothing to explain why. */}
      {linkError && (
        <Banner tone="amber" onDismiss={() => setLinkError("")}>
          {linkError}
        </Banner>
      )}
      {loadFailed && (
        <div className="mb-4">
          <LoadFailed onRetry={refetchSets} />
        </div>
      )}

      {/* Mobile: the month grid is far too dense for a phone and the resize
          sidebar needs a pointer, so we drop both and show just the "My sets"
          list (tap a set for its full roster / to confirm / request cover).
          The panel brings its own heading + sort control; no .ics export on
          phones. */}
      <div className="md:hidden">
        <MySetsPanel
          sets={sets}
          myId={myId}
          onSelectSet={selectSet}
          onChanged={refetchSets}
        />
      </div>

      {/* Desktop (md+): the full month calendar, with the optional resizable
          "My sets" sidebar. Each layout is capped to the viewport height so the
          page itself never scrolls — the calendar (and the open sidebar) scroll
          inside themselves instead. */}
      <div className="hidden md:block">
        {/* With the panel open the row breaks out of the centered <main> to the
            full window, so the sidebar is a true quarter of the screen and
            pushes the calendar over (from `lg`; a tablet's margins are too thin
            to be worth it). One tree either way: the calendar stays mounted, on
            the month it was on, as the panel comes and goes. The fixed height +
            items-stretch make the panel column (and its divider) span the full
            available height. */}
        <div
          className={`flex h-[calc(100dvh-var(--app-header-h)-3rem)] min-h-0 ${
            panelOpen ? "lg:relative lg:left-1/2 lg:w-screen lg:-translate-x-1/2 lg:px-6" : ""
          }`}
        >
          {mainColumn}
          {panelOpen && (
            <>
              <PanelDivider onPointerDown={startResize} />
              <MySetsPanel
                width={panelWidth}
                sets={sets}
                myId={myId}
                onSelectSet={selectSet}
                onChanged={refetchSets}
              />
            </>
          )}
        </div>
      </div>

      {/* Admin powers inside the modal are PER SET: only admins of the set's
          org can edit it, and the assignment dropdowns list that org's
          members. */}
      <SetDetailModal
        set={selectedSet}
        onClose={closeSet}
        currentUserId={myId}
        isAdmin={isAdminOf(selectedSet?.org?.id)}
        users={
          selectedSet?.org ? adminUsersByOrg[selectedSet.org.id] ?? [] : []
        }
        onChanged={refetchSets}
      />

      <CreateSetModal
        date={createDate}
        onClose={() => setCreateDate(null)}
        onCreated={refetchSets}
      />

      {/* Export dialog. It receives the on-screen (already filtered) sets and
          layers a look-ahead range on top before building the .ics/.xlsx. */}
      <ExportModal
        open={exportOpen}
        onClose={() => setExportOpen(false)}
        sets={visibleSets}
      />

      {/* Preview Mode, step 1: which set types to draw (+ their tints). */}
      <PreviewModeModal
        open={previewOpen}
        orgName={previewOrgName}
        setTypes={previewTypes}
        loading={previewLoading}
        draftCount={drafts.length}
        onOpenDrafts={() => setDraftsOpen(true)}
        onPreview={startPreview}
        onClose={() => setPreviewOpen(false)}
      />

      {/* The saved rosters for this org, opened or deleted in place — the same
          list the Create tab uses, reading this workspace's own drafts. */}
      <DraftsModal
        open={draftsOpen}
        drafts={drafts}
        busyId={draftBusyId}
        onOpenDraft={openDraft}
        onDelete={deleteDraft}
        onClose={() => setDraftsOpen(false)}
      />

      {/* Step 2: the Create tab's review workspace, opened over the real
          rosters. Edits stay local until "Save Changes" (onApply) writes the
          diff back; leaving with unsaved edits asks first, inside the modal. */}
      {workspaceNeeded && (
        <StagedScheduleModal
          plan={previewPlan}
          mode="preview"
          orgId={previewOrgId}
          users={adminUsersByOrg[previewOrgId] ?? []}
          teams={previewRefs?.teams ?? []}
          colors={previewColors}
          busy={previewSaving}
          onApply={savePreview}
          applyError={previewError}
          onSaveDraft={saveDraft}
          openedDraft={openedDraft}
          drafts={drafts}
          onDeleteDraft={deleteDraft}
          onClose={() => {
            setPreviewPlan(null);
            setPreviewBase(null);
            setPreviewError("");
            setOpenedDraft(null);
            setDraftParam(null);
          }}
        />
      )}

      {/* A draft can outlive the sets it was about. Saying so once, over the
          workspace, is the only way an admin would learn that a roster they
          expected back isn't there — the restored plan itself looks complete. */}
      <Modal
        open={draftMissing > 0}
        title="Some sets are gone"
        onClose={() => setDraftMissing(0)}
        footer={<Button onClick={() => setDraftMissing(0)}>Close</Button>}
      >
        <p className="text-sm text-gray-600 dark:text-gray-400">
          {draftMissing === 1
            ? "One set in this draft is no longer on the calendar, so its roster couldn't be restored."
            : `${draftMissing} sets in this draft are no longer on the calendar, so their rosters couldn't be restored.`}{" "}
          Everything else is here and nothing has been saved yet.
        </p>
      </Modal>
    </>
  );
}

// An arrow leaving a tray — the standard "export" glyph, and honest about what
// the button does in a way a dropdown chevron wasn't.
function ExportIcon() {
  return (
    <svg
      viewBox="0 0 20 20"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      className="h-4 w-4"
    >
      <path d="M10 13V3M7 6l3-3 3 3" />
      <path d="M4 12v4a1 1 0 0 0 1 1h10a1 1 0 0 0 1-1v-4" />
    </svg>
  );
}

// Full-height draggable divider between the calendar and the sidebar. The
// mx-4 gives equal breathing room on both sides; the thin line is centered in
// the grab area and highlights on hover.
function PanelDivider({
  onPointerDown,
}: {
  onPointerDown: (e: React.PointerEvent) => void;
}) {
  return (
    <div
      onPointerDown={onPointerDown}
      role="separator"
      aria-orientation="vertical"
      aria-label="Resize sidebar"
      className="group relative mx-4 w-1 shrink-0 cursor-col-resize"
    >
      <div className="absolute inset-y-0 left-1/2 w-px -translate-x-1/2 bg-gray-200 transition-colors group-hover:bg-indigo-400 dark:bg-gray-700 dark:group-hover:bg-indigo-500" />
    </div>
  );
}

// Chevron on the expander button: points left (‹) to invite opening the
// sidebar, and right (›) to collapse it once open.
function ExpanderChevron({ open }: { open: boolean }) {
  return (
    <svg
      viewBox="0 0 20 20"
      fill="none"
      aria-hidden="true"
      className={`h-4 w-4 transition-transform ${open ? "" : "rotate-180"}`}
    >
      <path
        d="M7.5 5l5 5-5 5"
        stroke="currentColor"
        strokeWidth="1.75"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}
