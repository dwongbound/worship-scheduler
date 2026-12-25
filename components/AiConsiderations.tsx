"use client";
// "What the AI weighed": the review workspace's dropdown for a plan made with
// AI (StagedPlan.ai, from lib/aiScheduleRun.ts). Collapsed it's one line —
// the AI mark, how many trade-offs, and a chevron — so it never pushes the
// cards down unless asked. Open, it lists the compromises first (what was
// given up is what an admin has to check), then what was honoured, then notes.
//
// When the AI couldn't run (no key, an API error, a refusal) the same row
// says so in amber and that the plan is the ordinary rotation fill, so the
// admin is never left thinking the AI made a schedule it didn't.
import { useState } from "react";
import SparkleIcon from "./common/SparkleIcon";
import type { AiConsideration, AiPlanInfo } from "@/lib/aiSchedule";

const ORDER: AiConsideration["kind"][] = ["compromise", "followed", "note"];
const KIND_STYLE: Record<AiConsideration["kind"], { label: string; dot: string }> = {
  compromise: { label: "Trade-off", dot: "bg-amber-500" },
  followed: { label: "Followed", dot: "bg-emerald-500" },
  note: { label: "Note", dot: "bg-gray-400" },
};

export default function AiConsiderations({ ai }: { ai: AiPlanInfo }) {
  const [open, setOpen] = useState(false);

  if (ai.status === "skipped") {
    return (
      <p className="mt-3 flex items-start gap-2 rounded-md bg-amber-50 px-3 py-2 text-sm text-amber-800 dark:bg-amber-900/30 dark:text-amber-200">
        <SparkleIcon className="mt-0.5 h-4 w-4 shrink-0" />
        <span>
          The AI couldn’t make this schedule, so this is the usual rotation fill.{" "}
          {ai.reason}
        </span>
      </p>
    );
  }

  const items = [...ai.considerations].sort(
    (a, b) => ORDER.indexOf(a.kind) - ORDER.indexOf(b.kind)
  );
  const compromises = items.filter((c) => c.kind === "compromise").length;

  return (
    <div className="mt-3 rounded-lg border border-violet-200 bg-violet-50/60 dark:border-violet-500/30 dark:bg-violet-500/10">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        className="flex w-full items-center gap-2 px-3 py-2 text-left text-sm"
      >
        <SparkleIcon className="h-4 w-4 shrink-0 text-violet-500" />
        <span className="font-medium text-violet-900 dark:text-violet-100">
          What the AI weighed
        </span>
        <span className="text-violet-700/80 dark:text-violet-200/70">
          {compromises > 0
            ? `${compromises} trade-off${compromises === 1 ? "" : "s"}`
            : `${items.length} note${items.length === 1 ? "" : "s"}`}
        </span>
        <svg
          viewBox="0 0 20 20"
          fill="currentColor"
          aria-hidden="true"
          className={`ml-auto h-4 w-4 text-violet-500 transition-transform ${open ? "rotate-180" : ""}`}
        >
          <path
            fillRule="evenodd"
            d="M5.23 7.21a.75.75 0 0 1 1.06.02L10 11.06l3.71-3.83a.75.75 0 1 1 1.08 1.04l-4.25 4.39a.75.75 0 0 1-1.08 0L5.21 8.27a.75.75 0 0 1 .02-1.06Z"
            clipRule="evenodd"
          />
        </svg>
      </button>
      {open && (
        <div className="border-t border-violet-200 px-3 py-2 dark:border-violet-500/30">
          {items.length === 0 ? (
            <p className="text-sm text-gray-600 dark:text-gray-300">
              The AI didn’t flag anything: every rule and note was met.
            </p>
          ) : (
            <ul className="space-y-2">
              {items.map((c, i) => (
                <li key={i} className="flex gap-2 text-sm">
                  <span
                    className={`mt-1.5 h-2 w-2 shrink-0 rounded-full ${KIND_STYLE[c.kind].dot}`}
                    aria-hidden="true"
                  />
                  <span className="min-w-0">
                    <span className="sr-only">{KIND_STYLE[c.kind].label}: </span>
                    <span className="font-medium text-gray-900 dark:text-gray-100">{c.title}</span>
                    {c.detail && (
                      <span className="text-gray-600 dark:text-gray-300"> — {c.detail}</span>
                    )}
                  </span>
                </li>
              ))}
            </ul>
          )}
          <p className="mt-2 text-xs text-gray-500 dark:text-gray-400">
            Required rules were checked after the AI answered; anything it got
            wrong there was put back the usual way.
            {ai.usage
              ? ` Used ${(ai.usage.inputTokens + ai.usage.outputTokens).toLocaleString()} tokens.`
              : ""}
          </p>
        </div>
      )}
    </div>
  );
}
