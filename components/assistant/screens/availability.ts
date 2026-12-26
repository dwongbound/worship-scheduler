"use client";
// Availability: month or week, which days are in view, and which requests.
import { useState } from "react";
import { dayOf, findChoice, monthOf, shortDay } from "@/lib/assistant/find";
import type { ApiAvailabilityRequest } from "@/lib/types";
import { useScreen } from "../useScreen";

const VIEWS = [
  ["month", "Month"],
  ["week", "Week"],
] as const;
const REQUESTS = [
  ["todo", "Requests to answer"],
  ["all", "All requests"],
] as const;

/** Gives back the day the calendar was asked to go to, for it to go there. */
export function useAvailabilityScreen(page: {
  ready: boolean;
  view: "month" | "week";
  setView: (view: "month" | "week") => void;
  requestFilter: "todo" | "all";
  setRequestFilter: (filter: "todo" | "all") => void;
  requests: ApiAvailabilityRequest[];
  refresh: () => Promise<void>;
}): Date | null {
  const [focusDay, setFocusDay] = useState<Date | null>(null);
  useScreen({
    name: "availability",
    ready: page.ready,
    about: () => [
      `The person's own availability, as a ${page.view}. Views: Month, Week.`,
      `Requests listed: ${page.requestFilter === "todo" ? "still to answer" : "all"}.`,
      ...(focusDay ? [`Last taken to ${shortDay(focusDay)}.`] : []),
      ...page.requests.slice(0, 5).map((r) => `Request: ${r.name}, ${r.startDate} to ${r.endDate}.`),
    ],
    refresh: page.refresh,
    handlers: {
      view: ({ view }) => {
        const [key, label] = findChoice(VIEWS, view);
        page.setView(key);
        return label;
      },
      date: ({ date }) => {
        const day = dayOf(date);
        setFocusDay(day);
        return page.view === "week"
          ? `Showing the week of ${shortDay(day)}`
          : `Showing ${monthOf(day)}`;
      },
      filter: ({ status }) => {
        const [key, label] = findChoice(REQUESTS, status || "all");
        page.setRequestFilter(key);
        return `Showing ${label.toLowerCase()}`;
      },
    },
  });
  return focusDay;
}
