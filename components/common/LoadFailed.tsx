"use client";
// What a page says when its data didn't arrive. An empty list means "nothing
// here", so a failed load must never look like one.
import Button from "./Button";

export default function LoadFailed({
  onRetry,
  busy = false,
}: {
  onRetry: () => void;
  busy?: boolean;
}) {
  return (
    <div
      role="alert"
      className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-amber-500/40
        bg-amber-500/10 px-4 py-3 text-sm text-amber-900 dark:text-amber-200"
    >
      <span>Couldn’t load this. Check your connection.</span>
      <Button variant="secondary" size="sm" onClick={onRetry} loading={busy}>
        Try again
      </Button>
    </div>
  );
}
