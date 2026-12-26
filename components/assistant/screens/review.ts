"use client";
// The schedule review: its grouping, its person filter, filling it, and the
// changes staged on it. Nothing here is saved until the admin saves the plan.
import { useRef, type RefObject } from "react";
import { findChoice, findPerson, shortDay } from "@/lib/assistant/find";
import { CantMove } from "@/lib/assistant/screen";
import { applyPlanChanges } from "@/lib/assistant/plan";
import type { AiSet } from "@/lib/aiSchedule";
import type { ApiAdminUser, StagedSet } from "@/lib/types";
import { useScreen } from "../useScreen";

export type ReviewGrouping = "type" | "chrono" | "linear";

const GROUPINGS = [
  ["type", "Type"],
  ["chrono", "Week"],
  ["linear", "Date"],
] as const satisfies readonly (readonly [ReviewGrouping, string])[];

/** What the workspace can only say once it has a plan: filled in as it draws. */
export interface ReviewTools {
  autoSchedule: () => void;
  aiSets: () => AiSet[];
  unsaved: boolean;
}

export function useReviewScreen(page: {
  open: boolean;
  preview: boolean;
  orgId: string;
  sets: StagedSet[];
  users: ApiAdminUser[];
  keyOf: (set: StagedSet) => string;
  grouping: ReviewGrouping;
  setGrouping: (grouping: ReviewGrouping) => void;
  filterUserIds: string[];
  setFilterUserIds: (ids: string[]) => void;
  tools: RefObject<ReviewTools | null>;
  /** Put this plan in place as one step of the workspace's own undo. */
  stage: (after: StagedSet[]) => void;
  /** Take that step back, unless the plan has been touched since. */
  unstage: (after: StagedSet[]) => boolean;
  close: () => void;
}): void {
  const nameOf = (id: string) => page.users.find((u) => u.id === id)?.name ?? "someone";
  // An undo is pressed long after its render, and must see the plan as it is.
  const latestUnstage = useRef(page.unstage);
  latestUnstage.current = page.unstage;
  useScreen(
    page.open
      ? {
          name: "review",
          ready: !!page.tools.current || page.sets.length > 0,
          about: () => {
            const days = page.sets.map((s) => s.startsAt).sort();
            return [
              page.preview
                ? "Reviewing sets already on the calendar. Edits are staged, not saved."
                : "Reviewing a newly planned schedule. None of it is saved.",
              ...(days.length > 0
                ? [`${days.length} sets, ${shortDay(new Date(days[0]))} to ${shortDay(new Date(days[days.length - 1]))}.`]
                : []),
              `Grouped by ${GROUPINGS.find(([key]) => key === page.grouping)?.[1].toLowerCase()}. Groupings: type, week, date.`,
              ...(page.filterUserIds.length > 0
                ? [`Showing only sets with: ${page.filterUserIds.map(nameOf).join(", ")}.`]
                : []),
            ];
          },
          unsaved: () =>
            page.tools.current?.unsaved ? "Close the review? Its changes will be lost." : null,
          plan: {
            read: () => ({ orgId: page.orgId, sets: page.tools.current?.aiSets() ?? [] }),
            apply: (changes) => {
              const { sets: after, applied } = applyPlanChanges(page.sets, changes, page.keyOf);
              if (applied.some(Boolean)) page.stage(after);
              return { applied, undo: () => latestUnstage.current(after) };
            },
          },
          handlers: {
            group: ({ by }) => {
              const [key, label] = findChoice(GROUPINGS, by);
              page.setGrouping(key);
              return `Grouped by ${label.toLowerCase()}`;
            },
            filter: ({ text }) => {
              if (text === undefined) throw new CantMove("The review filters by person only.");
              const person = text ? findPerson(page.users, text) : null;
              page.setFilterUserIds(person ? [person.id] : []);
              return person ? `Showing sets with ${person.name}` : "Showing every set";
            },
            "auto-schedule": () => {
              page.tools.current?.autoSchedule();
              return "Filled the open seats";
            },
            close: page.close,
          },
        }
      : null
  );
}
