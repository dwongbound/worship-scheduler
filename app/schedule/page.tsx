"use client";
// Availabilities tab: tell the scheduler when you're NOT free.
//
// Two stacked sections, in the order the questions actually arrive:
//   1. Requests — one card per availability request across every org, each
//      showing whether you still owe an answer. Picking one doesn't navigate:
//      it LENSES the calendar below onto that request's window (rings its days,
//      dims the rest) and puts Submit on the card. A Todo / All switch decides
//      which cards are listed; Todo (the default) hides the ones you've already
//      answered, so the section reads as a to-do list.
//   2. My availability — the standing picture that ANSWERS those requests: the
//      calendar (click/drag to block whole days), the deletable list of blocks,
//      and the only form that creates them (a specific date/range, or weekly
//      recurring — any weekdays × any time windows in one go).
//
// The two are one page rather than two tabs on purpose: a request is answered
// out of the same blocks section 2 manages, so separating them would mean
// flipping back and forth to answer confidently. Blocks are global to the
// person — they apply to every org and every request.
import { FormEvent, useCallback, useEffect, useState } from "react";
import AvailabilityCalendar from "@/components/AvailabilityCalendar";
import AvailabilityWeekView from "@/components/AvailabilityWeekView";
import WeekStrip from "@/components/WeekStrip";
import AttentionDot from "@/components/common/AttentionDot";
import Badge from "@/components/common/Badge";
import Banner from "@/components/common/Banner";
import Button from "@/components/common/Button";
import Card from "@/components/common/Card";
import Checkbox from "@/components/common/Checkbox";
import DateSelect, { toYmd } from "@/components/common/DateSelect";
import InfoTooltip from "@/components/common/InfoTooltip";
import Input from "@/components/common/Input";
import LoadingDots from "@/components/common/LoadingDots";
import { useSession } from "next-auth/react";
import { usePageLoading } from "@/components/LoadingProvider";
import { keepPage, keptPage, pageKey, unlessSame } from "@/lib/pageCache";
import { usePullToRefresh } from "@/components/PullToRefresh";
import Modal from "@/components/common/Modal";
import Select from "@/components/common/Select";
import { useAvailabilityScreen } from "@/components/assistant/screens/availability";
import { AVAILABILITY_CHANGED_EVENT } from "@/components/Navbar";
import {
  applyDayEdit,
  blockedDaysInRange,
  dayBlockLevel,
  expandRecurringBlocks,
  listedBlocks,
  mergeWindows,
  isOptimisticId,
  weeksFromToday,
} from "@/lib/availability";
import GoogleImportModal from "@/components/GoogleImportModal";
import { DAY_LABELS } from "@/lib/constants";
import {
  dateRangeLabel,
  minutesToTimeLabel,
  shortDateLabel,
  timeStringToMinutes,
} from "@/lib/dates";
import { importNotice } from "@/lib/googleBusy";
import type { ApiAvailabilityRequest, ApiUnavailability } from "@/lib/types";

// My completion status for one request. The row persists once touched:
// completedAt = null means currently marked "not submitted"; `edited` is true
// once it's been re-submitted after an unsubmit.
/** Everything the page draws, as GET /api/availability last answered it. */
interface MyAvailability {
  entries: ApiUnavailability[];
  requests: ApiAvailabilityRequest[];
  responses: AvailabilityResponse[];
  googleImport: boolean;
}

/** The first request that still owes an answer, or "" when none does. */
function firstOwed(data: MyAvailability): string {
  const owed = data.requests.find(
    (r) =>
      !data.responses.some((x) => x.requestId === r.id && x.completedAt)
  );
  return owed?.id ?? "";
}

interface AvailabilityResponse {
  requestId: string;
  completedAt: string | null;
  edited: boolean;
  // Free text left with the submission ("away the first weekend"), or null.
  // Admins read it in the Create tab's availability status panel.
  note: string | null;
}

// Longest note the submit-confirmation modal accepts. Mirrors the cap the
// complete endpoint enforces — keep the two in step.
const MAX_RESPONSE_NOTE = 500;

// Convenience presets so "all Tuesday mornings" is one click.
const TIME_PRESETS = [
  { label: "All day", start: 0, end: 24 * 60 },
  { label: "Morning (6am–12pm)", start: 360, end: 720 },
  { label: "Afternoon (12pm–5pm)", start: 720, end: 1020 },
  { label: "Evening (5pm–10pm)", start: 1020, end: 1320 },
  { label: "Custom", start: -1, end: -1 },
];

// The two exclusive presets. Each already defines the whole window on its own
// — "All day" IS every hour, "Custom" is one span picked by hand — so ticking
// either replaces whatever else was ticked.
// Morning/Afternoon/Evening are the ones that stack with each other.
//
// The rows that aren't in play are greyed, but they are NOT disabled: clicking
// one is how you switch groups (tick "Morning" under "All day" and All day
// drops out, Morning comes on, and All day is the greyed one now). Disabling
// them meant untick-then-tick for a move that reads as one.
const CUSTOM_PRESET = TIME_PRESETS.findIndex((p) => p.start === -1);
const ALL_DAY_PRESET = TIME_PRESETS.findIndex(
  (p) => p.start === 0 && p.end === 24 * 60
);
const EXCLUSIVE_PRESETS = [ALL_DAY_PRESET, CUSTOM_PRESET];

// How long a recurring block keeps repeating. "Forever" is the default; the
// others stamp a stop date (endDate) on each block, and "Time Range" also
// stamps a first day (startDate) so the repeat doesn't start until then —
// that's what a term-time or a trip away looks like.
type RepeatMode = "forever" | "weeks" | "until" | "range";
const REPEAT_OPTIONS: { value: RepeatMode; label: string }[] = [
  { value: "forever", label: "Forever" },
  { value: "weeks", label: "For a number of weeks" },
  { value: "until", label: "Until a date" },
  { value: "range", label: "Time Range" },
];

// Human label for a request in summaries (the short form: name if it has
// one), prefixed with its org — requests from ALL my orgs mix in one list.
function requestLabel(r: ApiAvailabilityRequest): string {
  const base = r.name || dateRangeLabel(r.startDate, r.endDate);
  return r.org ? `${r.org.name}: ${base}` : base;
}

// Tab styling for the "Block out times" recurring/specific switch. An underline
// rather than a filled pill: it sits directly under the panel's own title, so
// it should read as chrome the way the calendar's header does, not as a control
// competing with the chips below it.
function blockKindClass(active: boolean): string {
  return `-mb-px whitespace-nowrap border-b-2 px-3 py-2.5 text-sm font-medium transition-colors ${
    active
      ? "border-indigo-600 text-indigo-700 dark:border-indigo-400 dark:text-indigo-300"
      : "border-transparent text-gray-500 hover:border-gray-300 hover:text-gray-700 dark:text-gray-400 dark:hover:border-gray-600 dark:hover:text-gray-200"
  }`;
}

// One half of the Requests "Todo / All" switch. Same bordered-box-with-
// dividers shape as the weekday strip below, so the page has one segmented
// look rather than a second style of small filter.
function requestTabClass(active: boolean): string {
  return `flex items-center gap-1.5 border-l border-gray-300 px-3 py-1.5 text-sm font-medium transition-colors first:border-l-0 dark:border-gray-600 ${
    active
      ? "bg-indigo-600 text-white"
      : "text-gray-600 hover:bg-gray-100 dark:text-gray-300 dark:hover:bg-gray-700"
  }`;
}

