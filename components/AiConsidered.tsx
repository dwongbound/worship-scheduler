"use client";
// "What AI considered": the reasons behind an AI schedule, folded away until
// someone asks. Its header says how many wishes had to give, so the one thing
// worth opening it for shows while it's shut. Everything in it was checked
// against the schedule that came out (lib/aiSchedule.ts applyAiAnswer).
import { useState } from "react";
import type { AiNoteKind, AiReport } from "@/lib/aiSchedule";
import AiIcon from "./common/AiIcon";

const KINDS: Record<AiNoteKind, { label: string; dot: string }> = {
  followed: { label: "Followed", dot: "bg-emerald-500" },
  compromise: { label: "Compromise", dot: "bg-amber-500" },
  missed: { label: "Couldn't do", dot: "bg-red-500" },
};

function Lines({ title, lines }: { title: string; lines: string[] }) {
  if (lines.length === 0) return null;
  return (
    <div>
      <p className="text-xs font-medium text-gray-500 dark:text-gray-400">
        {title} ({lines.length})
      </p>
      <ul className="mt-1 max-h-40 space-y-0.5 overflow-y-auto overscroll-contain text-gray-700 dark:text-gray-300">
        {lines.map((line, i) => (
          <li key={i}>{line}</li>
        ))}
      </ul>
    </div>
  );
}

export default function AiConsidered({ report }: { report: AiReport }) {
  const [open, setOpen] = useState(false);
  const count = (kind: AiNoteKind) => report.notes.filter((n) => n.kind === kind).length;
  const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;
  const headline = [
    plural(report.changes.length, "change"),
    count("compromise") > 0 && plural(count("compromise"), "compromise"),
    count("missed") > 0 && `${count("missed")} it couldn't do`,
  ].filter(Boolean);

  return (
    <div className="mt-3 rounded-lg border border-indigo-200 bg-indigo-50/60 text-sm dark:border-indigo-500/30 dark:bg-indigo-500/10">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
        className="flex min-h-11 w-full items-center gap-2 px-3 py-2 text-left"
      >
        <AiIcon className="h-4 w-4 text-indigo-700 dark:text-indigo-400" />
        <span className="min-w-0 flex-1">
          <span className="font-medium">What AI considered</span>
          <span className="ml-2 text-gray-500 dark:text-gray-400">{headline.join(" · ")}</span>
        </span>
        <svg
          viewBox="0 0 20 20"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
          className={`h-4 w-4 shrink-0 text-gray-500 dark:text-gray-400 transition-transform motion-reduce:transition-none ${open ? "rotate-180" : ""}`}
        >
          <path d="m5 7.5 5 5 5-5" />
        </svg>
      </button>
      {open && (
        <div className="space-y-3 border-t border-indigo-200 px-3 py-3 dark:border-indigo-500/30">
          {report.summary && <p className="text-gray-700 dark:text-gray-300">{report.summary}</p>}
          {report.notes.length > 0 && (
            <ul className="space-y-1.5">
              {report.notes.map((note, i) => (
                <li key={i} className="flex gap-2">
                  <span
                    aria-hidden="true"
                    className={`mt-1.5 h-2 w-2 shrink-0 rounded-full ${KINDS[note.kind].dot}`}
                  />
                  <span className="text-gray-700 dark:text-gray-300">
                    <span className="font-medium text-gray-900 dark:text-gray-100">
                      {KINDS[note.kind].label}:
                    </span>{" "}
                    {note.text}
                  </span>
                </li>
              ))}
            </ul>
          )}
          <Lines title="Seats AI changed" lines={report.changes} />
          <Lines title="Changes not allowed" lines={report.refused} />
        </div>
      )}
    </div>
  );
}
