"use client";
// Assignment dropdown for one roster slot (SetDetailModal). Unlike a native
// <select> — whose option list the OS positions however it likes (often
// centered over the control on macOS) — this opens a styled list *directly
// below* the box. It also marks people who can't serve at this set's time:
// they stay in the list (so you can see who they are) but are dimmed and
// flagged with a small "unavailable" pill, and available people are sorted to
// the top. People marked inactive on the set's team are flagged the same way.
// The flags are PILLS rather than "(unavailable)" text on purpose: the names
// they sit beside are long, and a parenthetical ate the room the name needed.
//
// Like common/Dropdown, the open list renders in a PORTAL on document.body,
// positioned with fixed coordinates measured from the control. It has to: the
// staged-review modal puts these inside horizontally-scrolling card rows
// (`overflow-x-auto`, which makes the vertical axis scroll too), so an
// absolutely-positioned list gets sliced off at the row's edge. At body level
// nothing clips it, and it flips above the control when the space below is
// too tight.
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import Badge, { type BadgeTone } from "./common/Badge";

export interface PlayerOption {
  id: string;
  name: string;
  available: boolean;
  // Marked inactive on this set's team — never auto-scheduled, but an admin can
  // still pick them by hand, so it's a label (like `available`), not a filter.
  inactive?: boolean;
  // How many times this person is already scheduled in the surrounding weeks
  // (±2 weeks of this set). Drives the "least-scheduled first" ordering and is
  // shown as a muted count. Optional — callers that don't compute it omit it.
  count?: number;
  // True when picking this person here would make them an eligible musical
  // director (an MD-capable role + they're an MD). Shows an "MD" pill in the
  // open list only — never on the collapsed control after selection.
  md?: boolean;
}

// Where the portaled list sits: pinned to the control's left edge and width,
// anchored from the top (hanging below) or the bottom (flipped above).
interface MenuPosition {
  left: number;
  width: number;
  top?: number;
  bottom?: number;
  maxHeight: number;
}

// Gap between the control and the list, and the margin kept off the viewport
// edge so the list never sits flush against it.
const MENU_GAP = 4;
const VIEWPORT_MARGIN = 8;
// The list is never narrower than this, whatever the control measures: names
// here run long ("Tapestry Worship" + an "unavailable" pill), and matching a
// narrow control's width truncated most of them. It still grows to a wider
// control, and shrinks on a phone too narrow to hold it.
const MENU_MIN_WIDTH = 288;
// Below this much room, squeezing the list is worse than flipping it above the
// control — a few visible names is not a usable picker.
const MIN_MENU_HEIGHT = 160;

// The control's default width. Exported because SetDetailModal draws read-only
// boxes that MIRROR this control (same width, border and padding) so admin and
// non-admin rosters line up — they have to move together.
export const PLAYER_SELECT_WIDTH = "w-56 sm:w-64";

