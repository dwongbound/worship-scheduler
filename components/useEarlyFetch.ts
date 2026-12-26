"use client";
// A request sent as the app starts instead of after the session check.
//
// Opening any page needs three answers before the page's own data: who's signed
// in, their orgs and their profile. Asked one after another, that's a whole
// round trip of waiting for nothing: all three go by the same cookie, so the
// second two can be on their way while the first is checked. Nothing READS an
// early answer until the session says someone is signed in.
import { usePathname } from "next/navigation";
import { useSession } from "next-auth/react";
import { useCallback, useEffect, useRef } from "react";
import { isPublicPath } from "@/lib/publicPaths";

/**
 * Fetch `url`: the first call gets the answer already on its way (when the app
 * opened on a page that needs signing in), every later one asks again.
 */
export function useEarlyFetch(url: string): () => Promise<Response> {
  const pathname = usePathname();
  const { status } = useSession();
  const early = useRef<Promise<Response> | null>(null);
  const opened = useRef(false);

  useEffect(() => {
    if (opened.current) return;
    opened.current = true;
    if (isPublicPath(pathname)) return;
    early.current = fetch(url);
    // The caller handles a failure; until it asks, nobody is listening.
    early.current.catch(() => {});
  }, [pathname, url]);

  // Nobody is signed in, so this answer is a refusal. Whoever signs in next
  // must ask for themselves.
  useEffect(() => {
    if (status === "unauthenticated") early.current = null;
  }, [status]);

  return useCallback(() => {
    const answer = early.current ?? fetch(url);
    early.current = null;
    return answer;
  }, [url]);
}
