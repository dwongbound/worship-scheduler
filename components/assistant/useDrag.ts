// Dragging the assistant by its header. It lies on top of the page and never
// moves it, so it is the panel that gets out of the way.
import { useEffect, useRef, useState, type PointerEvent, type RefObject } from "react";

/** Kept between the panel and every edge of the window, in pixels. */
const GAP = 8;

/** `resetOn`: when this changes, the panel goes back to its own place. */
export function useDrag(panel: RefObject<HTMLElement | null>, resetOn: string) {
  const [offset, setOffset] = useState({ x: 0, y: 0 });
  /** Where the pointer and the panel were when the drag began. */
  const from = useRef<{ pointer: { x: number; y: number }; offset: { x: number; y: number }; box: DOMRect } | null>(null);

  useEffect(() => {
    const reset = () => setOffset({ x: 0, y: 0 });
    reset();
    // A smaller window could leave it out of reach.
    window.addEventListener("resize", reset);
    return () => window.removeEventListener("resize", reset);
  }, [resetOn]);

  const end = () => {
    from.current = null;
  };
  return {
    style: { translate: `${offset.x}px ${offset.y}px` },
    handle: {
      onPointerDown: (e: PointerEvent<HTMLElement>) => {
        if (e.button !== 0 || (e.target as Element).closest("button") || !panel.current) return;
        e.currentTarget.setPointerCapture(e.pointerId);
        from.current = {
          pointer: { x: e.clientX, y: e.clientY },
          offset,
          box: panel.current.getBoundingClientRect(),
        };
      },
      onPointerMove: (e: PointerEvent<HTMLElement>) => {
        if (!from.current) return;
        const { pointer, offset: was, box } = from.current;
        const within = (by: number, start: number, end: number, size: number) =>
          Math.min(Math.max(by, GAP - start), size - GAP - end);
        setOffset({
          x: was.x + within(e.clientX - pointer.x, box.left, box.right, window.innerWidth),
          y: was.y + within(e.clientY - pointer.y, box.top, box.bottom, window.innerHeight),
        });
      },
      onPointerUp: end,
      onPointerCancel: end,
    },
  };
}
