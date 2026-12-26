"use client";
// Admin-only "Approvals" tab: cover-takes and targeted swaps that have been
// taken/accepted and now need an admin's sign-off. Approve finalizes the
// handoff; reject undoes it (a swap snaps back to the original owners, a cover
// re-opens for someone else to take). Scoped to the admin org in the switcher.
import { useCallback, useEffect, useState } from "react";
import { roleLabel } from "@/lib/teamRoles";
import { useSession } from "next-auth/react";
import Badge from "@/components/common/Badge";
import Button from "@/components/common/Button";
import Card from "@/components/common/Card";
import CardActions from "@/components/common/CardActions";
import LoadFailed from "@/components/common/LoadFailed";
import InfoTooltip from "@/components/common/InfoTooltip";
import LoadingDots from "@/components/common/LoadingDots";
import { usePageLoading } from "@/components/LoadingProvider";
import { usePullToRefresh } from "@/components/PullToRefresh";
import { useApprovalsScreen } from "@/components/assistant/screens/admin";
import { SWAPS_CHANGED_EVENT } from "@/components/Navbar";
import { useOrgs } from "@/components/OrgProvider";
import { fetchJsonArray, orgHeaders } from "@/lib/api";
import Link from "next/link";
import { formatDay, formatTime } from "@/lib/dates";
import { setLinkPath } from "@/lib/setLink";
import type { ApiApproval, SwapSetRef } from "@/lib/types";

export default function ApprovalsPage() {
  const { status } = useSession();
  const { adminOrgId, isAdminAny } = useOrgs();
  const [items, setItems] = useState<ApiApproval[] | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);

  // The last load didn't arrive, so an empty list can't be trusted.
  const [loadFailed, setLoadFailed] = useState(false);

  const load = useCallback(async () => {
    if (!adminOrgId) return;
    let failed = false;
    const data = await fetchJsonArray<ApiApproval>(
      "/api/admin/approvals",
      { headers: orgHeaders(adminOrgId) },
      () => {
        failed = true;
      }
    );
    setLoadFailed(failed);
    setItems((shown) => (failed ? (shown ?? []) : data));
  }, [adminOrgId]);

  useEffect(() => {
    load();
  }, [load]);
  // Pending handoffs change as people take covers and accept swaps.
  usePullToRefresh(load);
  useApprovalsScreen(items, load);

  async function decide(
    item: ApiApproval,
    action: "approve" | "reject"
  ) {
    if (!adminOrgId) return;
    setBusyId(item.id);
    try {
      await fetch("/api/admin/approvals", {
        method: "POST",
        headers: { "Content-Type": "application/json", ...orgHeaders(adminOrgId) },
        body: JSON.stringify({ kind: item.kind, id: item.id, action }),
      });
      await load();
      // Refresh the navbar's Approvals dot (and swap dot) right away.
      window.dispatchEvent(new Event(SWAPS_CHANGED_EVENT));
    } finally {
      setBusyId(null);
    }
  }

  usePageLoading(!items && isAdminAny);

  if (status === "loading") return null;
  if (!isAdminAny) {
    return <p className="text-gray-500 dark:text-gray-400">You need admin access for this page.</p>;
  }
  if (!items) return null;

  return (
    <div className="space-y-6">
      {/* The explanation lives in the (i), the way every other section's does:
          it's read once, and after that it's three lines between you and the
          list you came for. */}
      <div className="flex items-center gap-1.5">
        <h1 className="text-2xl font-bold">Approvals</h1>
        <InfoTooltip text="Cover-takes and swaps waiting on your sign-off. Approve to finalize, or reject to undo (a swap goes back to the original people; a cover re-opens for someone else)." />
      </div>

      {loadFailed && <LoadFailed onRetry={load} />}
      {items.length === 0 ? (
        !loadFailed && <p className="text-gray-500 dark:text-gray-400">None.</p>
      ) : (
        <ul className="space-y-3">
          {items.map((item) => (
            <li key={`${item.kind}-${item.id}`}>
              <Card className="flex flex-wrap items-center justify-between gap-3">
                <div className="min-w-0">
                  {item.kind === "cover" ? (
                    <>
                      <p className="flex flex-wrap items-center gap-2 font-semibold">
                        <Badge tone="blue">Cover</Badge>
                        <SetName set={item.set} /> — {roleLabel(item.role)}
                      </p>
                      <p className="text-sm text-gray-600 dark:text-gray-400">
                        {when(item.set)} · <strong>{item.taker.name}</strong>{" "}
                        wants to cover{" "}
                        {item.originalOwner?.name ?? "someone"}’s slot
                      </p>
                    </>
                  ) : (
                    <>
                      <p className="flex flex-wrap items-center gap-2 font-semibold">
                        <Badge tone="indigo">Swap</Badge>
                        {roleLabel(item.role)}
                      </p>
                      <p className="text-sm text-gray-600 dark:text-gray-400">
                        <strong>{item.recipient.name}</strong> takes{" "}
                        <SetName set={item.receive} /> ({when(item.receive)});{" "}
                        <strong>{item.requester.name}</strong> takes{" "}
                        <SetName set={item.giveUp} /> ({when(item.giveUp)})
                      </p>
                    </>
                  )}
                  {item.reason && (
                    <p className="mt-1 text-sm italic text-gray-500 dark:text-gray-400">
                      “{item.reason}”
                    </p>
                  )}
                </div>
                <CardActions>
                  {busyId === item.id ? (
                    <LoadingDots className="text-indigo-700 dark:text-indigo-400" />
                  ) : (
                    <>
                      <Button size="sm" onClick={() => decide(item, "approve")}>
                        Approve
                      </Button>
                      <Button
                        size="sm"
                        variant="secondary"
                        onClick={() => decide(item, "reject")}
                      >
                        Reject
                      </Button>
                    </>
                  )}
                </CardActions>
              </Card>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

// A set's name, linking to its roster: the calendar opens with that set's
// detail modal already up (?set=<id>), so an approval about a set is one click
// from seeing who's actually on it.
function SetName({ set }: { set: SwapSetRef }) {
  return (
    <Link
      href={setLinkPath(set.id)}
      className="touch-area underline decoration-dotted underline-offset-2
        hover:text-indigo-600 dark:hover:text-indigo-400"
    >
      {set.label ?? "Worship Set"}
    </Link>
  );
}

// "Sun, Aug 3 · 7:00 PM" for a set reference.
function when(set: SwapSetRef): string {
  return `${formatDay(set.startsAt)} · ${formatTime(set.startsAt)}`;
}
