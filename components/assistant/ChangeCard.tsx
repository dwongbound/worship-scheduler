"use client";
// The changes that came with an answer, in our own words. Nothing on this card
// has happened until Apply is pressed. One that can't be taken back, or that
// messages other people, looks it and has to be ticked by hand.
import { useState } from "react";
import Button from "@/components/common/Button";
import Checkbox from "@/components/common/Checkbox";
import type { ChatItem, ItemState } from "@/lib/assistant/chat";

interface ChangeCardProps {
  items: ChatItem[];
  /** The answer isn't finished: more may be coming. */
  waiting: boolean;
  applying: boolean;
  canUndo: boolean;
  /** Some of what was applied can't be taken back. */
  partUndo: boolean;
  onApply: (ids: string[]) => void;
  onDismiss: (ids: string[]) => void;
  onUndo: () => void;
}

const OUTCOME: Record<Exclude<ItemState, "open">, { mark: string; word: string; tone: string }> = {
  applying: { mark: "…", word: "Applying", tone: "text-gray-500 dark:text-gray-400" },
  applied: { mark: "✓", word: "Applied", tone: "text-emerald-700 dark:text-emerald-400" },
  failed: { mark: "✕", word: "Not applied", tone: "text-red-600 dark:text-red-400" },
  dismissed: { mark: "–", word: "Dismissed", tone: "text-gray-500 dark:text-gray-400" },
  undone: { mark: "↺", word: "Undone", tone: "text-gray-500 dark:text-gray-400" },
};

export default function ChangeCard({
  items,
  waiting,
  applying,
  canUndo,
  partUndo,
  onApply,
  onDismiss,
  onUndo,
}: ChangeCardProps) {
  /** Ticks the person flipped away from how each one started. */
  const [flipped, setFlipped] = useState<Set<string>>(new Set());
  const open = items.filter((i) => i.state === "open");
  const alone = items.length === 1;
  const isPicked = ({ suggestion: s }: ChatItem) =>
    alone || !!s.danger === flipped.has(s.id);
  const picked = open.filter(isPicked);
  const danger = picked.some((i) => i.suggestion.danger);

  const flip = (id: string) =>
    setFlipped((was) => {
      const next = new Set(was);
      if (!next.delete(id)) next.add(id);
      return next;
    });

  return (
    <div className="overflow-hidden rounded-xl border border-gray-200 dark:border-gray-600">
      <ul className="max-h-72 divide-y divide-gray-200 overflow-y-auto overscroll-contain dark:divide-gray-600">
        {items.map((item) => (
          <li key={item.suggestion.id} className="px-3 py-2">
            <Row
              item={item}
              ticked={isPicked(item)}
              onTick={alone ? undefined : () => flip(item.suggestion.id)}
            />
          </li>
        ))}
      </ul>
      {(open.length > 0 || canUndo) && (
        <div className="flex items-center justify-end gap-2 border-t border-gray-200 bg-gray-50 px-3 py-2 dark:border-gray-600 dark:bg-gray-900/40">
          {canUndo && (
            <div className="mr-auto flex items-center gap-2 text-xs text-gray-600 dark:text-gray-400">
              <Button size="sm" variant="secondary" loading={applying} onClick={onUndo}>
                Undo
              </Button>
              {partUndo && <span>Not all of it can be undone</span>}
            </div>
          )}
          {open.length > 0 && (
            <>
              <Button
                size="sm"
                variant="ghost"
                disabled={applying}
                onClick={() => onDismiss(open.map((i) => i.suggestion.id))}
              >
                Dismiss
              </Button>
              <Button
                size="sm"
                variant={danger ? "danger" : "primary"}
                disabled={waiting || applying || picked.length === 0}
                onClick={() => onApply(picked.map((i) => i.suggestion.id))}
              >
                {applyLabel(picked.length, items.length)}
              </Button>
            </>
          )}
        </div>
      )}
    </div>
  );
}

/** "Apply", "Apply all" or "Apply 2". */
function applyLabel(picked: number, all: number): string {
  if (all === 1 || picked === 0) return "Apply";
  return picked === all ? "Apply all" : `Apply ${picked}`;
}

/** One change: what it does, what to know first, and what became of it. */
function Row({ item, ticked, onTick }: { item: ChatItem; ticked: boolean; onTick?: () => void }) {
  const { suggestion, state, note } = item;
  const words = (
    <>
      <span className={suggestion.danger && state === "open" ? "font-medium text-red-700 dark:text-red-400" : ""}>
        {suggestion.label}
      </span>
      {suggestion.warning && state === "open" && (
        <span className="mt-0.5 block text-xs text-amber-700 dark:text-amber-300">
          ⚠ {suggestion.warning}
        </span>
      )}
    </>
  );
  if (state === "open") {
    return onTick ? (
      <Checkbox rowTarget checked={ticked} onChange={onTick} label={words} />
    ) : (
      <div>{words}</div>
    );
  }
  const { mark, word, tone } = OUTCOME[state];
  return (
    <div className="flex gap-2">
      <span className={`w-4 shrink-0 text-center font-semibold ${tone}`} aria-hidden="true">
        {mark}
      </span>
      <div className={`min-w-0 ${state === "dismissed" || state === "undone" ? "text-gray-500 dark:text-gray-400" : ""}`}>
        {words}
        <span className="sr-only">, {word}</span>
        {note && <span className={`mt-0.5 block text-xs ${OUTCOME.failed.tone}`}>{note}</span>}
      </div>
    </div>
  );
}
