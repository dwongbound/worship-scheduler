"use client";
// The calendar, as the assistant knows it: the month on screen, the two
// filters, opening a set, and turning a stretch of it into a preview.
import { useRef } from "react";
import { dayOf, findChoice, findPerson, monthOf, shortDay } from "@/lib/assistant/find";
import { CantMove, until, untilLayer } from "@/lib/assistant/screen";
import type { SetStatus } from "@/lib/setStatus";
import { SET_PARAM } from "@/lib/setLink";
import type { ApiAdminUser, ApiSet } from "@/lib/types";
import { replaceUrl } from "@/lib/urlParam";
import { useScreen } from "../useScreen";

export type StatusFilter = SetStatus | "all";

const STATUSES = [
  ["all", "All statuses"],
  ["understaffed", "Needs people"],
  ["confirmed", "Confirmed"],
  ["unconfirmed", "Unconfirmed"],
  ["cover", "Cover requested"],
] as const satisfies readonly (readonly [StatusFilter, string])[];

interface CalendarScreen {
  sets: ApiSet[] | null;
  myId?: string;
  /** Everyone the person filter offers an admin. */
  people: ApiAdminUser[];
  filter: string;
  setFilter: (filter: string) => void;
  status: StatusFilter;
  setStatus: (status: StatusFilter) => void;
  showMonth: (firstOfMonth: Date) => void;
  /** Load the days between, on top of what's there. */
  loadMonth: (firstOfMonth: Date) => void;
  /** The first of the month in the heading. */
  shownMonth: { current: Date };
  canPreview: boolean;
  /** What a preview is built from. Null until `loadPreview` has fetched it. */
  previewSets: ApiSet[] | null;
  loadPreview: () => Promise<void>;
  startPreview: { current: (sets: ApiSet[]) => Promise<void> };
  refresh: () => Promise<void>;
}

export function useCalendarScreen(page: CalendarScreen): void {
  const latest = useRef(page);
  latest.current = page;

  /** The "Show sets for" filter in words, or null when it's off. */
  function filterWords(filter: string): string | null {
    if (!filter) return null;
    if (filter === page.myId) return "my sets";
    if (filter.startsWith("team:")) {
      const id = filter.slice("team:".length);
      return page.sets?.find((s) => s.team?.id === id)?.team?.name ?? "one team";
    }
    return page.people.find((p) => p.id === filter)?.name ?? "one person";
  }

  /** What the filter becomes, or undefined to leave it as it is. */
  function nextFilter(text?: string, teamId?: string): string | undefined {
    if (teamId) {
      if (!page.sets?.some((s) => s.team?.id === teamId)) {
        throw new CantMove("That team has no sets here.");
      }
      return `team:${teamId}`;
    }
    if (text) {
      if (/^(me|mine|my sets)$/i.test(text) || text === page.myId) return page.myId;
      if (page.people.length === 0) throw new CantMove("Only admins can filter by person.");
      return findPerson(page.people, text).id;
    }
    return text === "" || teamId === "" ? "" : undefined;
  }

  useScreen({
    name: "calendar",
    ready: !!page.sets,
    about: () => {
      const month = page.shownMonth.current;
      const shown = (page.sets ?? []).filter((s) => {
        const day = new Date(s.startsAt);
        return day.getMonth() === month.getMonth() && day.getFullYear() === month.getFullYear();
      });
      const status = STATUSES.find(([key]) => key === page.status)?.[1];
      return [
        `The month on screen is ${monthOf(month)}, with ${shown.length} sets before filters.`,
        `Filters: ${filterWords(page.filter) ?? "all sets"}, ${status}.`,
      ];
    },
    refresh: page.refresh,
    handlers: {
      date: ({ date }) => {
        const day = dayOf(date);
        const first = new Date(day.getFullYear(), day.getMonth(), 1);
        page.showMonth(first);
        return `Showing ${monthOf(first)}`;
      },
      filter: ({ text, status, teamId }) => {
        const filter = nextFilter(text, teamId);
        const picked = status === undefined ? undefined : findChoice(STATUSES, status || "all");
        if (filter !== undefined) page.setFilter(filter);
        if (picked) page.setStatus(picked[0]);
        const words = [
          filterWords(filter ?? page.filter),
          (picked?.[0] ?? page.status) === "all"
            ? null
            : (picked?.[1] ?? STATUSES.find(([key]) => key === page.status)?.[1])?.toLowerCase(),
        ].filter(Boolean);
        return words.length > 0 ? `Showing ${words.join(", ")}` : "Showing every set";
      },
      "open-set": async ({ setId }) => {
        replaceUrl(`/calendar?${SET_PARAM}=${encodeURIComponent(setId)}`);
        const set = await untilLayer("set");
        return `Opened ${set.title}`;
      },
      ...(page.canPreview && {
        preview: async ({ from, to }) => {
          const [first, last] = [dayOf(from), dayOf(to)];
          if (last < first) throw new CantMove("Those dates are the wrong way round.");
          for (const day of [first, last]) {
            latest.current.loadMonth(new Date(day.getFullYear(), day.getMonth(), 1));
          }
          await latest.current.loadPreview();
          last.setHours(23, 59, 59, 999);
          const within = () =>
            latest.current.previewSets?.filter((s) => {
              const at = new Date(s.startsAt);
              return at >= first && at <= last;
            });
          // The days may still be on their way when they weren't loaded before.
          await until(() => within()?.length, 4_000);
          const sets = within() ?? [];
          if (sets.length === 0) throw new CantMove("There are no upcoming sets in those dates.");
          await latest.current.startPreview.current(sets);
          await untilLayer("review");
          return `Opened a preview, ${shortDay(first)} to ${shortDay(last)}`;
        },
      }),
    },
  });
}
