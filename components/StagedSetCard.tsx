"use client";
// One set in the schedule review workspace (StagedScheduleModal): its date, the
// badges, a row per seat with the person in it, the "+ role" chips and the MD
// picker.
//
// Memoised, and that is why it is its own component. A season is fifty of these
// with several hundred dropdowns between them, and nearly everything done here
// (picking a card, resting on a name, swapping one person) changes one or two.
// So every prop is either about THIS set or keeps its identity between renders:
// the edits come through a ref, and the ×n load counts, which any swap can move
// on any card, come through a context that only the counts themselves read.
import { LockIcon } from "@/components/common/Glyphs";
import {
  createContext,
  memo,
  useContext,
  type CSSProperties,
  type RefObject,
} from "react";
import Badge from "./common/Badge";
import InfoTooltip from "./common/InfoTooltip";
import Select from "./common/Select";
import PlayerSelect, { type PlayerOption } from "./PlayerSelect";
import { tintVars } from "@/lib/colors";
import { type Instrument } from "@/lib/constants";
import { formatDay, formatTime } from "@/lib/dates";
import { isActiveForSet } from "@/lib/stagedPlan";
import {
  describeSeatWarning,
  seatKey,
  type RuleWarnings,
  type SeatWarning,
} from "@/lib/ruleWarnings";
import {
  ruleSentence,
  type RuleNames,
  type SchedulingRule,
} from "@/lib/schedulingRules";
import {
  resolveTeamCapacities,
  slottedRoles,
  teamSupportsMD,
  type TeamRoleDef,
} from "@/lib/teamRoles";
import type { ApiAdminUser, StagedSet } from "@/lib/types";

/** How many sets each person is on across the plan, for the ×n beside a seat. */
export const PlanCounts = createContext<Map<string, number>>(new Map());

/** Everything a card can change. All of it stays in the workspace until saved. */
export interface CardEdits {
  toggleSelected: (idx: number) => void;
  clearFlash: () => void;
  setSetLocked: (idx: number, locked: boolean) => void;
  autoScheduleSet: (idx: number) => void;
  add: (idx: number, role: Instrument, userId: string) => void;
  remove: (idx: number, userId: string, role: Instrument) => void;
  reassign: (
    idx: number,
    oldUserId: string,
    role: Instrument,
    newUserId: string
  ) => void;
  unlock: (idx: number, userId: string, role: Instrument) => void;
  deleteSlot: (idx: number, role: Instrument, userId?: string) => void;
  restoreRole: (idx: number, role: Instrument) => void;
  setMD: (idx: number, userId: string) => void;
}

/** The keyboard feedback playing over a card: what happened, and which time. */
export interface CardFlash {
  kind: "copied" | "pasted" | "undone";
  seq: number;
}

/**
 * The editor's identity for a staged set. Normally its start time (one
 * occurrence per time in a generated plan); Preview Mode stages real calendar
 * sets, where two can share an instant, so those carry an explicit id.
 */
export function stagingKey(set: StagedSet): string {
  return set.stagingId ?? set.startsAt;
}

interface StagedSetCardProps {
  set: StagedSet;
  // Where the set sits in the plan: the handle every edit takes.
  idx: number;
  catalog: TeamRoleDef[]; // the roles of this set's team
  preview: boolean;
  busy: boolean;
  color: string; // the set type's tint, "" for none
  selected: boolean;
  flash: CardFlash | null;
  // The person being pointed at, only when they are on this card.
  highlightedUserId: string | null;
  onHoverUser: (userId: string | null) => void;
  conflicted: Set<string>; // people on this set who aren't free for it
  cantFill: Set<Instrument>; // roles nobody available can fill
  heldByRule: Map<Instrument, SchedulingRule[]>; // roles a required rule holds open
  warnings: RuleWarnings | null; // null when no seat here breaks a rule
  ruleNames: RuleNames;
  nameOf: (userId: string) => string;
  userById: Map<string, ApiAdminUser>;
  mdInfo: (set: StagedSet) => {
    eligibleIds: Set<string>;
    mdUserId: string | null | undefined;
  };
  optionsFor: (set: StagedSet, role: Instrument) => PlayerOption[];
  edits: RefObject<CardEdits>;
}