// One cell of the weekday strip. The seven live inside a single bordered box
// with hairline dividers, so the control reads as one field in a form of
// fields — and echoes the calendar's day grid — instead of seven loose pills.
function dayCellClass(active: boolean): string {
  return `flex-1 border-l border-gray-300 py-2 text-sm font-medium transition-colors first:border-l-0 dark:border-gray-600 ${
    active
      ? "bg-indigo-600 text-white"
      : "text-gray-600 hover:bg-gray-100 dark:text-gray-300 dark:hover:bg-gray-700"
  }`;
}

// Add/remove one value from a multi-select list.
function toggled(values: number[], value: number): number[] {
  return values.includes(value)
    ? values.filter((v) => v !== value)
    : [...values, value];
}

// The time-of-day picker, shared by both block kinds. These are independent
// windows you tick — a checkbox list says that plainly, where a row of pills
// left "All day" looking like a peer of "Morning" instead of the superset it
// is. Custom carries its own From/To inline on its row.
function TimeWindowPicker({
  selected,
  onToggle,
  customStart,
  customEnd,
  onCustomStart,
  onCustomEnd,
}: {
  selected: number[];
  onToggle: (index: number) => void;
  customStart: string;
  customEnd: string;
  onCustomStart: (value: string) => void;
  onCustomEnd: (value: string) => void;
}) {
  // Which group is in effect, so the other one can be greyed (still clickable —
  // see EXCLUSIVE_PRESETS). `find`, not a truthiness check: "All day" is index 0.
  const activeExclusive = selected.find((i) => EXCLUSIVE_PRESETS.includes(i));
  const hasPartOfDay = selected.some((i) => !EXCLUSIVE_PRESETS.includes(i));
  // An exclusive preset greys everything else; a part-of-day pick greys the two
  // exclusive ones. Nothing ticked greys nothing — every row is equally open.
  const isMuted = (i: number) =>
    activeExclusive !== undefined
      ? i !== activeExclusive
      : hasPartOfDay && EXCLUSIVE_PRESETS.includes(i);
  return (
    <fieldset>
      <legend className="mb-1.5 block text-sm font-medium text-gray-700 dark:text-gray-300">
        Times
      </legend>
      <div className="space-y-2">
        {TIME_PRESETS.map((preset, i) => {
          const isCustom = i === CUSTOM_PRESET;
          return (
            <div
              key={preset.label}
              // Wraps so Custom's From/To drop to their own line on a narrow
              // phone rather than squeezing the two fields to nothing.
              className="flex flex-wrap items-center gap-x-3 gap-y-2"
            >
              <Checkbox
                label={preset.label}
                checked={selected.includes(i)}
                // Greyed, not disabled: clicking it is how you switch groups.
                muted={isMuted(i)}
                // Five short text options with nothing else in the row — the
                // label is the obvious thing to aim at, especially on a phone.
                // Custom's From/To sit outside the label and are unaffected.
                rowTarget
                onChange={() => onToggle(i)}
              />
              {isCustom && selected.includes(i) && (
                // type="time" is what hands a phone its native time picker
                // (iOS's wheel, Android's dial) — nothing here overrides it.
                // (The 16px-on-phones rule that pairs with it lives in Input.)
                <span className="flex items-center gap-2 text-sm text-gray-500 dark:text-gray-400">
                  <Input
                    label="From"
                    hideLabel
                    type="time"
                    value={customStart}
                    onChange={(e) => onCustomStart(e.target.value)}
                    className="w-auto py-1.5 sm:py-1"
                  />
                  to
                  <Input
                    label="To"
                    hideLabel
                    type="time"
                    value={customEnd}
                    onChange={(e) => onCustomEnd(e.target.value)}
                    className="w-auto py-1.5 sm:py-1"
                  />
                </span>
              )}
            </div>
          );
        })}
      </div>
    </fieldset>
  );
}

