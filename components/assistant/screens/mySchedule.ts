"use client";
// My Schedule: how far ahead it looks, and the sets on it.
import { findChoice } from "@/lib/assistant/find";
import { NotHere, untilLayer } from "@/lib/assistant/screen";
import { SET_MANAGER_HORIZONS } from "@/lib/constants";
import type { ApiSet } from "@/lib/types";
import { useScreen } from "../useScreen";

const VIEWS = SET_MANAGER_HORIZONS.map((h) => [String(h.months), h.label] as const);

export function useMyScheduleScreen(page: {
  ready: boolean;
  sets: ApiSet[] | null;
  mineCount: number;
  months: number;
  setMonths: (months: number) => void;
  openSet: (setId: string) => void;
  refresh: () => Promise<void>;
}): void {
  useScreen({
    name: "my-schedule",
    ready: page.ready,
    about: () => {
      const view = VIEWS.find(([months]) => months === String(page.months))?.[1];
      return [
        `My Schedule lists the person's own sets (${page.mineCount} seats), covers and swaps.`,
        `It shows: ${view}. Views: ${VIEWS.map(([, label]) => label).join(", ")}.`,
      ];
    },
    refresh: page.refresh,
    handlers: {
      view: ({ view }) => {
        const [months, label] = findChoice(VIEWS, view);
        page.setMonths(Number(months));
        return label;
      },
      "open-set": async ({ setId }) => {
        if (!page.sets?.some((s) => s.id === setId)) throw new NotHere("That set isn't listed here.");
        page.openSet(setId);
        const set = await untilLayer("set");
        return `Opened ${set.title}`;
      },
    },
  });
}
