"use client";
// Keeps a growing list at its end while the reader is there, and leaves it
// alone the moment they scroll up to read something.
import { useCallback, useLayoutEffect, useRef, useState } from "react";

/** This close to the end still counts as being there. */
const NEAR = 60;

export function useStickToBottom() {
  const box = useRef<HTMLDivElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const following = useRef(true);
  const [atBottom, setAtBottom] = useState(true);

  const jump = useCallback(() => {
    following.current = true;
    setAtBottom(true);
    box.current?.scrollTo({ top: box.current.scrollHeight });
  }, []);

  useLayoutEffect(() => {
    const el = box.current;
    const inner = content.current;
    if (!el || !inner) return;
    let before = 0;
    const onScroll = () => {
      const near = el.scrollHeight - el.scrollTop - el.clientHeight < NEAR;
      // Only a scroll UP lets go. New lines also leave the end further away,
      // and those are what this is here to follow.
      if (near || el.scrollTop < before) following.current = near;
      before = el.scrollTop;
      setAtBottom(following.current);
    };
    const follow = () => {
      if (following.current) el.scrollTop = el.scrollHeight;
    };
    follow();
    el.addEventListener("scroll", onScroll, { passive: true });
    const grown = new ResizeObserver(follow);
    grown.observe(inner);
    grown.observe(el);
    return () => {
      el.removeEventListener("scroll", onScroll);
      grown.disconnect();
    };
  }, []);

  return { box, content, atBottom, jump };
}
