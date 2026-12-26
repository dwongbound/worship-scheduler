"use client";
import { useState } from "react";

/**
 * True from the first time `value` is. For a heavy dialog loaded on demand: the
 * page starts fetching it when it's about to be needed, and from then on keeps
 * it mounted, so closing and reopening is instant and nothing inside is lost.
 */
export function useOnceTrue(value: boolean): boolean {
  const [seen, setSeen] = useState(value);
  if (value && !seen) setSeen(true);
  return seen || value;
}
