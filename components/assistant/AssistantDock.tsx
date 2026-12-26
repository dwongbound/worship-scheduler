"use client";
// The assistant's place on the screen: the sparkle in the corner, the panel it
// opens, the shortcut, and the way it steps aside for what it points at. Lent
// to a move of the screen: the router, the orgs, and that step aside.
import { usePathname, useRouter } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import AiIcon from "@/components/common/AiIcon";
import { useBeginNavigation } from "@/components/LoadingProvider";
import { useOrgs } from "@/components/OrgProvider";
import { chatKey } from "@/lib/assistant/chat";
import { CantMove, isAdminPage, pageAt } from "@/lib/assistant/screen";
import { actingOrgId } from "@/lib/orgBranding";
import { hasKeptPage } from "@/lib/pageCache";
import Panel from "./Panel";
import { useChat } from "./useChat";

/** Above modals (50) and their dropdowns (61), under a toast (70). */
const LAYER = "z-[65]";
/** The panel's width and its gap to the edge, in pixels. */
const PANEL_REACH = 384 + 24;

const isMac = () => /Mac/.test(navigator.platform);

export default function AssistantDock({ userId }: { userId: string }) {
  const router = useRouter();
  const beginNavigation = useBeginNavigation();
  const page = pageAt(usePathname());
  const { orgs, viewOrgId, setViewOrg, adminOrgId, setAdminOrg, isAdminOf, isAdminAny } = useOrgs();
  const [open, setOpen] = useState(false);
  const [onLeft, setOnLeft] = useState(false);
  const [said, setSaid] = useState("");
  const input = useRef<HTMLTextAreaElement>(null);
  const launcher = useRef<HTMLButtonElement>(null);
  /** What had the focus before the panel took it. */
  const cameFrom = useRef<HTMLElement | null>(null);

  const actingOrg = actingOrgId(viewOrgId, adminOrgId, isAdminOf);
  const chat = useChat({
    storeKey: chatKey(userId, actingOrg || viewOrgId),
    orgId: isAdminPage(page) ? adminOrgId : viewOrgId,
    scope: {
      orgId: actingOrg,
      adminOrgIds: (orgs ?? []).filter((o) => o.isAdmin).map((o) => o.id),
    },
    shell: {
      isAdmin: isAdminAny,
      goTo: (path) => {
        // The same as pressing its tab: a page seen before draws at once.
        if (!hasKeptPage(path)) beginNavigation();
        setOnLeft(false);
        router.push(path);
      },
      setOrg: (orgId) => {
        const org = orgs?.find((o) => o.id === orgId);
        if (orgId !== "all" && !org) throw new CantMove("You aren't in that org.");
        setViewOrg(orgId);
        if (org?.isAdmin) setAdminOrg(org.id);
        return org ? `Switched to ${org.name}` : "Showing every org";
      },
      pointedAt: (box) => setOnLeft(isUnder(box)),
    },
    announce: setSaid,
  });

  const openPanel = useCallback(() => {
    cameFrom.current = document.activeElement as HTMLElement | null;
    setOnLeft(false);
    setOpen(true);
  }, []);
  const close = useCallback(() => {
    setOpen(false);
    // Back to where they were; the launcher when that is gone. Next frame,
    // since the launcher isn't there until then.
    requestAnimationFrame(() => {
      const back = cameFrom.current;
      const usable = back?.isConnected && back !== document.body;
      (usable ? back : launcher.current)?.focus({ preventScroll: true });
    });
  }, []);

  // ⌘/ or Ctrl+/: opens it, brings the cursor back to it, or closes it. Free in
  // every browser, and not one of the review's copy, paste or undo keys.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "/" || !(e.metaKey || e.ctrlKey) || e.altKey) return;
      e.preventDefault();
      if (!open) openPanel();
      else if (document.activeElement !== input.current) input.current?.focus();
      else close();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, openPanel, close]);

  const side = onLeft ? "left" : "right";
  const keys = useMemo(() => (isMac() ? "⌘ /" : "Ctrl /"), []);
  return (
    <div data-assistant={open ? side : "closed"} className="hidden lg:block">
      {open ? (
        <Panel
          chat={chat}
          side={side}
          input={input}
          page={page}
          isAdmin={isAdminAny}
          onClose={close}
          className={LAYER}
        />
      ) : (
        <button
          ref={launcher}
          type="button"
          aria-label="Open assistant"
          title={`Assistant (${keys})`}
          onClick={openPanel}
          className={`assistant-launcher fixed bottom-6 right-6 ${LAYER} flex h-12 w-12 items-center justify-center rounded-full bg-indigo-600 text-white shadow-lg ring-1 ring-black/10 transition-colors hover:bg-indigo-700 motion-safe:animate-toast-in`}
        >
          <AiIcon className="h-6 w-6" />
        </button>
      )}
      {/* The one place a screen reader hears from this: whole answers and
          outcomes, never the words as they trickle in. */}
      <div role="status" className="sr-only">
        {said}
      </div>
    </div>
  );
}

/** Would the panel, in its usual corner, sit on top of this? */
function isUnder(box: DOMRect): boolean {
  return box.right > window.innerWidth - PANEL_REACH && box.left > PANEL_REACH;
}