interface PlayerSelectProps {
  // The person currently in this slot, or null for an empty slot. They're
  // excluded from `options` (they're already here), so the open list renders
  // them from this — which means the flags have to come along too, or the
  // current pick is the one row in the list with no "unavailable" pill on it.
  // Both default to "fine": omit them and the row reads as a plain name.
  selected: {
    id: string;
    name: string;
    available?: boolean;
    inactive?: boolean;
    // Their nearby serve count, same as an option's — including this set, since
    // they're on it. Omit to leave the ×n off (callers that don't count).
    count?: number;
    // A short marker drawn inside the control after the name (e.g. "(MD)").
    // It belongs to the PERSON in the slot, so it rides in the box with them
    // rather than trailing off the right edge and pushing the box around.
    tag?: ReactNode;
  } | null;
  // Assignable candidates (excludes whoever is already in `selected`), already
  // sorted available-first by the caller. A function is asked only while the
  // list is open: working out who is free is the slow part of a roster, and a
  // screen of closed controls has no use for the answer.
  options: PlayerOption[] | (() => PlayerOption[]);
  // What window the ×n counts were measured over, named for the badge's
  // title. The caller owns the window, so it owns the words too.
  countWindow?: string;
  // Called with the chosen user id, or "" to clear the slot (None).
  onChange: (userId: string) => void;
  disabled?: boolean;
  // Empty slots get a dashed, muted box to read as "nobody yet".
  dashed?: boolean;
  // Tailwind width class for the control. Defaults to PLAYER_SELECT_WIDTH; grid
  // layouts (the staged review modal) pass "w-full" to fill their column.
  widthClass?: string;
  // This slot was hand-picked and is pinned against a re-run of the scheduler
  // (staged review modal). Purely cosmetic here — an indigo box, so a locked
  // roster reads apart from an auto-filled one; the caller owns the state.
  locked?: boolean;
  // Draw this control as "the person under the cursor elsewhere". The staged
  // review modal sets it on every slot holding the person being hovered, so you
  // can see at a glance where else they're booked. Desktop-only by design (the
  // styling is gated behind `lg:`): it answers a question you can only ask with
  // a pointer, on a screen wide enough to show several sets at once.
  highlighted?: boolean;
  // This pick breaks one of the org's scheduling rules (lib/ruleWarnings.ts).
  // A yellow EDGE only — no fill, so the locked-indigo and hover-yellow
  // backgrounds still read underneath it, and so one warned seat in a column
  // doesn't become the loudest thing on the card. Advisory: the caller never
  // disables anything on the strength of it.
  warned?: boolean;
  // Who the pointer is resting on right now, or null for nobody. Fires for the
  // person in the CLOSED control, and — once the menu is open — for whichever
  // option row is under the cursor, so the highlight follows you down the list
  // and you can see where a candidate is already booked before picking them.
  onHoverChange?: (userId: string | null) => void;
}

