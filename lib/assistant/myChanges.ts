// Changes to the person's own seats and availability, suggested. Open to
// everyone, and only ever about themselves: a seat's short name comes from
// their own schedule or the covers they could take, and is checked again here.
import { FULL_DAY_MIN } from "../availability";
import { DAY_LABELS } from "../constants";
import { minutesToTimeLabel, toYmd } from "../dates";
import { openCoversFor } from "../openCovers";
import { prisma } from "../prisma";
import { count, dayIn, daysAfter, listOf, minuteIn, objectsIn, textIn, textsIn, type Input } from "./input";
import { endOf, seatRole, setInWords, type SetRow } from "./sets";
import { mySetsAhead } from "./setChanges";
import type { Session } from "./session";

export const MY_ASKS = [
  "confirm",
  "ask_for_cover",
  "cancel_cover",
  "take_cover",
  "block_days",
  "block_weekly",
  "free_days",
] as const;

/** Two months of single days is plenty for one change. */
const MAX_DAYS = 62;

/** The tool behind all of them. */
export async function changeMine(input: Input, s: Session): Promise<string> {
  const asks = objectsIn(input.changes);
  if (asks.length === 0) return 'Give at least one change in "changes".';
  const lines: string[] = [];
  for (const ask of asks) {
    switch (ask.do) {
      case "confirm":
        lines.push(await suggestConfirm(ask, s));
        break;
      case "ask_for_cover":
      case "cancel_cover":
        lines.push(await suggestCover(ask, s));
        break;
      case "take_cover":
        lines.push(await suggestTake(ask, s));
        break;
      case "block_days":
      case "free_days":
        lines.push(await suggestDays(ask, s));
        break;
      case "block_weekly":
        lines.push(await suggestWeekly(ask, s));
        break;
      default:
        lines.push(`"do" is one of: ${MY_ASKS.join(", ")}.`);
    }
  }
  return lines.join("\n");
}

const LOOK_FIRST = "Read their seats with my_schedule first.";

/** The caller's own seat behind a short name, on a set still to come. */
async function mySeat(s: Session, short: unknown) {
  const id = s.refs.id("seat", short);
  if (!id) return null;
  for (const set of await mySetsAhead(s)) {
    const seat = set.assignments.find((a) => a.id === id && a.userId === s.me.id);
    if (seat) return { seat, set, words: `${seatRole(s, set, seat)} on ${setInWords(set)}` };
  }
  return null;
}

async function suggestConfirm(ask: Input, s: Session): Promise<string> {
  const found = await Promise.all(textsIn(ask.seats).map((x) => mySeat(s, x)));
  const seats = found.filter((x) => x !== null);
  if (seats.length === 0) return LOOK_FIRST;
  const waiting = seats.filter((x) => x.seat.status === "PENDING");
  if (waiting.length === 0) return s.refuse("There's nothing left to confirm there.");
  return s.suggest({
    label: `Confirm ${listOf(waiting.map((x) => x.words))}`,
    change: { do: "my.confirm", assignmentIds: waiting.map((x) => x.seat.id) },
  });
}

/** Asking for cover, or taking that back. */
async function suggestCover(ask: Input, s: Session): Promise<string> {
  const found = await mySeat(s, textsIn(ask.seats)[0]);
  if (!found) return LOOK_FIRST;
  const { seat, set, words } = found;
  if (ask.do === "cancel_cover") {
    if (seat.status !== "SWAP_REQUESTED") return s.refuse(`You haven't asked for cover for ${words}.`);
    return s.suggest({
      label: `Stop asking for cover for ${words}`,
      warning: "you'll need to confirm it again",
      change: { do: "my.cover-cancel", assignmentId: seat.id },
    });
  }
  if (seat.status !== "PENDING" && seat.status !== "CONFIRMED") {
    return s.refuse(`${words} is already being handed over.`);
  }
  const messages = await s.sendsMessages(set.orgId, "COVER_REQUESTED");
  return s.suggest({
    label: `Ask for cover for ${words}`,
    ...(messages && { warning: "messages everyone who could take it", danger: true }),
    change: { do: "my.cover", assignmentId: seat.id, reason: textIn(ask.reason, 300) },
  });
}

async function suggestTake(ask: Input, s: Session): Promise<string> {
  const id = s.refs.id("seat", textsIn(ask.seats)[0]);
  const covers = await openCoversFor(
    s.me.id,
    s.inView.map((o) => o.id)
  );
  const cover = covers.find((c) => c.id === id);
  if (!cover) return "Read what they could take with open_covers first.";
  const mine = await prisma.assignment.findFirst({
    where: { setId: cover.setId, userId: s.me.id, role: cover.role },
    select: { id: true },
  });
  const set = { ...cover.set, team: s.teams.find((t) => t.id === cover.set.teamId) ?? null };
  const words = `${seatRole(s, set, { role: cover.role })} on ${setInWords(set)}`;
  if (mine) return s.refuse(`You're already on ${words}.`);
  const messages = await s.sendsMessages(cover.set.orgId, "COVER_TAKEN");
  return s.suggest({
    label: `Cover ${words} for ${cover.user.name}`,
    warning: `an admin has to approve it${messages ? `, and ${cover.user.name} is told` : ""}`,
    ...(messages && { danger: true }),
    change: { do: "my.take", assignmentId: cover.id },
  });
}

// ── Availability ──────────────────────────────────────────────────────────

