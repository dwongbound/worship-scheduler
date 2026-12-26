"use client";
// Gates the whole app behind a confirmed, valid login so a logged-out (or
// "ghost") session never flashes the navbar/page before the redirect.
//
// Two cases it closes:
//   • unauthenticated — proxy.ts already redirects at the edge, but if a
//     client somehow reaches a protected page with no session we push to
//     /login and show the splash instead of chrome.
//   • ghost session — a NextAuth JWT stays valid even after its user row
//     disappears (account deleted, or a dev reseed rebuilt the table with new
//     ids). proxy.ts only inspects the token, so it lets the request through.
//     We probe /api/me once: a 401 means the token's user is gone → sign out.
//
// Until that probe confirms the user, we render the full-screen splash rather
// than the app, so nothing leaks before we know who (if anyone) is logged in.
// Providers mounts once for the whole app, so this gates only the first load —
// later client navigations keep `verified` and render instantly.
import { forgetLook } from "@/lib/brandCache";
import { usePathname, useRouter } from "next/navigation";
import { signOut, useSession } from "next-auth/react";
import { useEffect, useState } from "react";
import LoadingScreen from "@/components/common/LoadingScreen";
import { shouldSendToJoin } from "@/lib/joinGate";
import { useMe } from "@/components/MeProvider";
import { forgetChats } from "@/lib/assistant/chat";
import { forgetPages } from "@/lib/pageCache";
import { isPublicPath } from "@/lib/publicPaths";

export default function AuthGate({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const router = useRouter();
  const { status } = useSession();
  const { refreshMe } = useMe();
  const isPublic = isPublicPath(pathname);
  // Flips true once /api/me confirms the session's user still exists.
  const [verified, setVerified] = useState(false);

  // Ghost-session probe: once "authenticated", confirm the user row exists.
  // The same probe routes accounts with no org membership to /join — they
  // can't use any page until they redeem an organization key. refreshMe() also
  // publishes the fetched profile to MeProvider, so the profile/org-settings
  // pages read it instead of firing their own /api/me on mount.
  useEffect(() => {
    if (isPublic || status !== "authenticated") return;
    let cancelled = false;
    refreshMe()
      .then(({ status: httpStatus, me }) => {
        if (cancelled) return;
        if (httpStatus === 401) {
          // Token's user is gone — clear the cookie and send to /login.
          forgetLook();
          signOut({ callbackUrl: "/login" });
          return;
        }
        // Only a real "you're in no org" answer sends them to /join; a failed
        // fetch leaves them where they are (lib/joinGate.ts).
        if (shouldSendToJoin(httpStatus, me, pathname)) {
          router.replace("/join");
        }
        setVerified(true);
      })
      .catch(() => {
        // Network hiccup — don't trap the user on the splash; a real ghost
        // still 401s on the next load.
        if (!cancelled) setVerified(true);
      });
    return () => {
      cancelled = true;
    };
  }, [status, isPublic, pathname, router, refreshMe]);

  // Belt-and-suspenders for the no-session case (proxy.ts handles it at the
  // edge, but if we ever get here client-side, redirect rather than render).
  useEffect(() => {
    if (status === "unauthenticated") {
      forgetPages();
      forgetChats();
    }
    if (!isPublic && status === "unauthenticated") {
      router.replace("/login");
    }
  }, [status, isPublic, router]);

  if (isPublic) return <>{children}</>;

  // Hold the splash until we're sure of a valid, logged-in user. Once verified
  // we keep rendering the app through transient "loading" states — e.g. a
  // session `update()` (profile save) momentarily flips status to "loading";
  // dropping back to the splash there would unmount and remount the whole page
  // (flashing the splash and wiping in-page state like a "Saved!" message).
  // A real sign-out surfaces as "unauthenticated", which still shows the splash
  // while the redirect effect above sends us to /login.
  if (!verified || status === "unauthenticated") {
    return <LoadingScreen />;
  }

  return <>{children}</>;
}