export default function PlayerSelect({
  selected,
  options,
  countWindow = "the selected window",
  onChange,
  disabled,
  dashed,
  locked,
  highlighted,
  warned,
  onHoverChange,
  widthClass = PLAYER_SELECT_WIDTH,
}: PlayerSelectProps) {
  const [open, setOpen] = useState(false);

  // Opening or closing ends whatever the pointer was on — the control the
  // cursor sits over means something different either side of that switch.
  //
  // Guarded on the TRANSITION rather than on `open` itself: callers pass an
  // inline arrow, so this effect re-runs on every render, and an unguarded
  // clear would wipe the option-row hover below as fast as it was set.
  const wasOpen = useRef(open);
  useEffect(() => {
    if (open === wasOpen.current) return;
    wasOpen.current = open;
    onHoverChange?.(null);
  }, [open, onHoverChange]);

  // Type-to-search query, filtering the option list by name while open.
  const [query, setQuery] = useState("");
  const [position, setPosition] = useState<MenuPosition | null>(null);
  const ref = useRef<HTMLDivElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);

  // Measure the control and pin the list to it. Called on open and again
  // whenever anything moves the control underneath it.
  const measure = useCallback(() => {
    const el = ref.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const below = window.innerHeight - rect.bottom - MENU_GAP - VIEWPORT_MARGIN;
    const above = rect.top - MENU_GAP - VIEWPORT_MARGIN;
    // Hang below by default; flip up only when below is genuinely cramped AND
    // there's more room the other way.
    const flip = below < MIN_MENU_HEIGHT && above > below;
    // At least MENU_MIN_WIDTH, at most what the viewport holds, and never
    // narrower than the control it hangs off.
    const width = Math.min(
      Math.max(rect.width, MENU_MIN_WIDTH),
      window.innerWidth - 2 * VIEWPORT_MARGIN
    );
    // Pinned to the control's left edge, nudged back on-screen when the extra
    // width would push it off the right.
    const left = Math.max(
      VIEWPORT_MARGIN,
      Math.min(rect.left, window.innerWidth - width - VIEWPORT_MARGIN)
    );
    setPosition({
      left,
      width,
      ...(flip
        ? { bottom: window.innerHeight - rect.top + MENU_GAP }
        : { top: rect.bottom + MENU_GAP }),
      // Never taller than the room it has — the list scrolls inside instead of
      // running off the screen.
      maxHeight: Math.max(MIN_MENU_HEIGHT, flip ? above : below),
    });
  }, []);

  // Before paint, so the list never flashes at a stale position.
  useLayoutEffect(() => {
    if (open) measure();
  }, [open, measure]);

  // Keep it pinned while the page moves. Capture phase: the control usually
  // lives inside a scrollable modal body (and a scrolling card row), whose
  // scroll events don't bubble to window.
  useEffect(() => {
    if (!open) return;
    const reposition = () => measure();
    window.addEventListener("scroll", reposition, true);
    window.addEventListener("resize", reposition);
    return () => {
      window.removeEventListener("scroll", reposition, true);
      window.removeEventListener("resize", reposition);
    };
  }, [open, measure]);

  // Close on outside click or Escape.
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      const target = e.target as Node;
      // The list is outside `ref`'s subtree now that it's portaled, so it needs
      // its own check — otherwise every click inside it reads as an outside one.
      if (!ref.current?.contains(target) && !menuRef.current?.contains(target)) {
        setOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  // Reset the search each time the list closes; focus the box when it opens so
  // you can start typing a name immediately.
  useEffect(() => {
    if (open) searchRef.current?.focus();
    else setQuery("");
  }, [open]);

  const choose = (userId: string) => {
    onChange(userId);
    setOpen(false);
  };

  // Filter candidates by the typed query (case-insensitive substring). The
  // caller already sorted them (least-scheduled / available first), so we keep
  // that order.
  const q = query.trim().toLowerCase();
  const candidates = useMemo(() => {
    if (!open) return [];
    return typeof options === "function" ? options() : options;
  }, [open, options]);
  const filtered = useMemo(
    () =>
      q ? candidates.filter((o) => o.name.toLowerCase().includes(q)) : candidates,
    [candidates, q]
  );

  // The open list, portaled to the body so no scrolling ancestor can clip it.
  // z-[60] clears the modal's z-50 (same rung common/Dropdown's menu uses).
  const menu =
    open && position ? (
      <div
        ref={menuRef}
        style={{
          left: position.left,
          width: position.width,
          top: position.top,
          bottom: position.bottom,
          maxHeight: position.maxHeight,
        }}
        // Indigo-tinted surface so the open list reads as distinct from the
        // gray modal behind it. `flex-col` + a min-h-0 list lets the list
        // scroll inside whatever height the measurement allowed.
        className="fixed z-[60] flex flex-col overflow-hidden rounded-lg border border-indigo-200 bg-indigo-50 shadow-xl dark:border-indigo-700 dark:bg-indigo-900"
      >
        {/* Type-to-search: filters the list by name as you type. */}
        <div className="p-1.5">
          <input
            ref={searchRef}
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search by name…"
            className="w-full rounded border border-indigo-200 bg-white px-2 py-1 text-sm
              focus:border-indigo-500 focus:outline-none focus:ring-1 focus:ring-indigo-500
              dark:border-indigo-700 dark:bg-gray-800"
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                // Enter takes the first match — the reason to type at all.
                // The caller sorted the list (freshest/available first), so the
                // top row is the one the fill itself would pick.
                e.preventDefault();
                if (filtered[0]) choose(filtered[0].id);
                return;
              }
              if (e.key === "Escape") {
                // This control's Escape, not the modal's: every Modal closes on
                // a document-level keydown, so without stopping it here,
                // dismissing the list would close the dialog behind it too.
                e.preventDefault();
                e.stopPropagation();
                setOpen(false);
              }
            }}
          />
        </div>
        <ul role="listbox" className="min-h-0 flex-1 overflow-auto overscroll-contain pb-1">
          {/* "None" and the current occupant only show on an unfiltered list. */}
          {!q && (
            <OptionRow
              name="None"
              active={!selected}
              onClick={() => choose("")}
              // Nobody to trace — hovering the clear row clears the highlight.
              onHover={() => onHoverChange?.(null)}
            />
          )}
          {!q && selected && (
            <OptionRow
              // Flagged exactly like every other row, so the person already in
              // the slot reads the same way in the list as they do on the
              // control above it.
              name={selected.name}
              flags={
                <FlagChips
                  available={selected.available}
                  inactive={selected.inactive}
                />
              }
              count={selected.count}
              countWindow={countWindow}
              active
              onClick={() => choose(selected.id)}
              onHover={(hovering) => onHoverChange?.(hovering ? selected.id : null)}
            />
          )}
          {filtered.map((o) => (
            <OptionRow
              key={o.id}
              name={o.name}
              // "MD" flags who can be the musical director here; it sits
              // alongside the unavailable/inactive pills when both apply.
              flags={
                <FlagChips
                  md={o.md}
                  available={o.available}
                  inactive={o.inactive}
                />
              }
              count={o.count}
              countWindow={countWindow}
              // Unavailable/inactive people are dimmed but still selectable —
              // an admin can deliberately override and assign them anyway.
              muted={!o.available || o.inactive}
              onClick={() => choose(o.id)}
              onHover={(hovering) => onHoverChange?.(hovering ? o.id : null)}
            />
          ))}
          {/* Only a real search shows an empty-state; with no query, an empty
              candidate list (e.g. the only role-player is already selected)
              just shows "None" + the current pick, nothing more. */}
          {q && filtered.length === 0 && (
            <li className="px-3 py-1.5 text-sm text-gray-500 dark:text-gray-400">
              No matches.
            </li>
          )}
        </ul>
      </div>
    ) : null;

  return (
    <div className={`relative ${widthClass}`} ref={ref}>
      <button
        type="button"
        disabled={disabled}
        onClick={() => setOpen((o) => !o)}
        onMouseEnter={() => {
          // An empty slot has nobody to trace, so it reports nothing.
          if (!open && selected) onHoverChange?.(selected.id);
        }}
        onMouseLeave={() => onHoverChange?.(null)}
        aria-haspopup="listbox"
        aria-expanded={open}
        className={`flex w-full items-center justify-between gap-2 rounded border px-2 py-1 max-sm:py-2 text-left text-sm disabled:opacity-50
          ${
            // Exactly one border-colour utility, like the backgrounds below.
            // The warning wins the edge: it is the thing you came to notice.
            // `ring` rather than a second border width — a thicker border
            // would shift every other box on the card by a pixel.
            warned
              ? "border-yellow-500 ring-1 ring-yellow-500 dark:border-yellow-400 dark:ring-yellow-400"
              : dashed && !selected
                ? "border-dashed border-gray-300 text-gray-500 dark:border-gray-600 dark:text-gray-400"
                : locked
                  ? "border-indigo-400 font-medium dark:border-indigo-500"
                  : "border-gray-300 dark:border-gray-600"
          }
          ${
            // Backgrounds are kept in their own chain so exactly ONE bg utility
            // is ever emitted here. Two competing bg-* classes on one element
            // are decided by their order in Tailwind's output, not by the order
            // they're written in — a coin-flip we don't want to depend on. An
            // empty dashed box deliberately gets none, so the card's set-type
            // tint shows through it.
            dashed && !selected
              ? ""
              : locked
                ? "bg-indigo-100 dark:bg-indigo-900/40"
                : "bg-white dark:bg-gray-800"
          }
          ${
            // "This is the person you're pointing at, over here too." Filling
            // the box reads at a glance across a wall of cards in a way a border
            // doesn't. Safe to stack on the backgrounds above: a breakpoint
            // variant is emitted after its plain counterpart, so this reliably
            // wins at lg+ — which is also what keeps the whole effect desktop-
            // only. Yellow rather than amber: amber is the "unavailable" pill
            // that sits inside this very box.
            highlighted ? "lg:bg-yellow-200 lg:dark:bg-yellow-400/25" : ""
          }`}
      >
        {/* The name plus the flags that describe THIS pick. They live inside
            the box (not beside it) so every control in a column ends at the
            same edge whether or not its person is flagged — and so the flag
            can't be read as belonging to the next thing along the row. */}
        <span className="flex min-w-0 items-center gap-1">
          <span className="truncate">{selected ? selected.name : "None"}</span>
          <FlagChips
            available={selected?.available}
            inactive={selected?.inactive}
          />
          {selected?.tag && (
            <span className="shrink-0 text-xs font-medium text-indigo-700 dark:text-indigo-400">
              {selected.tag}
            </span>
          )}
        </span>
        <Chevron open={open} />
      </button>

      {menu && typeof document !== "undefined"
        ? createPortal(menu, document.body)
        : null}
    </div>
  );
}