/** The hours asked for: all day unless both ends are given. */
function hoursIn(ask: Input): { startMinute: number; endMinute: number; words: string } | null {
  if (!ask.start && !ask.end) return { startMinute: 0, endMinute: FULL_DAY_MIN, words: "all day" };
  const startMinute = ask.start ? minuteIn(ask.start) : 0;
  const endMinute = ask.end ? minuteIn(ask.end) : FULL_DAY_MIN;
  if (startMinute === null || endMinute === null || endMinute <= startMinute) return null;
  return {
    startMinute,
    endMinute,
    words: `${minutesToTimeLabel(startMinute)} to ${minutesToTimeLabel(endMinute)}`,
  };
}

/** The days asked for, from a list and a from/to stretch, today onward. */
function daysIn(ask: Input, s: Session): Date[] {
  const days = textsIn(ask.dates, MAX_DAYS + 1).flatMap((d) => dayIn(d) ?? []);
  const from = dayIn(ask.from);
  const to = dayIn(ask.to);
  if (from && to) {
    for (let d = from; d <= to && days.length <= MAX_DAYS; d = daysAfter(d, 1)) days.push(d);
  }
  const today = daysAfter(s.now, 0);
  const unique = new Map(days.filter((d) => d >= today).map((d) => [toYmd(d), d]));
  return [...unique.values()].sort((a, b) => a.getTime() - b.getTime());
}

/** "Sat, Jan 2 to Mon, Jan 4 and Fri, Jan 8": each run of days as one stretch. */
export function daysInWords(days: Date[]): string {
  const name = (d: Date) =>
    d.toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric" });
  const runs: Date[][] = [];
  for (const d of days) {
    const run = runs.at(-1);
    if (run && toYmd(daysAfter(run.at(-1)!, 1)) === toYmd(d)) run.push(d);
    else runs.push([d]);
  }
  return listOf(runs.map((r) => (r.length > 1 ? `${name(r[0])} to ${name(r.at(-1)!)}` : name(r[0]))));
}

/** Being blocked doesn't take anyone off a set they're already on. */
async function alreadyOn(s: Session, clashes: (set: SetRow) => boolean): Promise<string | undefined> {
  const sets = (await mySetsAhead(s)).filter(clashes);
  if (sets.length === 0) return undefined;
  const which = sets.length > 3 ? count(sets.length, "set") : listOf(sets.map(setInWords));
  return `you're already on ${which}, and this doesn't take you off`;
}

/** Whether a set runs into these hours of its own day. */
function during(set: SetRow, hours: { startMinute: number; endMinute: number }): boolean {
  const start = set.startsAt.getHours() * 60 + set.startsAt.getMinutes();
  return start < hours.endMinute && start + set.durationMinutes > hours.startMinute;
}

/** Blocking days, or freeing them. */
async function suggestDays(ask: Input, s: Session): Promise<string> {
  const days = daysIn(ask, s);
  if (days.length === 0) return 'Give days from today on, in "dates" or as "from" and "to".';
  if (days.length > MAX_DAYS) return s.refuse(`${MAX_DAYS} days is the most at once.`);
  const dates = days.map(toYmd);
  if (ask.do === "free_days") {
    return s.suggest({
      label: `Mark yourself free ${daysInWords(days)}`,
      warning: "clears everything blocked on those days",
      change: { do: "my.free", dates },
    });
  }
  const hours = hoursIn(ask);
  if (!hours) return 'Give "start" and "end" as HH:MM, or neither for all day.';
  const { words, ...minutes } = hours;
  const warning = await alreadyOn(s, (x) => dates.includes(toYmd(x.startsAt)) && during(x, minutes));
  return s.suggest({
    label: `Block ${daysInWords(days)}, ${words}`,
    ...(warning && { warning }),
    change: { do: "my.block", dates, ...minutes },
  });
}

/** The same hours every week. */
async function suggestWeekly(ask: Input, s: Session): Promise<string> {
  const named = textsIn(ask.weekdays, 7).map((d) => d.slice(0, 3).toLowerCase());
  const daysOfWeek = DAY_LABELS.flatMap((d, i) =>
    named.includes(d.slice(0, 3).toLowerCase()) ? [i] : []
  );
  const hours = hoursIn(ask);
  // Every day named has to be one, or the wrong pattern would be suggested.
  const readable = named.length > 0 && daysOfWeek.length === new Set(named).size;
  if (!readable || !hours) return 'Give "weekdays", and "start" and "end" as HH:MM.';
  const until = ask.until ? dayIn(ask.until) : null;
  if (ask.until && !until) return 'Give "until" as YYYY-MM-DD.';
  if (until && endOf({ startsAt: until, durationMinutes: 1440 }) < s.now) {
    return s.refuse("That end date has already passed.");
  }
  const { words, ...minutes } = hours;
  const warning = await alreadyOn(
    s,
    (x) =>
      daysOfWeek.includes(x.startsAt.getDay()) &&
      (!until || x.startsAt < daysAfter(until, 1)) &&
      during(x, minutes)
  );
  return s.suggest({
    label:
      `Block every ${listOf(daysOfWeek.map((d) => DAY_LABELS[d]))}, ${words}` +
      (until ? `, until ${daysInWords([until])}` : ""),
    ...(warning && { warning }),
    change: { do: "my.block-weekly", daysOfWeek, ...minutes, until: until && toYmd(until) },
  });
}
