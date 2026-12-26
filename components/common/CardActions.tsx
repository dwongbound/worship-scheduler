"use client";
// The buttons at the end of a card. On a phone they take the card's full width
// in equal shares at a 44px touch height; from `sm` up they sit at their own
// size on the right.
//
// Stretched, not centred, on phones: when one label wraps to two lines its
// neighbours grow to match instead of floating mid-row, a link among them
// included.
import { HTMLAttributes } from "react";

export default function CardActions({
  className = "",
  ...props
}: HTMLAttributes<HTMLDivElement>) {
  return (
    <div
      className={`flex w-full items-stretch gap-2 sm:w-auto sm:items-center
        [&>button]:min-h-11 [&>button]:flex-1 [&>button]:text-sm
        sm:[&>button]:min-h-0 sm:[&>button]:flex-none sm:[&>button]:text-xs
        [&>a]:h-auto [&>a]:min-h-11 [&>a]:w-11 sm:[&>a]:h-8 sm:[&>a]:min-h-0 sm:[&>a]:w-8 ${className}`}
      {...props}
    />
  );
}
