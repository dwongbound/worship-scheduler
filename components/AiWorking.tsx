"use client";
// The wait while AI looks over a schedule. It covers the whole screen on
// purpose: the answer is about the roster as it was sent, so nothing under it
// may change meanwhile. "Skip" is the way out, and Escape does the same: the
// schedule the rules made is already in place behind it, so skipping loses
// nothing.
import { useEffect } from "react";
import { createPortal } from "react-dom";
import AiIcon from "./common/AiIcon";
import Button from "./common/Button";
import RotalySpinner from "./common/RotalySpinner";

export default function AiWorking({ sets, onSkip }: { sets: number; onSkip: () => void }) {
  // Every Modal closes on a window keydown, so without this Escape would close
  // the schedule underneath. Caught in the capture phase, before theirs.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.stopPropagation();
      onSkip();
    };
    document.addEventListener("keydown", onKey, true);
    return () => document.removeEventListener("keydown", onKey, true);
  }, [onSkip]);

  return createPortal(
    <div
      role="dialog"
      aria-modal="true"
      aria-label="AI is scheduling"
      data-no-pull
      className="fixed inset-0 z-[70] flex items-center justify-center bg-black/40 p-4 backdrop-blur-sm"
    >
      <div className="w-full max-w-xs rounded-2xl bg-white p-6 text-center shadow-xl dark:bg-gray-800">
        <RotalySpinner className="mx-auto h-10 w-10 text-indigo-600 dark:text-indigo-400" />
        <p className="mt-4 flex items-center justify-center gap-1.5 font-semibold" role="status">
          <AiIcon className="h-4 w-4 text-indigo-500 dark:text-indigo-400" />
          AI is scheduling
        </p>
        <p className="mt-1 text-sm text-gray-500 dark:text-gray-400">
          Weighing {sets === 1 ? "this set" : `${sets} sets`} against your rules. This can take a
          minute or two.
        </p>
        <Button autoFocus variant="secondary" size="sm" className="mt-4" onClick={onSkip}>
          Skip
        </Button>
      </div>
    </div>,
    document.body
  );
}
