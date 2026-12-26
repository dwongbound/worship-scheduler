"use client";
// A short row of choices where exactly one is on: how a calendar is drawn, which
// list is showing. One look everywhere, so two of them on a page read as the
// same kind of control.
//
// Buttons with aria-pressed rather than radios: each press changes what is on
// screen right away, and nothing here is submitted with a form.
import { ReactNode } from "react";

type Option<T extends string> = {
  value: T;
  label: ReactNode;
  // A count after the label ("Todo 3"), when the choice filters a list.
  count?: number;
};

export default function Segmented<T extends string>({
  options,
  value,
  onChange,
  label,
  size = "md",
  className = "",
}: {
  options: readonly Option<T>[];
  value: T;
  onChange: (value: T) => void;
  // What the group is for; read out, never shown.
  label: string;
  // "sm" is for a header that is already full.
  size?: "sm" | "md";
  className?: string;
}) {
  // A phone's finger needs the taller row whatever the size.
  const box = size === "sm" ? "px-2.5 text-xs sm:min-h-7" : "px-3 text-sm sm:min-h-8";
  return (
    <div
      role="group"
      aria-label={label}
      className={`inline-flex shrink-0 gap-0.5 rounded-lg border border-gray-200 bg-white p-0.5
        dark:border-gray-700 dark:bg-gray-800 ${className}`}
    >
      {options.map((option) => {
        const on = option.value === value;
        return (
          <button
            key={option.value}
            type="button"
            aria-pressed={on}
            onClick={() => onChange(option.value)}
            className={`inline-flex min-h-10 items-center gap-1.5 whitespace-nowrap rounded-md font-medium
              transition-colors duration-100 ${box} ${
                on
                  ? "bg-indigo-600 text-white"
                  : "text-gray-600 hover:bg-indigo-50 dark:text-gray-300 dark:hover:bg-gray-700"
              }`}
          >
            {option.label}
            {option.count !== undefined && (
              <span
                className={`min-w-5 rounded-full px-1.5 text-center text-xs tabular-nums ${
                  on ? "bg-white/25" : "bg-gray-100 dark:bg-gray-700"
                }`}
              >
                {option.count}
              </span>
            )}
          </button>
        );
      })}
    </div>
  );
}