/** One set's card. See the note at the top for how it stays cheap to redraw. */
function StagedSetCard({
  set,
  idx,
  catalog,
  preview,
  busy,
  color,
  selected,
  flash,
  highlightedUserId,
  onHoverUser,
  conflicted,
  cantFill,
  heldByRule,
  warnings,
  ruleNames,
  nameOf,
  userById,
  mdInfo,
  optionsFor,
  edits,
}: StagedSetCardProps) {
  // How many of this card's seats break a rule.
  const warnedSeats = warnings?.bySet.get(stagingKey(set)) ?? 0;
  const capacities = resolveTeamCapacities(catalog, set.slotCapacities);
  // The set's MD (only if still eligible) and who could take the role.
  const { eligibleIds: mdEligibleIds, mdUserId } = mdInfo(set);
  // A team without the MD role has no MD logic at all, so a leftover
  // requiresMD on one of its sets isn't something to flag.
  const supportsMD = teamSupportsMD(catalog);
  // Required-MD set with no eligible MD chosen → couldn't close it.
  const missingMD = supportsMD && set.requiresMD && !mdUserId;
  // How many slots are still empty on this card — the ⟳ button's
  // whole job, so it's what says whether there's anything to do.
  const openTotal = slottedRoles(catalog).reduce(
    (n, { key }) =>
      n +
      Math.max(
        0,
        capacities[key] -
          set.assignments.filter((a) => a.role === key).length
      ),
    0
  );
  // How much of THIS card is pinned, for its lock toggle.
  const lockedHere = set.assignments.filter((a) => a.locked).length;
  // Roles the team offers that this set doesn't want (zero slots and
  // nobody in them) — exactly the ones the card hides below, offered
  // back as "+ role" chips.
  const removedRoles = slottedRoles(catalog).filter(
    ({ key }) =>
      capacities[key] === 0 &&
      !set.assignments.some((a) => a.role === key)
  );
  // This set type's tint, if the admin picked one — a fifth
  // strength in light mode, half that in dark, where the same alpha
  // over a near-black card shouts. Both go in as custom properties
  // so the CSS below picks one per theme (see lib/colors.ts).
  const tint = tintVars(color, 0.2, 0.1);
  return (
    <div
      data-testid="staged-set-card"
      data-set-id={set.setId ?? stagingKey(set)}
      data-selected={selected || undefined}
      style={tint as CSSProperties | undefined}
      // Clicking the card's own space selects it for copy/paste;
      // clicking again lets it go. Clicks that land on a control
      // inside it are that control's business, so they're ignored
      // here rather than being swallowed into a selection.
      onClick={(e) => {
        const el = e.target as HTMLElement | null;
        if (
          el?.closest("button, a, input, select, textarea, [role='option']")
        ) {
          return;
        }
        edits.current.toggleSelected(idx);
      }}
      // Selection is the border taking the brand colour, and nothing
      // else. `indigo-*` is remapped to the favicon teal in
      // tailwind.config.ts, so this is the same blue as every primary
      // button — Tailwind's literal `blue-*` is a different hue and
      // reads as a stray colour on this page. Every card carries the
      // same 2px border whether or not it's picked, so selecting one
      // recolours it in place instead of nudging the row by a pixel,
      // and a ring on top of a border only ever read as a second,
      // blurrier edge.
      className={`relative flex w-72 shrink-0 cursor-pointer flex-col rounded-lg border-2 p-3 ${
        selected
          ? "border-indigo-500 dark:border-indigo-400"
          : "border-gray-200 dark:border-gray-700"
      } ${tint ? "bg-[var(--tint)] dark:bg-[var(--tint-dark)]" : ""}`}
    >
      {/* What just happened, said on the card it happened to — the
          keyboard gives no other feedback, and a paste onto a card
          that already looked similar is otherwise silent. It clears
          itself when the animation ends, so there's no timer to
          cancel on unmount, and it never eats a click on its way out. */}
      {flash && (
        <div
          key={flash.seq}
          role="status"
          onAnimationEnd={() => edits.current.clearFlash()}
          className="pointer-events-none absolute inset-x-0 top-2 z-10 flex animate-flash-fade justify-center"
        >
          <span className="flex items-center gap-1 rounded-full bg-indigo-600 px-2.5 py-1 text-xs font-semibold text-white shadow-md">
            {flash.kind === "copied" && "Copied!"}
            {flash.kind === "pasted" && "Pasted!"}
            {flash.kind === "undone" && (
              <>
                <UndoIcon />
                {/* The icon carries it visually; this is what a
                    screen reader gets instead. */}
                <span className="sr-only">Paste undone</span>
              </>
            )}
          </span>
        </div>
      )}
      <div className="mb-2 flex items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="truncate text-sm font-semibold">
            {set.label ?? "Worship Set"}
          </p>
          <p className="text-xs text-gray-500 dark:text-gray-400">
            {formatDay(set.startsAt)} · {formatTime(set.startsAt)}
          </p>
        </div>
        <div className="flex shrink-0 items-start gap-1.5">
          <div className="flex flex-col items-end gap-1">
            {/* Whether Apply creates this set or fills one that
                already exists (same name + time) — existing ones are
                never recreated, only filled. Every card in a preview
                is an existing set, so the badge says nothing there. */}
            {!preview && (
              <Badge tone={set.existing ? "amber" : "green"}>
                {set.existing ? "Already exists" : "New set"}
              </Badge>
            )}
            {/* How many of this card's seats break a rule — so a
                card with a problem is findable without reading every
                row of it. The seats themselves say which rule. */}
            {warnedSeats > 0 && (
              <Badge
                tone="yellow"
                title="Seats on this set break a scheduling rule. You can still save."
              >
                ! {warnedSeats}
              </Badge>
            )}
            {supportsMD && set.requiresMD && (
              <Badge tone={missingMD ? "amber" : "blue"}>
                {missingMD ? "No MD" : "MD ✓"}
              </Badge>
            )}
          </div>
          {/* Fill just this card's holes. Pinned to the card's top
              right corner (after the badges) so it's in the same
              place on every card, badges or not. */}
          <LockSetButton
            seats={set.assignments.length}
            locked={lockedHere}
            disabled={busy}
            onClick={() => edits.current.setSetLocked(idx, lockedHere < set.assignments.length)}
          />
          <FillSetButton
            openSlots={openTotal}
            disabled={busy}
            onClick={() => edits.current.autoScheduleSet(idx)}
          />
        </div>
      </div>

      <ul className="space-y-2">
        {slottedRoles(catalog).map(({ key: role, label: roleName }) => {
          const capacity = capacities[role];
          const filled = set.assignments.filter(
            (a) => a.role === role
          );
          const openSlots = Math.max(0, capacity - filled.length);
          // Worked out when a list is opened, not for every seat on the
          // screen: it checks everyone's availability.
          const options = () => optionsFor(set, role);

          // Hide roles this set doesn't want and nobody's in.
          if (capacity === 0 && filled.length === 0) return null;

          const noneAvailable = cantFill.has(role);
          // Somebody could play it; a required rule says they can't.
          // Checked after noneAvailable so a role that's both reads as
          // the harder fact — though the two can't actually overlap
          // (see ruleHeldRoles).
          const ruleHolds = !noneAvailable && heldByRule.has(role);
          return (
            <li key={role}>
              <span
                className={`text-xs font-medium ${
                  noneAvailable
                    ? "text-red-600 dark:text-red-400"
                    : ruleHolds
                      ? "text-indigo-700 dark:text-indigo-400"
                      : "text-gray-600 dark:text-gray-400"
                }`}
              >
                {roleName}
                {capacity > 1 && (
                  <span className="ml-1 text-gray-500 dark:text-gray-400">
                    ({filled.length}/{capacity})
                  </span>
                )}
                {noneAvailable && (
                  <span className="ml-1 font-semibold">
                    · no one available
                  </span>
                )}
                {ruleHolds && (
                  <>
                    <span className="ml-1 font-semibold">
                      · ! held by a rule
                    </span>
                    {/* WHICH rule, in its own words — "held by a
                        rule" is only actionable once you know which
                        one to go and change. */}
                    <span className="ml-1 align-middle">
                      <InfoTooltip
                        text={heldReason(heldByRule.get(role) ?? [], ruleNames)}
                      />
                    </span>
                  </>
                )}
              </span>
              <div className="mt-1 space-y-1">
                {/* Filled slots: swap or clear via the dropdown. */}
                {filled.map((a) => {
                  const brokenRules =
                    warnings?.bySeat.get(
                      seatKey(stagingKey(set), a.userId, role)
                    ) ?? [];
                  return (
                  <div
                    key={`${a.userId}-${role}`}
                    className="flex items-center gap-1.5"
                  >
                    {/* Leftmost, the way SetDetailModal's slot ✕ is:
                        removes this slot and takes the person in it
                        out with it. */}
                    <SlotDeleteButton
                      disabled={busy}
                      label={`Remove ${roleName} slot (${nameOf(
                        a.userId
                      )})`}
                      onClick={() => edits.current.deleteSlot(idx, role, a.userId)}
                    />
                    <LockCell
                      locked={!!a.locked}
                      onUnlock={() => edits.current.unlock(idx, a.userId, role)}
                    />
                    <PlayerSelect
                      selected={{
                        id: a.userId,
                        name: nameOf(a.userId),
                        // Same flags the open list puts on everyone
                        // else, so the person already in the slot
                        // isn't the one name without them.
                        available: !conflicted.has(a.userId),
                        inactive: !isActiveForSet(
                          userById.get(a.userId) ?? { id: a.userId },
                          set.teamId
                        ),
                        // The designated MD rides inside the box with
                        // the name, so the box still ends where every
                        // other box on the card ends.
                        tag:
                          a.userId === mdUserId ? "* (MD)" : undefined,
                      }}
                      options={options}
                      disabled={busy}
                      // Locked = you chose this person; the box is
                      // tinted so a hand-picked roster reads apart
                      // from the auto-filled one at a glance.
                      locked={a.locked}
                      warned={brokenRules.length > 0}
                      highlighted={highlightedUserId === a.userId}
                      // The control reports WHO is under the pointer
                      // — its own occupant while closed, or whichever
                      // option row you're on once it's open — so this
                      // just follows it. Safe as a direct set: the DOM
                      // fires the old element's mouseleave before the
                      // new one's mouseenter, so a clear can't land on
                      // top of a highlight that just started.
                      // Debounced — see the caller's `hoverUser`.
                      onHoverChange={onHoverUser}
                      widthClass="w-full min-w-0 flex-1"
                      onChange={(userId) =>
                        userId
                          ? edits.current.reassign(idx, a.userId, role, userId)
                          : edits.current.remove(idx, a.userId, role)
                      }
                    />
                    {/* WHICH rule, on hover or tap. The mark sits
                        outside the box, between it and the load
                        figure, so the box still ends where every
                        other box in the column ends. */}
                    {brokenRules.length > 0 && (
                      <InfoTooltip
                        variant="warn"
                        text={warnReason(brokenRules, ruleNames)}
                      />
                    )}
                    <LoadCell userId={a.userId} />
                  </div>
                  );
                })}

                {/* Empty slots: pick someone to fill them. */}
                {Array.from({ length: openSlots }).map((_, i) => (
                  /* The same columns as a filled row — an empty lock
                     cell and an empty load cell — so an unfilled
                     slot's box starts and ends exactly where the
                     filled ones above it do. */
                  <div
                    key={`add-${role}-${i}`}
                    className="flex items-center gap-1.5"
                  >
                    {/* Nobody to take with it, so no confirm needed
                        either — it just drops the empty slot. */}
                    <SlotDeleteButton
                      disabled={busy}
                      label={`Remove empty ${roleName} slot`}
                      onClick={() => edits.current.deleteSlot(idx, role)}
                    />
                    <LockCell locked={false} />
                    <PlayerSelect
                      selected={null}
                      options={options}
                      disabled={busy}
                      dashed
                      widthClass="w-full min-w-0 flex-1"
                      onChange={(userId) =>
                        userId && edits.current.add(idx, role, userId)
                      }
                    />
                    <LoadCell />
                  </div>
                ))}
              </div>
            </li>
          );
        })}
      </ul>

      {/* The way back from a ✕ — and the only way to add a role the
          template never wanted. Listed only when there IS one to add,
          so an untouched card carries nothing extra. */}
      {removedRoles.length > 0 && (
        <div className="mt-2 flex flex-wrap gap-1">
          {removedRoles.map(({ key, label }) => (
            <button
              key={key}
              type="button"
              disabled={busy}
              onClick={() => edits.current.restoreRole(idx, key)}
              title={`Add ${label} back to this set`}
              className="rounded-full border border-dashed border-gray-300 px-2 py-0.5 text-[10px]
                leading-4 text-gray-500 hover:border-indigo-400 hover:text-indigo-600
                disabled:opacity-50 dark:border-gray-600 dark:text-gray-400
                dark:hover:border-indigo-500 dark:hover:text-indigo-400"
            >
              + {label}
            </button>
          ))}
        </div>
      )}

      {/* MD picker: one per set, chosen from the assignees; only those
          who qualify (an MD on keys/electric/bass, not the WL) are
          clickable. Absent when nobody on the set qualifies, and for
          a team whose catalog has no MD role — the header's "No MD"
          badge is what says the seat is unfilled. */}
      {supportsMD && set.requiresMD && mdEligibleIds.size > 0 && (
        <div className="mt-2 border-t border-gray-100 pt-2 dark:border-gray-700">
          <Select
            label="MD"
            value={mdUserId ?? ""}
            disabled={busy}
            onChange={(e) => edits.current.setMD(idx, e.target.value)}
            className="py-1 text-xs"
          >
            <option value="">None</option>
            {Array.from(
              new Set(set.assignments.map((a) => a.userId))
            ).map((uid) => (
              <option
                key={uid}
                value={uid}
                disabled={!mdEligibleIds.has(uid)}
              >
                {nameOf(uid)}
                {mdEligibleIds.has(uid) ? "" : " — not eligible"}
              </option>
            ))}
          </Select>
        </div>
      )}
    </div>
  );
}

