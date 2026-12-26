"use client";
// Whether there is an assistant at all: someone signed in, on a computer (`lg`,
// where the desktop layout starts; the iPhone app has its own), on a server
// with an AI set up. Only then is any of its code loaded. Mounted once, in
// app/layout.tsx, so the conversation outlives the page it began on.
import dynamic from "next/dynamic";
import { usePathname } from "next/navigation";
import { useSession } from "next-auth/react";
import { useEffect, useState } from "react";
import { useOrgs } from "@/components/OrgProvider";
import { BOTTOM_NAV_MAX_WIDTH } from "@/lib/layout";
import { isChromelessPath } from "@/lib/publicPaths";

const AssistantDock = dynamic(() => import("./AssistantDock"), { ssr: false });

/** True from the first moment the window is as wide as a computer's. */
function useBeenWide(): boolean {
  const [wide, setWide] = useState(false);
  useEffect(() => {
    const query = window.matchMedia(`(min-width: ${BOTTOM_NAV_MAX_WIDTH}px)`);
    const look = () => query.matches && setWide(true);
    look();
    query.addEventListener("change", look);
    return () => query.removeEventListener("change", look);
  }, []);
  return wide;
}

export default function AssistantGate() {
  const { data: session } = useSession();
  const { orgs } = useOrgs();
  const wide = useBeenWide();
  const bare = isChromelessPath(usePathname());
  const userId = session?.user?.id;
  const wanted = wide && !bare && !!userId && !!orgs?.length;
  const [readyFor, setReadyFor] = useState<string | null>(null);

  // Asked once per person: the answer only changes with a deploy.
  useEffect(() => {
    if (!wanted || readyFor === userId) return;
    let cancelled = false;
    fetch("/api/assistant?orgId=all")
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (!cancelled && data?.ready === true) setReadyFor(userId);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [wanted, userId, readyFor]);

  if (!wanted || readyFor !== userId) return null;
  return <AssistantDock key={userId} userId={userId} />;
}
