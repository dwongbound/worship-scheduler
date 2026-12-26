"use client";
// "Today ‹ ›" at the right of a calendar's title: the same three buttons, in
// the same place, whichever calendar and whichever view of it.

const STEP_CLASS =
  "flex h-11 w-11 items-center justify-center rounded-lg text-gray-600 transition-colors " +
  "hover:bg-indigo-50 sm:h-9 sm:w-9 dark:text-gray-300 dark:hover:bg-gray-700";

export default function StepControls({
  unit,
  onStep,
  onToday,
}: {
  // What one step is, for the buttons' names ("Next month").
  unit: "month" | "week";
  onStep: (delta: 1 | -1) => void;
  onToday: () => void;
}) {
  return (
    <div className="flex shrink-0 items-center gap-1">
      <button
        type="button"
        onClick={onToday}
        className="touch-area rounded-lg px-3 py-1.5 text-sm font-medium text-gray-600 transition-colors
          hover:bg-indigo-50 dark:text-gray-300 dark:hover:bg-gray-700"
      >
        Today
      </button>
      <button type="button" onClick={() => onStep(-1)} aria-label={`Previous ${unit}`} className={STEP_CLASS}>
        <Chevron d="M12.5 15l-5-5 5-5" />
      </button>
      <button type="button" onClick={() => onStep(1)} aria-label={`Next ${unit}`} className={STEP_CLASS}>
        <Chevron d="M7.5 5l5 5-5 5" />
      </button>
    </div>
  );
}

/** One of the two arrows. */
function Chevron({ d }: { d: string }) {
  return (
    <svg viewBox="0 0 20 20" fill="none" className="h-4 w-4" aria-hidden="true">
      <path
        d={d}
        stroke="currentColor"
        strokeWidth="1.75"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}
