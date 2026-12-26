"use client";
// A page tells the assistant about itself: what it shows, and the moves it can
// make (lib/assistant/screen.ts). Kept in a ref, so a page that calls this
// never renders again because of it, and the assistant always reads the page
// as it is now rather than as it was when it mounted.
import { useLayoutEffect, useRef } from "react";
import { addScreen, type Screen } from "@/lib/assistant/screen";

/** On screen for as long as this is mounted. Null = nothing to speak for. */
export function useScreen(screen: Screen | null): void {
  const latest = useRef<Screen>({ name: "calendar", ready: false, about: () => [], handlers: {} });
  useLayoutEffect(() => {
    if (screen) latest.current = screen;
  });
  const name = screen?.name;
  useLayoutEffect(() => {
    if (name) return addScreen(latest);
  }, [name]);
}
