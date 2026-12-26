"use client";
// Create: planning new sets for some dates, which opens the review.
import { dayOf, shortDay } from "@/lib/assistant/find";
import { CantMove, untilLayer } from "@/lib/assistant/screen";
import type { ApiAvailabilityRequest, ApiSetTemplate } from "@/lib/types";
import { useScreen } from "../useScreen";

export function useCreateScreen(page: {
  ready: boolean;
  templates: ApiSetTemplate[] | null;
  requests: ApiAvailabilityRequest[] | null;
  /** Something is typed into the availability request form. */
  typed: boolean;
  generate: (dates: { startDate: string; endDate: string }) => Promise<void>;
  refresh: () => Promise<void>;
}): void {
  useScreen({
    name: "create",
    ready: page.ready,
    about: () => [
      `Weekly set times: ${page.templates?.map((t) => t.label).join(", ") || "none"}.`,
      `"preview" here plans new sets from those times for the dates given.`,
      ...(page.requests ?? [])
        .slice(0, 5)
        .map((r) => `Availability request: ${r.name}, ${r.startDate} to ${r.endDate} (requestId ${r.id}).`),
    ],
    unsaved: () => (page.typed ? "Leave without sending the request you started?" : null),
    refresh: page.refresh,
    handlers: {
      preview: async ({ from, to }) => {
        const [first, last] = [dayOf(from), dayOf(to)];
        if (last < first) throw new CantMove("Those dates are the wrong way round.");
        await page.generate({ startDate: from, endDate: to });
        await untilLayer("review", 2_000).catch(() => {
          throw new CantMove("There was nothing to plan in those dates.");
        });
        return `Planned ${shortDay(first)} to ${shortDay(last)}`;
      },
    },
  });
}
