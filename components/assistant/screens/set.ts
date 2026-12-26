"use client";
// One set's own window, over the calendar or My Schedule.
import type { RefObject } from "react";
import { shortDay } from "@/lib/assistant/find";
import type { ApiSet } from "@/lib/types";
import { useScreen } from "../useScreen";

/** Speaks for the open set. `staged` holds its edits not saved yet, in words. */
export function useSetScreen(
  set: ApiSet | null,
  staged: RefObject<string[]>,
  close: () => void
): void {
  const title = set ? `${set.label ?? "Set"}, ${shortDay(new Date(set.startsAt))}` : "";
  useScreen(
    set && {
      name: "set",
      title,
      ready: true,
      about: () => [
        `A set is open: ${title} (setId ${set.id}).`,
        ...(staged.current.length > 0
          ? [`Edits to it not saved yet: ${staged.current.join("; ")}.`]
          : []),
      ],
      unsaved: () =>
        staged.current.length > 0 ? "Leave this set without saving its changes?" : null,
      handlers: { close },
    }
  );
}