function OptionRow({
  name,
  flags,
  active,
  disabled,
  muted,
  count,
  countWindow,
  onClick,
  onHover,
}: {
  // The name truncates on its own so the pills beside it always stay readable
  // — a single pre-joined string would have cut them off with it.
  name: string;
  flags?: ReactNode;
  active?: boolean;
  disabled?: boolean;
  // Dimmed but still clickable (e.g. an unavailable person an admin may
  // override). `disabled` blocks selection; `muted` only greys the row.
  muted?: boolean;
  // Times already scheduled in the window the caller counted; shown as a muted
  // badge so admins can see why the list is ordered the way it is.
  count?: number;
  // That window, named, for the badge's title — "October", or "the selected
  // window" where the caller offers a picker instead of a fixed month.
  countWindow?: string;
  onClick: () => void;
  // Pointer entered (true) or left (false) this row. The caller turns that into
  // the person it represents — "None" has none, so it reports a plain clear.
  onHover?: (hovering: boolean) => void;
}) {
  const dim = disabled || muted;
  return (
    <li role="option" aria-selected={!!active} aria-disabled={!!disabled}>
      <button
        type="button"
        disabled={disabled}
        onClick={onClick}
        onMouseEnter={() => onHover?.(true)}
        onMouseLeave={() => onHover?.(false)}
        className={`flex w-full items-center justify-between gap-2 px-3 py-1.5 text-left text-sm
          ${disabled ? "cursor-not-allowed" : "hover:bg-indigo-100 dark:hover:bg-indigo-800"}
          ${
            active
              ? "font-medium text-indigo-700 dark:text-indigo-200"
              : dim
                ? "text-gray-500 dark:text-gray-400"
                : "text-gray-800 dark:text-gray-100"
          }`}
      >
        <span className="flex min-w-0 items-center gap-1">
          <span className="truncate">{name}</span>
          {flags}
        </span>
        {count !== undefined && count > 0 && (
          <span
            className="shrink-0 text-xs text-gray-500 dark:text-gray-400"
            // Which window was counted is the caller's business — a fixed
            // month in the set detail modal, the admin's pick in the review
            // workspace — so the caller names it and this only says how many.
            title={`Already on ${count} set${count === 1 ? "" : "s"} in ${countWindow}`}
          >
            ×{count}
          </span>
        )}
      </button>
    </li>
  );
}