export default function SchedulePage() {
  // Coming back to this tab starts from what it last showed, while it is asked
  // for again. Availability isn't split by org, so neither is what's kept.
  const { data: session } = useSession();
  const cacheKey = pageKey("/schedule", session?.user?.id, "all");
  const [lastShown] = useState(() => keptPage<MyAvailability>(cacheKey));
  const [entries, setEntries] = useState<ApiUnavailability[] | null>(
    lastShown?.entries ?? null
  );
  const [requests, setRequests] = useState<ApiAvailabilityRequest[]>(
    lastShown?.requests ?? []
  );
  const [responses, setResponses] = useState<AvailabilityResponse[]>(
    lastShown?.responses ?? []
  );
  // The TimeRange the specific-blocks section is currently focused on.
  const [selectedRequestId, setSelectedRequestId] = useState<string>(
    lastShown ? firstOwed(lastShown) : ""
  );
  // Which requests the list shows. "todo" is the default because this section
  // is a to-do list first — once you've answered a request it's history, and
  // leaving it in the list only makes the ones you still owe harder to find.
  const [requestFilter, setRequestFilter] = useState<"todo" | "all">("todo");
  // Which control is mid-update (inline dots) — never a full-page loader.
  const [busyAction, setBusyAction] = useState<
    "specific" | "complete" | "block" | null
  >(null);
  const [busyEntryId, setBusyEntryId] = useState<string | null>(null);
  // Submit opens a confirmation modal summarizing the days you'll be marked
  // unavailable for the selected request before it's actually sent.
  const [confirmOpen, setConfirmOpen] = useState(false);
  // The note typed in the submit-confirmation modal. Seeded from whatever was
  // sent last time each time the modal opens, so re-submitting edits the note
  // rather than silently starting over.
  const [responseNote, setResponseNote] = useState("");

  // Inline error for the "Block out times" form (e.g. duplicate recurring).
  const [blockError, setBlockError] = useState<string | null>(null);
  // The form's good news (as opposed to blockError): what an add actually did
  // when it wasn't simply a new block — today, re-booking days you'd freed.
  const [blockNote, setBlockNote] = useState<string | null>(null);

  // Unified "Block out times" form: a one-off specific date/range OR a weekly
  // recurring block. Both share the time-of-day picker.
  const [blockKind, setBlockKind] = useState<"specific" | "recurring">("specific");
  // Recurring is multi-select on both axes: any set of weekdays crossed with
  // any set of time windows, so "Mon–Fri mornings + afternoons" is one submit.
  const [daysOfWeek, setDaysOfWeek] = useState<number[]>([2]); // Tuesday
  // Starts EMPTY: picking the window is part of describing the block, and
  // pre-ticking "All day" meant the widest possible block was one careless
  // submit away (and read as already-answered when it wasn't).
  const [presetIndexes, setPresetIndexes] = useState<number[]>([]);
  // How long the recurring blocks keep repeating: forever (default), a number
  // of weeks from today, up to a date you pick, or across a range of dates.
  const [repeats, setRepeats] = useState<RepeatMode>("forever");
  const [repeatWeeks, setRepeatWeeks] = useState("4");
  const [repeatUntil, setRepeatUntil] = useState("");
  // "Time Range": the first and last days the weekly block repeats.
  const [repeatFrom, setRepeatFrom] = useState("");
  const [repeatTo, setRepeatTo] = useState("");
  const [customStart, setCustomStart] = useState("09:00");
  const [customEnd, setCustomEnd] = useState("12:00");
  const [blockStart, setBlockStart] = useState(""); // specific range start
  const [blockEnd, setBlockEnd] = useState(""); // "" = single day

  // Month (which days) or week (which hours) — the week view is where an
  // import from Google Calendar is checked against the real calendar.
  const [view, setView] = useState<"month" | "week">("month");
  // Whether this deployment offers "Import from Google Calendar" at all.
  const [googleImport, setGoogleImport] = useState(
    lastShown?.googleImport ?? false
  );
  // What the last import did, shown once it's done.
  const [notice, setNotice] = useState<ReturnType<typeof importNotice>>(null);
  // Which request's import modal is open. The import is a screen now — pick
  // the calendars, preview what they'd block, then write it.
  const [importFor, setImportFor] = useState<string | null>(null);

  // Coming back from Google (lib/googleAvailability.ts). `connected` means the
  // permission was just granted and nothing was imported: REOPEN the modal on
  // the request it was for, so the consent screen returns to the picker rather
  // than looking like the app restarting. Anything else is a notice. The
  // params are then dropped so a reload doesn't announce it twice.
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const status = params.get("gcalImport");
    const requestId = params.get("request");
    const result = importNotice(status);
    if (!status) return;
    if (status === "connected") {
      if (requestId) {
        setSelectedRequestId(requestId);
        setImportFor(requestId);
      }
    } else {
      if (!result) return;
      setNotice(result);
      if (requestId) setSelectedRequestId(requestId);
      setView("week");
    }
    params.delete("gcalImport");
    params.delete("request");
    const rest = params.toString();
    window.history.replaceState(null, "", `${window.location.pathname}${rest ? `?${rest}` : ""}`);
  }, []);

  const reload = useCallback(async () => {
    // On any error, fall back to empty state so the page renders instead of
    // hanging on the loader forever.
    try {
      const res = await fetch("/api/availability");
      const data = res.ok ? await res.json() : {};
      const fresh: MyAvailability = {
        entries: data.entries ?? [],
        requests: data.requests ?? [],
        responses: data.responses ?? [],
        googleImport: !!data.googleImport,
      };
      keepPage(cacheKey, fresh);
      setEntries((shown) => unlessSame(shown, fresh.entries));
      setRequests((shown) => unlessSame(shown, fresh.requests));
      setResponses((shown) => unlessSame(shown, fresh.responses));
      setGoogleImport(fresh.googleImport);
      // Open on the first request that still owes an answer — that's what
      // someone came here to do. Everything already sent (or nothing asked)
      // means no filter at all: the calendar shows the whole picture.
      // Whatever is picked already stays picked.
      setSelectedRequestId((prev) => prev || firstOwed(fresh));
    } catch {
      setEntries([]);
      setRequests([]);
      setResponses([]);
    }
  }, [cacheKey]);

  useEffect(() => {
    reload();
  }, [reload]);

  // Pulling down on a phone refetches this tab in place.
  usePullToRefresh(reload);
  // What the assistant may see and do here, and the day it last asked for.
  const focusDay = useAvailabilityScreen({
    ready: !!entries,
    view,
    setView,
    requestFilter,
    setRequestFilter,
    requests,
    refresh: reload,
  });

  // Pick/unpick one time window. An exclusive preset ("All day" / "Custom")
  // replaces the whole selection; a part-of-day one stacks with its peers and
  // evicts any exclusive preset that was on — that eviction is what makes the
  // greyed rows clickable rather than dead.
  function toggleWindow(index: number) {
    setPresetIndexes((prev) => {
      if (prev.includes(index)) return prev.filter((v) => v !== index);
      if (EXCLUSIVE_PRESETS.includes(index)) return [index];
      return [...prev.filter((v) => !EXCLUSIVE_PRESETS.includes(v)), index];
    });
  }

  // Unified block creator: a weekly recurring block, or a one-off specific
  // date/range — both carry the shared time window.
  async function addBlock(e: FormEvent) {
    e.preventDefault();
    setBlockError(null);
    setBlockNote(null);

    if (blockKind === "recurring") {
      // Every selected weekday × every selected time window, with touching
      // windows merged (morning + afternoon = one 6am–5pm block).
      const windows = presetIndexes.map((i) => {
        const preset = TIME_PRESETS[i];
        return preset.start === -1
          ? {
              startMinute: timeStringToMinutes(customStart),
              endMinute: timeStringToMinutes(customEnd),
            }
          : { startMinute: preset.start, endMinute: preset.end };
      });
      // Nothing ticked. Without this the empty selection expands to zero
      // blocks and trips the "those blocks already exist" message below, which
      // explains the wrong problem.
      if (windows.length === 0) {
        setBlockError("Pick at least one time window.");
        return;
      }
      if (windows.some((w) => w.startMinute >= w.endMinute)) {
        setBlockError("The custom end time must be after the start time.");
        return;
      }
      // The span the repeat covers: null on either end = open-ended that way,
      // so "forever" is both null.
      let startDate: string | null = null;
      let endDate: string | null = null;
      if (repeats === "weeks") {
        const weeks = Number(repeatWeeks);
        if (!Number.isFinite(weeks) || weeks < 1) {
          setBlockError("Enter how many weeks these blocks should repeat for.");
          return;
        }
        endDate = weeksFromToday(weeks);
      } else if (repeats === "until") {
        if (!repeatUntil) {
          setBlockError("Pick the last day these blocks should repeat.");
          return;
        }
        endDate = repeatUntil;
      } else if (repeats === "range") {
        if (!repeatFrom || !repeatTo) {
          setBlockError("Pick the first and last days these blocks should repeat.");
          return;
        }
        if (repeatFrom > repeatTo) {
          setBlockError("The last day must be on or after the first day.");
          return;
        }
        startDate = repeatFrom;
        endDate = repeatTo;
      }
      const blocks = expandRecurringBlocks(daysOfWeek, windows, {
        startDate,
        endDate,
      });
      // Everything goes to the server, repeats included: a block you already
      // have isn't necessarily a no-op — if days were freed out of it, saying
      // it again RE-BOOKS them. Only the response knows which happened, so the
      // message comes from there rather than from a guess made here.
      setBusyAction("block");
      try {
        const res = await fetch("/api/availability", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ type: "RECURRING", blocks }),
        });
        const data = await res.json().catch(() => ({}));
        const rebooked: string[] = Array.isArray(data.rebooked)
          ? data.rebooked
          : [];
        if (data.created === 0 && rebooked.length === 0) {
          if (data.absorbed > 0) {
            // Nothing new, but the list is shorter: narrower repeats this one
            // already covered were folded into it.
            setBlockNote(
              `Already blocked. Tidied up ${data.absorbed} overlapping ${
                data.absorbed === 1 ? "repeat" : "repeats"
              } it already covered.`
            );
          } else {
            setBlockError(
              blocks.length === 1
                ? "That block already exists."
                : "Those blocks already exist."
            );
          }
        } else if (rebooked.length > 0) {
          // Name the dates: they're exactly the ones that LOOKED free a second
          // ago, so "blocked again" without saying which would be a riddle.
          setBlockNote(
            `Blocked again, including ${rebooked.length === 1 ? "the day" : "the days"} you'd cleared (${rebooked
              .map(exceptionLabel)
              .join(", ")}).`
          );
        }
        await reload();
        window.dispatchEvent(new Event(AVAILABILITY_CHANGED_EVENT));
      } finally {
        setBusyAction(null);
      }
      return;
    }

    // Specific: a standalone (request-independent) day or range, blocked for
    // the chosen time windows — one block per window, with touching windows
    // merged the same way the recurring branch does ("morning + afternoon" is
    // one 6am–5pm block, not two). Leave endDate off for a single day.
    if (!blockStart) return;
    const specWindows = mergeWindows(
      presetIndexes.map((i) => {
        const preset = TIME_PRESETS[i];
        return preset.start === -1
          ? {
              startMinute: timeStringToMinutes(customStart),
              endMinute: timeStringToMinutes(customEnd),
            }
          : { startMinute: preset.start, endMinute: preset.end };
      })
    );
    if (specWindows.length === 0) {
      setBlockError("Pick at least one time window.");
      return;
    }
    if (specWindows.some((w) => w.startMinute >= w.endMinute)) {
      setBlockError("The custom end time must be after the start time.");
      return;
    }
    setBusyAction("block");
    try {
      // All the windows in ONE request, the way the recurring branch above
      // sends its blocks — "Friday morning and evening" is one gesture, so it
      // shouldn't be a round trip per window.
      await fetch("/api/availability", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          type: "SPECIFIC",
          date: blockStart,
          endDate: blockEnd && blockEnd !== blockStart ? blockEnd : undefined,
          windows: specWindows,
        }),
      });
      setBlockStart("");
      setBlockEnd("");
      await reload();
      window.dispatchEvent(new Event(AVAILABILITY_CHANGED_EVENT));
    } finally {
      setBusyAction(null);
    }
  }

  // A specific block: a start date (+ optional end date for a range) and a time
  // window, tied to the selected TimeRange.
  async function editDays(startYmd: string, endYmd: string, blocked: boolean) {
    const previous = entries;
    setEntries((cur) =>
      cur ? applyDayEdit(cur, startYmd, endYmd, blocked) : cur
    );
    try {
      // The calendar already shows the answer (the day goes green, and a repeat
      // it punched a hole in says "except …" in the list), so there's nothing
      // to narrate here.
      const res = await fetch("/api/availability/block-days", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ start: startYmd, end: endYmd, blocked }),
      });
      if (!res.ok) throw new Error("block-days failed");
      await reload();
      window.dispatchEvent(new Event(AVAILABILITY_CHANGED_EVENT));
    } catch {
      setEntries(previous); // roll back the optimistic change
    }
  }

  async function remove(id: string) {
    setBusyEntryId(id);
    try {
      await fetch(`/api/availability/${id}`, { method: "DELETE" });
      await reload();
    } finally {
      setBusyEntryId(null);
    }
  }

  // Toggles the selected request's completion (creates ↔ deletes the row).
  // `note` is only sent when submitting — leaving it off (the "Make changes"
  // path) tells the server to keep whatever note is already stored.
  async function toggleComplete(note?: string) {
    if (!selectedRequestId) return;
    setBusyAction("complete");
    try {
      await fetch("/api/availability/complete", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          requestId: selectedRequestId,
          ...(note === undefined ? {} : { note }),
        }),
      });
      await reload();
      // Clear/refresh the navbar reminder dot + banner right away.
      window.dispatchEvent(new Event(AVAILABILITY_CHANGED_EVENT));
    } finally {
      setBusyAction(null);
    }
  }

  // "All day" for a full-day window, else "9:00 AM – 12:00 PM". Keeps the list
  // from showing a confusing "12:00 AM – 12:00 AM" for all-day blocks.
  function timeWindowLabel(startMinute: number, endMinute: number): string {
    if (startMinute <= 0 && endMinute >= 24 * 60) return "All day";
    return `${minutesToTimeLabel(startMinute)} – ${minutesToTimeLabel(endMinute)}`;
  }

  // The exceptions worth NAMING on a rule's row: days still to come that are
  // genuinely free. A date the rule skips but something else blocks anyway — a
  // day you blocked by hand, or another repeat covering it — is a hole nobody
  // can see, and saying "except Nov 11" about a day that reads as blocked is
  // just wrong. Past ones go too: they're pruned on the rule's next edit, and
  // they say nothing about the weeks ahead.
  function liveExceptions(entry: ApiUnavailability): string[] {
    const todayYmd = toYmd(new Date());
    return [...(entry.exceptDates ?? [])]
      .filter((d) => d >= todayYmd && dayBlockLevel(entries ?? [], d) === null)
      .sort();
  }
  // "11/17/26" from a "YYYY-MM-DD" exception — parsed as LOCAL midnight, since
  // new Date("2026-11-17") is UTC and renders as the day before out west.
  function exceptionLabel(ymd: string): string {
    const [y, m, d] = ymd.split("-").map(Number);
    return shortDateLabel(new Date(y, m - 1, d));
  }

  // The read-only text for one block (used by both the resulting-union list and
  // the per-section lists).
  function entryText(entry: ApiUnavailability) {
    if (entry.type === "RECURRING") {
      return (
        <>
          Every <strong>{DAY_LABELS[entry.dayOfWeek!]}</strong>,{" "}
          {timeWindowLabel(entry.startMinute!, entry.endMinute!)}
          {/* Blocks that repeat over a limited span say so; open-ended ones say
              nothing. Both bounds set reads as a range, one bound as "from"/
              "until". */}
          {entry.startDate && entry.endDate && (
            <>
              {" "}
              · {shortDateLabel(entry.startDate)} – {shortDateLabel(entry.endDate)}
            </>
          )}
          {entry.startDate && !entry.endDate && (
            <> · from {shortDateLabel(entry.startDate)}</>
          )}
          {!entry.startDate && entry.endDate && (
            <> · until {shortDateLabel(entry.endDate)}</>
          )}
          {/* Days freed on the calendar: the pattern still repeats, minus
              these. Two are named outright; more would crowd the row, so they
              collapse to a count with the dates on hover. */}
          {liveExceptions(entry).length > 0 && (
            <span title={liveExceptions(entry).map(exceptionLabel).join(", ")}>
              {" "}
              · except{" "}
              {liveExceptions(entry).length <= 2
                ? liveExceptions(entry).map(exceptionLabel).join(" & ")
                : `${liveExceptions(entry).length} dates`}
            </span>
          )}
        </>
      );
    }
    if (entry.type === "SPECIFIC") {
      const start = new Date(entry.startDate!).toLocaleDateString();
      // A range shows both endpoints; a single-day block shows just the date.
      const end =
        entry.endDate &&
        new Date(entry.endDate).toDateString() !==
          new Date(entry.startDate!).toDateString()
          ? new Date(entry.endDate).toLocaleDateString()
          : null;
      return (
        <>
          <strong>{start}</strong>
          {end && (
            <>
              {" – "}
              <strong>{end}</strong>
            </>
          )}
          , {timeWindowLabel(entry.startMinute!, entry.endMinute!)}
        </>
      );
    }
    // Legacy DATE_RANGE: show both endpoints for a real range, but just the one
    // date when it's a single day (start === end, or no endDate).
    const rangeStart = new Date(entry.startDate!);
    const rangeEnd = entry.endDate ? new Date(entry.endDate) : null;
    const singleDay =
      !rangeEnd || rangeEnd.toDateString() === rangeStart.toDateString();
    return (
      <>
        <strong>{rangeStart.toLocaleDateString()}</strong>
        {!singleDay && (
          <>
            {" to "}
            <strong>{rangeEnd!.toLocaleDateString()}</strong>
          </>
        )}
        {entry.note && <span className="text-gray-500"> — {entry.note}</span>}
      </>
    );
  }

  // Full-page loader only for the initial load — never for mutations.
  usePageLoading(!entries);
  if (!entries) return null;

  const selectedRequest = requests.find((r) => r.id === selectedRequestId);
  // Answered = there's a response row with a completedAt for it.
  const isAnswered = (requestId: string) =>
    responses.some((x) => x.requestId === requestId && x.completedAt);
  const todoRequests = requests.filter((r) => !isAnswered(r.id));
  // Under "Todo" the selected card stays on screen even once it's answered —
  // otherwise submitting would yank the card (and its "Make changes" button)
  // out from under you the instant you clicked Submit.
  const visibleRequests =
    requestFilter === "all"
      ? requests
      : requests.filter((r) => !isAnswered(r.id) || r.id === selectedRequestId);
  // The selected request's window, as the day pickers want it: rings its days
  // (and dims the rest, on the calendar). Null = showing everything.
  const lensRange = selectedRequest
    ? {
        start: toYmd(new Date(selectedRequest.startDate)),
        end: toYmd(new Date(selectedRequest.endDate)),
      }
    : null;

  // The days I'll be marked unavailable for the selected request — shown in the
  // submit-confirmation modal.
  const confirmDays = selectedRequest
    ? blockedDaysInRange(entries, selectedRequest.startDate, selectedRequest.endDate)
    : [];

  // The Busy Blocks list (lib/availability.ts listedBlocks): dated blocks
  // first, then the recurring ones. Past blocks drop off unless they sit
  // inside the window being looked at, so an import's early days still have a
  // row to delete them from.
  const todayYmd = toYmd(new Date());
  const listEntries = listedBlocks(entries, todayYmd, lensRange);

  return (
    <div className="space-y-6">
      {/* ── 1. What you've been asked for ─────────────────────────────────
          The job that brings people here is "do I owe anyone an answer?", so
          it's the first thing on the page — one card per request, across every
          org, with its state on the face of it. Picking one doesn't navigate
          anywhere: it LENSES the calendar below onto that request's window, so
          the ask and the schedule that answers it are never separated. */}
      <section data-tour="avail-editors" className="space-y-3">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
          <div className="flex items-center gap-1.5">
            <h2 className="text-lg font-bold">Requests</h2>
            <InfoTooltip
              side="bottom"
              text="Pick a request to see its dates on the calendar below, block the days you can't serve, then submit. Times you've already blocked count automatically."
            />
            {/* Whether you owe anyone an answer is the whole reason to open
                this page, so say it on the heading — the Todo tab's count is
                only visible once you look at the filter. Sits after the (i) so
                the heading and its tooltip stay one unit. */}
            {todoRequests.length > 0 && (
              <AttentionDot
                label={`${todoRequests.length} request${
                  todoRequests.length === 1 ? "" : "s"
                } still need${todoRequests.length === 1 ? "s" : ""} an answer`}
                className="ml-1 h-2 w-2"
              />
            )}
          </div>
          {/* Todo / All, with counts so the filter says what it's hiding. */}
          {requests.length > 0 && (
            <div className="ml-auto inline-flex overflow-hidden rounded-lg border border-gray-300 dark:border-gray-600">
              {(
                [
                  { key: "todo", label: "Todo", count: todoRequests.length },
                  { key: "all", label: "All", count: requests.length },
                ] as const
              ).map((tab) => (
                <button
                  key={tab.key}
                  type="button"
                  aria-pressed={requestFilter === tab.key}
                  onClick={() => setRequestFilter(tab.key)}
                  className={requestTabClass(requestFilter === tab.key)}
                >
                  {tab.label}
                  <span
                    className={`rounded-full px-1.5 text-xs ${
                      requestFilter === tab.key
                        ? "bg-white/20"
                        : "bg-gray-200 dark:bg-gray-700"
                    }`}
                  >
                    {tab.count}
                  </span>
                </button>
              ))}
            </div>
          )}
        </div>

        {requests.length === 0 ? (
          <Card>
            <p className="text-sm text-gray-500">
              No one has asked for your availability yet. You can still block
              out any dates below.
            </p>
          </Card>
        ) : visibleRequests.length === 0 ? (
          <Card>
            <p className="text-sm text-gray-500">
              You&apos;re all caught up — every request has been answered.{" "}
              <button
                type="button"
                onClick={() => setRequestFilter("all")}
                className="rounded text-indigo-600 underline underline-offset-2 hover:text-indigo-800 dark:text-indigo-400 dark:hover:text-indigo-200"
              >
                Show all requests
              </button>
            </p>
          </Card>
        ) : (
          <div className="space-y-2">
            {visibleRequests.map((r) => {
              const response = responses.find((x) => x.requestId === r.id);
              const done = !!response?.completedAt;
              const active = r.id === selectedRequestId;
              return (
                <Card
                  key={r.id}
                  // The whole card is the target — clicking anywhere lenses the
                  // calendar. The left rail carries status on every card
                  // (green = answered, amber = todo); the selected one lights
                  // up whole so you can tell at a glance which window the
                  // calendar is showing.
                  className={`cursor-pointer border-l-4 transition-colors ${
                    active
                      ? // The one driving the calendar: accent ground, and the
                        // card's OWN border turned accent. A ring here instead
                        // drew a second outline around the card's border, which
                        // read as a doubled edge down each side; recoloring the
                        // border keeps it one panel that simply lights up.
                        "border-indigo-500 bg-indigo-100 dark:border-indigo-500 dark:bg-indigo-500/10"
                      : done
                        ? "border-l-green-500/60 hover:bg-gray-50 dark:hover:bg-gray-700/40"
                        : "border-l-amber-400 hover:bg-gray-50 dark:hover:bg-gray-700/40"
                  }`}
                  // Clicking the active card again drops the filter, so the
                  // calendar goes back to showing everything.
                  onClick={() =>
                    setSelectedRequestId((cur) => (cur === r.id ? "" : r.id))
                  }
                >
                  {/* Text first, actions after. The text keeps at least
                      16rem before the actions may sit beside it — without
                      that floor, flex-1's zero basis let two wide buttons
                      claim the row and crush the title to a word per line on
                      phones. Below `sm` the actions are always their own
                      full-width row. */}
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-3">
                    <div className="min-w-0 flex-1 basis-full sm:min-w-64 sm:basis-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-semibold">{requestLabel(r)}</span>
                        {/* Which org is asking — requests span them all. */}
                        {r.org && (
                          <span className="inline-flex items-center rounded-full bg-indigo-50 px-2 py-0.5 text-xs font-medium text-indigo-700 dark:bg-indigo-900/40 dark:text-indigo-300">
                            {r.org.name}
                          </span>
                        )}
                        {/* No status pill. The Todo / All switch above IS the
                            status: Todo lists exactly the unanswered requests,
                            so a pill on the card only repeated the tab you were
                            already standing on. */}
                      </div>
                      {/* The description line. On the SELECTED card it also
                          carries what the calendar is doing, the way out, and a
                          running count of what submitting would send — all on
                          this line rather than as a row of its own, which grew
                          the card on click and shoved the rest of the page
                          down every time you picked a request. */}
                      <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm text-gray-500 dark:text-gray-400">
                        <span>
                          {shortDateLabel(r.startDate)} –{" "}
                          {shortDateLabel(r.endDate)}
                          {done && response!.completedAt && (
                            <>
                              {" · sent "}
                              {new Date(response!.completedAt).toLocaleDateString()}
                            </>
                          )}
                        </span>
                        {active && (
                          <>
                            <span aria-hidden>·</span>
                            <span className="inline-flex items-center gap-1.5 font-medium text-indigo-700 dark:text-indigo-300">
                              <EyeIcon />
                              Shown on the calendar below
                            </span>
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                setSelectedRequestId("");
                              }}
                              className="rounded text-indigo-600 underline underline-offset-2 hover:text-indigo-800 dark:text-indigo-400 dark:hover:text-indigo-200"
                            >
                              Show all dates
                            </button>
                            {!done && (
                              <span>
                                ·{" "}
                                {confirmDays.length === 0
                                  ? "You're available every day in this window."
                                  : `Unavailable on ${confirmDays.length} ${
                                      confirmDays.length === 1 ? "day" : "days"
                                    }.`}
                              </span>
                            )}
                          </>
                        )}
                      </div>
                    </div>

                    {/* The action lives on the selected card only, so there's
                        exactly one submit button on screen at a time. On phones
                        it's one full-width row of 44px buttons, confirm on the
                        right, stretched so a label that wraps to two lines
                        doesn't leave its neighbour shorter. */}
                    {active && (
                      <div
                        data-testid="request-actions"
                        className="flex w-full items-stretch gap-2 sm:w-auto sm:items-center [&>button]:min-h-11 [&>button]:flex-1 [&>button]:text-sm sm:[&>button]:min-h-0 sm:[&>button]:flex-none sm:[&>button]:text-xs"
                      >
                        {done ? (
                          <Button
                            size="sm"
                            variant="secondary"
                            onClick={(e) => {
                              e.stopPropagation();
                              toggleComplete();
                            }}
                            disabled={busyAction === "complete"}
                          >
                            {busyAction === "complete" ? (
                              <LoadingDots size="sm" />
                            ) : (
                              "Make changes"
                            )}
                          </Button>
                        ) : (
                          <>
                            {/* Opens the import modal: which of THEIR
                                calendars to read, a preview of what those
                                would block across this request's window, then
                                the import (components/GoogleImportModal).
                                Granting the permission is the one step that
                                leaves the page, and it returns here. */}
                            {googleImport && (
                              <Button
                                size="sm"
                                variant="secondary"
                                data-testid="import-google"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  setImportFor(r.id);
                                }}
                              >
                                Import from Google Calendar
                              </Button>
                            )}
                            <Button
                              size="sm"
                              onClick={(e) => {
                                e.stopPropagation();
                                // Start from what they sent last time (a
                                // re-submit after "Make changes"), else empty.
                                setResponseNote(
                                  responses.find((x) => x.requestId === r.id)
                                    ?.note ?? ""
                                );
                                setConfirmOpen(true);
                              }}
                              disabled={busyAction === "complete"}
                            >
                              {busyAction === "complete" ? (
                                <LoadingDots size="sm" />
                              ) : (
                                "Submit response"
                              )}
                            </Button>
                          </>
                        )}
                      </div>
                    )}
                  </div>
                </Card>
              );
            })}
          </div>
        )}
      </section>

      {/* ── 2. My availability ────────────────────────────────────────────
          The standing picture: one calendar (lensed to the selected request),
          the list of blocks, and the form that creates them. Every request
          above is answered out of THIS data — which is why it's one calendar
          on one page rather than a second copy behind a tab. */}
      <section className="space-y-3">
        <div className="flex items-center gap-1.5">
          <h2 className="text-lg font-bold">My availability</h2>
          <InfoTooltip text="Blocks here apply to every org and every request. Click or drag the calendar to block whole days; use the form for a repeating block or a specific time window." />
          {/* Month = which days; Week = which hours, drawn like a calendar
              app's week. Same blocks either way. */}
          <div
            role="group"
            aria-label="Calendar view"
            className="ml-auto inline-flex rounded-lg border border-gray-200 p-0.5 text-sm dark:border-gray-700"
          >
            {(["month", "week"] as const).map((v) => (
              <button
                key={v}
                type="button"
                aria-pressed={view === v}
                onClick={() => setView(v)}
                className={`min-h-9 rounded-md px-3 font-medium transition-colors ${
                  view === v
                    ? "bg-indigo-600 text-white"
                    : "text-gray-600 hover:bg-gray-100 dark:text-gray-300 dark:hover:bg-gray-700"
                }`}
              >
                {v === "month" ? "Month" : "Week"}
              </button>
            ))}
          </div>
        </div>
        {notice && (
          <div data-testid="import-notice">
            <Banner inset tone={notice.tone} onDismiss={() => setNotice(null)}>
              {notice.text}
            </Banner>
          </div>
        )}

        <div className="flex flex-col gap-6">
          <div className="min-w-0 space-y-3">
            {/* What the calendar is currently showing, stated at the calendar
                rather than only up on the card — the filter and its effect are
                far enough apart on screen to need saying in both places. */}
            <div className="hidden items-center gap-2 lg:flex">
              {selectedRequest ? (
                <>
                  <span className="inline-flex items-center gap-1.5 rounded-full bg-indigo-100 px-2.5 py-1 text-sm font-medium text-indigo-800 dark:bg-indigo-500/20 dark:text-indigo-200">
                    <EyeIcon />
                    Filtered to {requestLabel(selectedRequest)}
                    <button
                      type="button"
                      onClick={() => setSelectedRequestId("")}
                      aria-label="Show all dates"
                      title="Show all dates"
                      className="ml-0.5 flex h-4 w-4 items-center justify-center rounded-full text-indigo-600 transition-colors hover:bg-indigo-200 hover:text-indigo-900 dark:text-indigo-300 dark:hover:bg-indigo-500/40 dark:hover:text-white"
                    >
                      <svg
                        viewBox="0 0 14 14"
                        className="h-2.5 w-2.5"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="2"
                        strokeLinecap="round"
                        aria-hidden="true"
                      >
                        <path d="M3.5 3.5l7 7M10.5 3.5l-7 7" />
                      </svg>
                    </button>
                  </span>
                  <span className="text-sm text-gray-500 dark:text-gray-400">
                    Days outside it are dimmed.
                  </span>
                </>
              ) : (
                <span className="text-sm text-gray-500 dark:text-gray-400">
                  Showing all your dates.
                  {requests.length > 0 && " Pick a request above to focus on its window."}
                </span>
              )}
            </div>

            {/* Calendar and the list of what's behind it, side by side on
                desktop: the grid answers "which days", the list names the
                blocks producing them and is where you delete one. On a phone
                the grid gives way to WeekStrip — a week at a time, so each day
                is still a thumb-sized target. */}
            {/* Calendar and the editor beside it, stretched to the same
                height so the panel never trails empty space next to a
                six-week month. The list of blocks runs full width underneath,
                where it can breathe. */}
            <div className="flex flex-col gap-4 lg:flex-row lg:items-stretch">
            {/* Phone: a week of tappable days, standing above the form the way
                the calendar stands beside it. */}
            {view === "week" && (
              <div className="min-w-0 lg:flex-[2]">
                <AvailabilityWeekView
                  entries={entries}
                  highlightRange={lensRange}
                  focusDay={focusDay}
                  googleImport={googleImport}
                />
              </div>
            )}
            <div className={view === "week" ? "hidden" : "lg:hidden"}>
              <WeekStrip
                entries={entries}
                onEditDays={editDays}
                busy={busyAction === "specific"}
                highlightRange={lensRange}
              />
            </div>
            <div
              data-tour="avail-calendar"
              className={`hidden min-w-0 lg:flex-[2] ${view === "week" ? "" : "lg:block"}`}
            >
              <AvailabilityCalendar
                entries={entries}
                onEditDays={editDays}
                busy={busyAction === "specific"}
                // Selecting a request above rings its days and dims the rest,
                // and pulls the view to the month it starts in.
                highlightRange={lensRange}
                focusDay={focusDay}
              />
            </div>
          <div className="flex min-w-0 flex-col lg:flex-1">
          {/* Block out times — a one-off specific date/range OR a weekly
              recurring block, in one form. This is the ONLY place blocks are
              created; a request above is answered by clicking the calendar. */}
          <section className="flex min-w-0 flex-1 flex-col">
            {/* Built like the calendar beside it — titled header, a rule, then
                the body — rather than a floating heading over a card. */}
            <div className="flex flex-1 flex-col overflow-hidden rounded-xl border border-gray-200 bg-white shadow-sm dark:border-gray-700 dark:bg-gray-800">
              <div className="flex items-center gap-1.5 px-4 pb-2 pt-3">
                <h2 className="text-lg font-semibold text-gray-900 dark:text-gray-100">
                  Block out times
                </h2>
                <InfoTooltip text="Block times you can't serve — specific dates and times, or a weekly repeat." />
              </div>

              {/* Recurring vs. specific. */}
              <div className="flex gap-1 border-b border-gray-200 px-4 dark:border-gray-700">
                <button
                  type="button"
                  onClick={() => setBlockKind("recurring")}
                  aria-pressed={blockKind === "recurring"}
                  className={blockKindClass(blockKind === "recurring")}
                >
                  Every week
                </button>
                <button
                  type="button"
                  onClick={() => setBlockKind("specific")}
                  aria-pressed={blockKind === "specific"}
                  className={blockKindClass(blockKind === "specific")}
                >
                  Specific times
                </button>
              </div>

              {/* A column, so each form can pin its submit to the foot of the
                  panel rather than leaving it stranded mid-card. */}
              <div className="flex flex-1 flex-col p-4">
              {blockKind === "recurring" ? (
                // Weekly recurring: any weekdays × any time windows, stored as
                // one block per weekday per (merged) window.
                <form onSubmit={addBlock} className="flex flex-1 flex-col gap-4">
                  {/* Weekdays — multi-select, so "Mon–Fri" is five taps
                      instead of five separate blocks. */}
                  <fieldset>
                    <legend className="mb-1.5 block text-sm font-medium text-gray-700 dark:text-gray-300">
                      Days of week
                    </legend>
                    <div className="flex overflow-hidden rounded-lg border border-gray-300 dark:border-gray-600">
                      {DAY_LABELS.map((label, i) => (
                        <button
                          key={label}
                          type="button"
                          aria-label={label}
                          aria-pressed={daysOfWeek.includes(i)}
                          onClick={() => setDaysOfWeek(toggled(daysOfWeek, i))}
                          className={dayCellClass(daysOfWeek.includes(i))}
                        >
                          {/* One letter on a phone, where seven three-letter
                              cells don't fit; "Tue" from sm up. */}
                          <span className="sm:hidden">{label.slice(0, 1)}</span>
                          <span className="hidden sm:inline">{label.slice(0, 3)}</span>
                        </button>
                      ))}
                    </div>
                  </fieldset>
                  <TimeWindowPicker
                    selected={presetIndexes}
                    onToggle={toggleWindow}
                    customStart={customStart}
                    customEnd={customEnd}
                    onCustomStart={setCustomStart}
                    onCustomEnd={setCustomEnd}
                  />
                  {/* How long it repeats — one choice out of three, so a real
                      dropdown; whatever it needs next appears under it. */}
                  <div className="space-y-2">
                    <Select
                      label="Repeats"
                      value={repeats}
                      onChange={(e) =>
                        setRepeats(e.target.value as typeof repeats)
                      }
                    >
                      {REPEAT_OPTIONS.map(({ value, label }) => (
                        <option key={value} value={value}>
                          {label}
                        </option>
                      ))}
                    </Select>
                    {repeats === "weeks" && (
                      <span className="flex items-center gap-2 text-sm text-gray-700 dark:text-gray-300">
                        <Input
                          label="Number of weeks"
                          hideLabel
                          type="number"
                          min={1}
                          max={52}
                          value={repeatWeeks}
                          onChange={(e) => setRepeatWeeks(e.target.value)}
                          className="w-20 py-1.5"
                        />
                        weeks
                      </span>
                    )}
                    {repeats === "until" && (
                      <DateSelect
                        label="Last day it repeats"
                        value={repeatUntil}
                        min={toYmd(new Date())}
                        onChange={setRepeatUntil}
                        required
                      />
                    )}
                    {repeats === "range" && (
                      // One range calendar rather than two fields: picking a
                      // start then an end in the same grid is the gesture the
                      // specific-dates form already uses, and it's the one that
                      // works on a phone.
                      <DateSelect
                        range
                        highlightToday={false}
                        label="Days it repeats between"
                        value={repeatFrom}
                        endValue={repeatTo}
                        min={toYmd(new Date())}
                        onRangeChange={(start, end) => {
                          setRepeatFrom(start);
                          setRepeatTo(end);
                        }}
                        required
                      />
                    )}
                  </div>
                  {/* mt-auto drops the submit to the bottom of the panel
                      however tall the fields above it end up. */}
                  <div className="mt-auto space-y-2 pt-3">
                    {blockError && (
                      <p className="text-sm text-rose-600 dark:text-rose-400">
                        {blockError}
                      </p>
                    )}
                    {blockNote && (
                      <p className="text-sm text-indigo-600 dark:text-indigo-400">
                        {blockNote}
                      </p>
                    )}
                    <Button
                      type="submit"
                      disabled={
                        busyAction === "block" ||
                        daysOfWeek.length === 0 ||
                        presetIndexes.length === 0 ||
                        // A half-picked range has no end day yet.
                        (repeats === "range" && (!repeatFrom || !repeatTo))
                      }
                    >
                      {busyAction === "block" ? (
                        <LoadingDots size="sm" />
                      ) : (
                        "Add recurring block"
                      )}
                    </Button>
                  </div>
                </form>
              ) : (
                // Specific: a day or range, blocked for the chosen windows —
                // the same time picker the recurring side uses, so "block
                // Thursday afternoon" doesn't mean losing the whole day.
                <form onSubmit={addBlock} className="flex flex-1 flex-col gap-4">
                  <DateSelect
                    range
                    highlightToday={false}
                    label="Dates to block"
                    value={blockStart}
                    endValue={blockEnd}
                    min={toYmd(new Date())}
                    dayMarker={(ymd) => dayBlockLevel(entries, ymd)}
                    onRangeChange={(start, end) => {
                      setBlockStart(start);
                      setBlockEnd(end);
                    }}
                    required
                  />
                  <TimeWindowPicker
                    selected={presetIndexes}
                    onToggle={toggleWindow}
                    customStart={customStart}
                    customEnd={customEnd}
                    onCustomStart={setCustomStart}
                    onCustomEnd={setCustomEnd}
                  />
                  <div className="mt-auto space-y-2 pt-3">
                    {blockError && (
                      <p className="text-sm text-rose-600 dark:text-rose-400">
                        {blockError}
                      </p>
                    )}
                    {blockNote && (
                      <p className="text-sm text-indigo-600 dark:text-indigo-400">
                        {blockNote}
                      </p>
                    )}
                    <Button
                      type="submit"
                      disabled={
                        !blockStart ||
                        busyAction === "block" ||
                        presetIndexes.length === 0
                      }
                    >
                      {busyAction === "block" ? (
                        <LoadingDots size="sm" />
                      ) : (
                        "Block these times"
                      )}
                    </Button>
                  </div>
                </form>
              )}
              </div>
            </div>
          </section>
          </div>
            </div>
          </div>


          {/* Every block behind the calendar, full width — one row apiece with
              its kind, its window and a Delete. */}
          <div className="min-w-0">
          <Card className="max-h-[26rem] overflow-y-auto">
            {listEntries.length === 0 ? (
              <p className="text-sm text-gray-500">
                Nothing blocked yet — you&rsquo;re available anytime.
              </p>
            ) : (
              <ul className="space-y-2 text-sm">
                {listEntries.map((entry) => {
                  const req =
                    entry.type === "SPECIFIC"
                      ? requests.find((r) => r.id === entry.requestId)
                      : undefined;
                  return (
                    <li
                      key={entry.id}
                      className="flex items-center justify-between gap-2"
                    >
                      <span className="flex min-w-0 items-baseline gap-2">
                        {/* An imported block says Google and nothing else:
                            "Specific" beside it was the same fact twice. */}
                        {entry.fromGoogle ? (
                          <Badge tone="indigo">Google</Badge>
                        ) : (
                          <Badge tone={entry.type === "RECURRING" ? "gray" : "blue"}>
                            {entry.type === "RECURRING" ? "Recurring" : "Specific"}
                          </Badge>
                        )}
                        <span>
                          {entryText(entry)}
                          {req && (
                            <span className="text-gray-500">
                              {" "}
                              — {requestLabel(req)}
                            </span>
                          )}
                        </span>
                      </span>
                      <Button
                        size="sm"
                        variant="danger"
                        className="shrink-0"
                        onClick={() => remove(entry.id)}
                        // An optimistic (not-yet-saved) block has no real DB row
                        // to delete — disable until the reload swaps in its real
                        // id (a fraction of a second), so a fast click can't fire
                        // a no-op delete that leaves the block stranded.
                        disabled={
                          busyEntryId === entry.id || isOptimisticId(entry.id)
                        }
                      >
                        {busyEntryId === entry.id ? (
                          <LoadingDots size="sm" />
                        ) : (
                          "Delete"
                        )}
                      </Button>
                    </li>
                  );
                })}
              </ul>
            )}
          </Card>
          </div>
        </div>
      </section>
      {/* Submit-response confirmation modal: summarizes the days you'll be
          marked unavailable before actually sending. Modify (left) closes it;
          Confirm (right) submits. */}
      {confirmOpen && selectedRequest && (
        <Modal
          open
          onClose={() => setConfirmOpen(false)}
          title="Submit your response?"
          subtitle={requestLabel(selectedRequest)}
          // Confirm waits until the summary has been read to the END. With a
          // long list of blocked days the button sits below the fold, and
          // confirming from the top means sending dates you never saw. `atEnd`
          // is true from the start when there's nothing to scroll, so a short
          // summary (the common case) is unaffected.
          footer={({ atEnd }) => (
            <>
              {!atEnd && (
                <span className="mr-auto text-xs text-gray-500 dark:text-gray-400">
                  Scroll down to review everything first.
                </span>
              )}
              <Button
                variant="secondary"
                onClick={() => setConfirmOpen(false)}
                disabled={busyAction === "complete"}
              >
                Modify
              </Button>
              <Button
                onClick={async () => {
                  await toggleComplete(responseNote);
                  setConfirmOpen(false);
                }}
                disabled={busyAction === "complete" || !atEnd}
                // Says WHY it's dead, for anyone who reaches for it before
                // scrolling — and for a screen reader, which has no fold.
                title={
                  atEnd ? undefined : "Scroll to the end of the summary first"
                }
              >
                {busyAction === "complete" ? (
                  <LoadingDots size="sm" />
                ) : (
                  "Confirm"
                )}
              </Button>
            </>
          )}
        >
          {confirmDays.length === 0 ? (
            <p className="text-sm text-gray-700 dark:text-gray-300">
              You haven&rsquo;t blocked any dates, so you&rsquo;ll be marked{" "}
              <strong>available the whole time</strong> (
              {shortDateLabel(selectedRequest.startDate)} –{" "}
              {shortDateLabel(selectedRequest.endDate)}).
            </p>
          ) : (
            <div className="space-y-3">
              <p className="text-sm text-gray-700 dark:text-gray-300">
                You&rsquo;ll be marked <strong>unavailable</strong> on these days
                ({shortDateLabel(selectedRequest.startDate)} –{" "}
                {shortDateLabel(selectedRequest.endDate)}):
              </p>
              <ul className="space-y-1.5 text-sm">
                {confirmDays.map((d) => (
                  <li key={d.ymd} className="flex items-center gap-2">
                    <span
                      className={`h-2 w-2 shrink-0 rounded-full ${
                        d.level === "full" ? "bg-rose-500" : "bg-amber-500"
                      }`}
                    />
                    <span className="font-medium">{d.label}</span>
                    <span className="text-gray-500 dark:text-gray-400">
                      — {d.level === "full" ? "All day" : "Part of the day"}
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          )}
          {/* Anything the days can't say — "away the first weekend", "I can
              do mornings only". Optional, and the only part of a response an
              admin reads in words, so it sits under the summary rather than
              competing with it. */}
          <div className="mt-4 border-t border-gray-200 pt-3 dark:border-gray-700">
            <label
              htmlFor="response-note"
              className="mb-1 block text-sm font-medium text-gray-700 dark:text-gray-300"
            >
              Note for your admin{" "}
              <span className="font-normal text-gray-500 dark:text-gray-400">
                (optional)
              </span>
            </label>
            <textarea
              id="response-note"
              value={responseNote}
              onChange={(e) => setResponseNote(e.target.value)}
              maxLength={MAX_RESPONSE_NOTE}
              rows={3}
              placeholder="e.g. Away the first weekend, and mornings only after that."
              // 16px on phones: iOS Safari zooms the page in on focusing any
              // input under that and never zooms back out.
              className="w-full rounded-md border border-gray-300 bg-white px-3 py-2 text-base
                focus:border-indigo-500 focus:outline-none focus:ring-1 focus:ring-indigo-500
                dark:border-gray-600 dark:bg-gray-800 sm:text-sm"
            />
          </div>
        </Modal>
      )}

      {/* Import from Google Calendar: the picker, the preview and the import
          itself. It keeps the page as it is underneath, which is why coming
          back from Google's consent screen can land straight back in here. */}
      {importFor &&
        (() => {
          const r = requests.find((x) => x.id === importFor);
          if (!r) return null;
          return (
            <GoogleImportModal
              open
              requestId={r.id}
              window={{ start: r.startDate.slice(0, 10), end: r.endDate.slice(0, 10) }}
              onClose={() => setImportFor(null)}
              onImported={(blocks) => {
                setImportFor(null);
                setNotice(importNotice(String(blocks)));
                setSelectedRequestId(r.id);
                setView("week");
                void reload();
              }}
            />
          );
        })()}
    </div>
  );
}

// "This is what you're looking at" — marks the request the calendar is
// currently filtered to, on the card and on the calendar's own status line.
function EyeIcon() {
  return (
    <svg
      viewBox="0 0 24 24"
      className="h-3.5 w-3.5 shrink-0"
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7-10-7-10-7z" />
      <circle cx="12" cy="12" r="3" />
    </svg>
  );
}
