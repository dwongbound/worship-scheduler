"use client";
// Client-side context providers. SessionProvider makes useSession() work in
// any client component; LoadingProvider gives the app one shared full-page
// loader (see components/LoadingProvider.tsx). AuthGate sits inside both so it
// can use the session + splash to hold rendering until a valid login is
// confirmed (no chrome flash for logged-out / ghost sessions).
import { SessionProvider } from "next-auth/react";
import { ReactNode } from "react";
import AssistantProvider from "@/components/AssistantProvider";
import AuthGate from "@/components/AuthGate";
import LoadingProvider from "@/components/LoadingProvider";
import MeProvider from "@/components/MeProvider";
import OrgProvider from "@/components/OrgProvider";

export default function Providers({ children }: { children: ReactNode }) {
  return (
    <SessionProvider>
      <LoadingProvider>
        <OrgProvider>
          {/* MeProvider wraps AuthGate: AuthGate's /api/me probe populates the
              shared profile so the profile/org-settings pages read it instead
              of refetching. */}
          <MeProvider>
            {/* The AI assistant's corner button; it shows only on screens
                that offer it, for admins, when AI is configured. */}
            <AssistantProvider>
              <AuthGate>{children}</AuthGate>
            </AssistantProvider>
          </MeProvider>
        </OrgProvider>
      </LoadingProvider>
    </SessionProvider>
  );
}
