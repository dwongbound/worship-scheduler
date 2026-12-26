"use client";
// The full-screen loading wheel over /login while a sign-in is on its way out:
// from the press on any of its buttons until the next page replaces this one,
// or an error brings the form back. The iPhone app's is ios/App/SigningInCover.swift.
//
// It matters most for the home-screen web app on an iPhone. There Google opens
// in a sheet ON TOP of /login, and when the sheet closes /login is what's
// underneath until the callback has answered — which looked like being sent
// back to the start (Dylan 2026-12-24).
//
// Closing Google's sheet without signing in tells the page nothing, so the
// cover can't know. After a while in view it offers a way back instead.
import { useEffect, useState } from "react";
import Button from "@/components/common/Button";
import LoadingScreen from "@/components/common/LoadingScreen";

/** How long the cover is in view before it offers the way back. */
const WAY_BACK_AFTER_MS = 8000;

export default function SigningInCover({ onBack }: { onBack: () => void }) {
  const [slow, setSlow] = useState(false);

  // The clock restarts whenever the page comes back into view, so time spent
  // choosing an account at Google doesn't count as this page being slow.
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>;
    const restart = () => {
      clearTimeout(timer);
      setSlow(false);
      timer = setTimeout(() => setSlow(true), WAY_BACK_AFTER_MS);
    };
    restart();
    window.addEventListener("focus", restart);
    document.addEventListener("visibilitychange", restart);
    return () => {
      clearTimeout(timer);
      window.removeEventListener("focus", restart);
      document.removeEventListener("visibilitychange", restart);
    };
  }, []);

  // The browser's Back button can restore this page exactly as it was left,
  // cover and all: that is someone who came back, so show them the form.
  useEffect(() => {
    const onShow = (e: PageTransitionEvent) => {
      if (e.persisted) onBack();
    };
    window.addEventListener("pageshow", onShow);
    return () => window.removeEventListener("pageshow", onShow);
  }, [onBack]);

  return (
    <>
      <LoadingScreen />
      {slow && (
        <div className="fixed inset-x-0 bottom-[calc(2.5rem+env(safe-area-inset-bottom))] z-30 flex justify-center">
          <Button variant="secondary" onClick={onBack}>
            Back to sign in
          </Button>
        </div>
      )}
    </>
  );
}