// The pills that ride beside a name, wherever one is drawn: on the control, on
// the selected row, and on every option. Small (Badge's "sm") so several fit
// without crowding out the name they describe, and toned by meaning — amber for
// a clash, gray for paused, indigo for the MD hint.
function FlagChips({
  md,
  available,
  inactive,
}: {
  md?: boolean;
  // Undefined means "not known / not flagged" — only an explicit false is a
  // clash, which is what lets `selected` omit the field entirely.
  available?: boolean;
  inactive?: boolean;
}) {
  const chips: { tone: BadgeTone; label: string; title: string }[] = [];
  if (md) {
    chips.push({
      tone: "indigo",
      label: "MD",
      title: "Picking them here makes them the musical director",
    });
  }
  if (available === false) {
    chips.push({
      tone: "amber",
      label: "unavailable",
      title: "Unavailable at this set's time",
    });
  }
  if (inactive) {
    chips.push({
      tone: "gray",
      label: "inactive",
      title: "Paused on this team — not auto-scheduled",
    });
  }
  return (
    <>
      {chips.map((c) => (
        <Badge key={c.label} tone={c.tone} size="sm" title={c.title}>
          {c.label}
        </Badge>
      ))}
    </>
  );
}

function Chevron({ open }: { open: boolean }) {
  return (
    <svg
      viewBox="0 0 20 20"
      fill="none"
      aria-hidden="true"
      className={`h-4 w-4 shrink-0 text-gray-400 transition-transform ${open ? "rotate-180" : ""}`}
    >
      <path
        d="M6 8l4 4 4-4"
        stroke="currentColor"
        strokeWidth="1.75"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}