export default memo(StagedSetCard);

// An arrow curving back on itself — the universal "undo", and the whole message
// of the flash that carries it.
function UndoIcon() {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={2.2}
      strokeLinecap="round"
      strokeLinejoin="round"
      className="h-3.5 w-3.5"
      aria-hidden
    >
      <path d="M9 14 4 9l5-5" />
      <path d="M4 9h10a6 6 0 0 1 0 12h-3" />
    </svg>
  );
}

// Lock or unlock every seat on one card. Like the plan-wide toggle, it always
// offers the move that changes something: anything unlocked → Lock, all locked
// → Unlock. Dead on an empty card, where there are no seats to pin.
function LockSetButton({
  seats,
  locked,
  disabled,
  onClick,
}: {
  seats: number;
  locked: number;
  disabled: boolean;
  onClick: () => void;
}) {
  const allLocked = seats > 0 && locked === seats;
  const label =
    seats === 0
      ? "Nobody on this set to lock"
      : allLocked
        ? "Unlock this set, so Auto schedule may re-propose anyone on it"
        : `Lock this set's ${seats} seat${seats === 1 ? "" : "s"}, so Auto schedule leaves it alone`;
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled || seats === 0}
      title={label}
      aria-label={label}
      aria-pressed={allLocked}
      className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-xs
        transition-colors disabled:cursor-not-allowed disabled:opacity-40
        disabled:hover:bg-transparent ${
          allLocked
            ? "bg-indigo-100 text-indigo-700 hover:bg-indigo-200 dark:bg-indigo-900/40 dark:text-indigo-300"
            : "text-gray-500 dark:text-gray-400 hover:bg-indigo-50 hover:text-indigo-600 dark:hover:bg-indigo-900/30 dark:hover:text-indigo-400"
        }`}
    >
      <LockIcon open={!allLocked} />
    </button>
  );
}

// The ⟳ button in a card's top-right corner: auto-schedule this ONE set's
// empty slots, leaving everyone already on it exactly where they are. Greyed
// out (and saying so) when the roster is already full, so the button always
// tells you whether there's a hole to fill.
function FillSetButton({
  openSlots,
  disabled,
  onClick,
}: {
  openSlots: number;
  disabled: boolean;
  onClick: () => void;
}) {
  const full = openSlots === 0;
  const label = full
    ? "Every slot on this set is filled"
    : `Auto schedule this set's ${openSlots} empty slot${
        openSlots === 1 ? "" : "s"
      } — nobody already on it moves`;
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled || full}
      title={label}
      aria-label={label}
      className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-gray-500 dark:text-gray-400
        transition-colors hover:bg-indigo-50 hover:text-indigo-600
        disabled:cursor-not-allowed disabled:opacity-40 disabled:hover:bg-transparent
        disabled:hover:text-gray-400 dark:hover:bg-indigo-900/30 dark:hover:text-indigo-400"
    >
      <RefreshIcon />
    </button>
  );
}

// Two arrows chasing each other round a circle — the usual "refill this"
// glyph. Drawn rather than pulled in, like every other icon in the app.
function RefreshIcon() {
  return (
    <svg viewBox="0 0 20 20" fill="none" aria-hidden="true" className="h-4 w-4">
      <path
        d="M16.5 8.5A6.5 6.5 0 004.9 5.6M3.5 11.5a6.5 6.5 0 0011.6 2.9"
        stroke="currentColor"
        strokeWidth="1.75"
        strokeLinecap="round"
      />
      {/* The arrowheads: one at the top-left of the upper arc, one at the
          bottom-right of the lower, so the pair reads as a loop. */}
      <path
        d="M4.5 2.5v3.2h3.2M15.5 17.5v-3.2h-3.2"
        stroke="currentColor"
        strokeWidth="1.75"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

// The padlock column to the LEFT of a slot's dropdown: shown when you picked this
// person yourself (auto schedule will then keep them), and clicking it hands
// the slot back to the scheduler without emptying it. It keeps its width when
// there's no lock to draw, so every dropdown on a card starts at the same edge.
function LockCell({
  locked,
  onUnlock,
}: {
  locked: boolean;
  // Absent on an empty slot — there's nothing to unlock, the cell is a spacer.
  onUnlock?: () => void;
}) {
  return (
    <span className="flex w-4 shrink-0 justify-center text-xs">
      {locked && (
        <button
          type="button"
          onClick={onUnlock}
          aria-label="Unlock this slot"
          title="You picked this person — auto schedule will keep them. Click to unlock."
          className="leading-none text-indigo-700 hover:opacity-70 dark:text-indigo-400"
        >
          <LockIcon />
        </button>
      )}
    </span>
  );
}

// The ✕ at the head of a slot row: drops that slot from this one set. Same
// look, hit area and position (leftmost) as SetDetailModal's slot ✕, so the
// gesture reads the same in both places.
function SlotDeleteButton({
  label,
  disabled,
  onClick,
}: {
  label: string;
  disabled: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      aria-label={label}
      title={label}
      className="shrink-0 rounded p-0.5 text-xs leading-none text-gray-500 dark:text-gray-400
        hover:bg-red-50 hover:text-red-600 disabled:opacity-50
        dark:hover:bg-red-900/30 dark:hover:text-red-400"
    >
      ✕
    </button>
  );
}

// The load column to the RIGHT: how many sets this person is on in the plan.
// Fixed at the width of a two-digit count and right-aligned, and drawn (empty)
// for unfilled slots too — the point is that every dropdown in the column ends
// at the same edge, not that the number is snug.
function LoadCell({ userId }: { userId?: string }) {
  const counts = useContext(PlanCounts);
  const count = userId === undefined ? undefined : counts.get(userId) ?? 0;
  return (
    <span
      className="w-7 shrink-0 text-right text-xs tabular-nums text-gray-500 dark:text-gray-400"
      title={
        count === undefined
          ? undefined
          : `On ${count} set${count === 1 ? "" : "s"} this run`
      }
    >
      {count === undefined ? "" : `×${count}`}
    </span>
  );
}

/**
 * The (!) tooltip on a seat that breaks a rule. It names the rule and then says
 * outright that saving is still fine: a yellow mark that looked like a refusal
 * would have admins hunting for a way round something that was never in the
 * way.
 */
function warnReason(list: SeatWarning[], names: RuleNames): string {
  const reasons = list.map((w) => describeSeatWarning(w, names)).join("; ");
  return `${
    list.length === 1 ? "Breaks a rule you set" : "Breaks rules you set"
  }: ${reasons}. You can still save — rules only steer Auto schedule.`;
}

// The rules holding a seat open, in the exact words the rules editor shows —
// nothing added. The mark beside it already says it's held; what the reader
// needs from the (i) is WHICH rule to go and change.
function heldReason(held: SchedulingRule[], names: RuleNames): string {
  return held.map((r) => ruleSentence(r.params, names)).join("; ");
}
