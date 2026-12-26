// Changes to sets on the calendar, suggested. Each is checked against the db as
// it is now, worded by us, and handed over to be applied; the routes behind the
// app's own buttons check it all again. Admins only, songs aside: anyone on a
// set may edit its songs, as in the app.
import { loadAiContext } from "../aiDraft";
import type { AiSet } from "../aiSchedule";
import {
  MAX_SONGS_PER_SET,
  MAX_SONG_TITLE_LENGTH,
  normalizeSongKey,
  SONG_KEYS,
  type SlotCapacityMap,
} from "../constants";
import { minutesToTimeLabel } from "../dates";
import { validateSetPractice } from "../practices";
import { prisma } from "../prisma";
import { describeSetlistChange } from "../setlist";
import { count, atMinute, dayIn, listOf, minuteIn, objectsIn, roleIn, textIn, type Input } from "./input";
import { checkPlanChanges } from "./plan";
import type { PlanChange, SetChange } from "./protocol";
import { endOf, nameOfSet, readSets, setInWords, setNamed, type SetRow } from "./sets";
import type { Session } from "./session";

export const SET_ASKS = [
  "create",
  "edit",
  "delete",
  "seat",
  "add_practice",
  "remove_practice",
] as const;

/** "Sun, Jan 3 at 9:00 AM". */
const whenInWords = (at: Date): string =>
  `${at.toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric" })} at ` +
  minutesToTimeLabel(at.getHours() * 60 + at.getMinutes());

/** The tool behind every change to a set but its songs. */
export async function changeSets(input: Input, s: Session): Promise<string> {
  const asks = objectsIn(input.changes);
  if (asks.length === 0) return 'Give at least one change in "changes".';
  const lines: string[] = [];
  for (const ask of asks) {
    if (ask.do === "seat") continue;
    if (ask.do === "create") {
      lines.push(await suggestCreate(ask, s));
      continue;
    }
    const set = await editable(ask, s);
    if (typeof set === "string") lines.push(set);
    else if (ask.do === "edit") lines.push(await suggestEdit(ask, set, s));
    else if (ask.do === "delete") lines.push(await suggestDelete(set, s));
    else if (ask.do === "add_practice") lines.push(await suggestPractice(ask, set, s));
    else if (ask.do === "remove_practice") lines.push(await suggestPracticeGone(ask, set, s));
    else lines.push(`"do" is one of: ${SET_ASKS.join(", ")}.`);
  }
  // Seats are judged together, since a swap is two of them.
  const seats = asks.filter((a) => a.do === "seat");
  if (seats.length > 0) lines.push(...(await suggestSeats(seats, s)));
  return lines.join("\n");
}

/** The set a change is about, if this person may change it, or why not. */
async function editable(ask: Input, s: Session): Promise<SetRow | string> {
  const set = await setNamed(s, ask.set);
  if (!set) return "Look that set up with find_sets first.";
  if (!s.isAdminOf(set.orgId)) return s.refuse(`Only an admin can change ${setInWords(set)}.`);
  if (endOf(set) < s.now) return s.refuse(`${setInWords(set)} has already happened.`);
  return set;
}

/** Whether changes in this org reach people as calendar invites. */
async function sendsInvites(orgId: string): Promise<boolean> {
  const org = await prisma.org.findUnique({
    where: { id: orgId },
    select: { googleCalRefreshToken: true, googleCalendarId: true },
  });
  return !!org?.googleCalRefreshToken && !!org.googleCalendarId;
}

/** The warning for a change everyone on the set hears about, if they will. */
async function invitesWarning(set: SetRow): Promise<{ warning?: string; danger?: boolean }> {
  const people = new Set(set.assignments.map((a) => a.userId)).size;
  if (people === 0 || !(await sendsInvites(set.orgId))) return {};
  return {
    warning: `Google Calendar tells the ${count(people, "person", "people")} on it`,
    danger: true,
  };
}

/** A start and a length from a date and two times. Past midnight is fine. */
function spanIn(ask: Input): { startsAt: Date; minutes: number } | null {
  const day = dayIn(ask.date);
  const start = minuteIn(ask.start);
  const end = minuteIn(ask.end);
  if (!day || start === null || end === null || start === end) return null;
  return { startsAt: atMinute(day, start), minutes: end > start ? end - start : end + 1440 - start };
}

async function suggestCreate(ask: Input, s: Session): Promise<string> {
  const team = s.teams.find((t) => t.id === s.refs.id("team", ask.team));
  if (!team) return "A new set needs a team. Ask which one it's for.";
  if (!s.isAdminOf(team.orgId)) return s.refuse(`Only an admin can add a set for ${team.name}.`);
  const span = spanIn(ask);
  if (!span) return 'A new set needs "date", "start" and "end". Ask for what\'s missing.';
  if (span.startsAt < s.now) return s.refuse("That time has already passed.");
  const label = textIn(ask.name, 100) || null;
  return s.suggest({
    label: `Add ${label ?? `a ${team.name} set`} on ${whenInWords(span.startsAt)}${label ? ` for ${team.name}` : ""}`,
    change: {
      do: "set.create",
      orgId: team.orgId,
      teamId: team.id,
      startsAt: span.startsAt.toISOString(),
      durationMinutes: span.minutes,
      label,
    },
  });
}

/** A new date, time, length or name. What isn't given stays as it is. */
async function suggestEdit(ask: Input, set: SetRow, s: Session): Promise<string> {
  const change: Extract<SetChange, { do: "set.edit" }> = { do: "set.edit", setId: set.id };
  const what: string[] = [];
  const day = ask.date === undefined ? set.startsAt : dayIn(ask.date);
  const start =
    ask.start === undefined
      ? set.startsAt.getHours() * 60 + set.startsAt.getMinutes()
      : minuteIn(ask.start);
  if (!day || start === null) return 'Give "date" as YYYY-MM-DD and "start" as HH:MM.';
  const startsAt = atMinute(day, start);
  if (startsAt < s.now) return s.refuse("That time has already passed.");
  if (startsAt.getTime() !== set.startsAt.getTime()) {
    change.startsAt = startsAt.toISOString();
    what.push(`move to ${whenInWords(startsAt)}`);
  }
  if (ask.end !== undefined) {
    const end = minuteIn(ask.end);
    if (end === null || end === start) return 'Give "end" as HH:MM.';
    const minutes = end > start ? end - start : end + 1440 - start;
    if (minutes !== set.durationMinutes) {
      change.durationMinutes = minutes;
      what.push(`end at ${minutesToTimeLabel(end)}`);
    }
  }
  if (ask.name !== undefined) {
    const label = textIn(ask.name, 100) || null;
    if (label !== set.label) {
      change.label = label;
      what.push(label ? `rename to ${label}` : "take its name off");
    }
  }
  if (what.length === 0) return "That's how the set already is.";
  const moved = change.startsAt || change.durationMinutes;
  return s.suggest({
    label: `${setInWords(set)}: ${listOf(what)}`,
    ...(moved && (await invitesWarning(set))),
    change,
  });
}

async function suggestDelete(set: SetRow, s: Session): Promise<string> {
  const people = new Set(set.assignments.map((a) => a.userId)).size;
  const { warning } = await invitesWarning(set);
  const warnings = [people > 0 ? `${count(people, "person is", "people are")} on it` : null, warning];
  return s.suggest({
    label: `Delete ${setInWords(set)}`,
    ...(people > 0 && { warning: warnings.filter(Boolean).join(", ") }),
    danger: true,
    change: { do: "set.delete", setId: set.id },
  });
}

async function suggestPractice(ask: Input, set: SetRow, s: Session): Promise<string> {
  const span = spanIn(ask);
  if (!span) return 'A practice needs "date", "start" and "end". Ask for what\'s missing.';
  if (span.startsAt < s.now) return s.refuse("That time has already passed.");
  const endsAt = new Date(span.startsAt.getTime() + span.minutes * 60_000);
  const checked = validateSetPractice(
    { startsAt: span.startsAt, endsAt },
    set.practices.map((p) => p.startsAt)
  );
  if ("error" in checked) return s.refuse(checked.error);
  return s.suggest({
    label: `${setInWords(set)}: add a practice on ${whenInWords(span.startsAt)}`,
    ...(await invitesWarning(set)),
    change: {
      do: "set.practice",
      setId: set.id,
      startsAt: span.startsAt.toISOString(),
      endsAt: endsAt.toISOString(),
    },
  });
}

async function suggestPracticeGone(ask: Input, set: SetRow, s: Session): Promise<string> {
  const id = s.refs.id("practice", ask.practice);
  const practice = set.practices.find((p) => p.id === id);
  if (!practice) return "Read the set with get_set first: it lists its practices.";
  return s.suggest({
    label: `${setInWords(set)}: cancel the practice on ${whenInWords(practice.startsAt)}`,
    ...(await invitesWarning(set)),
    change: { do: "set.practice-delete", setId: set.id, practiceId: practice.id },
  });
}

// ── Seats ─────────────────────────────────────────────────────────────────

/** A saved set in the shape the seat checks read. */
const asDraft = (set: SetRow): AiSet => ({
  key: set.id,
  setId: set.id,
  startsAt: set.startsAt.toISOString(),
  durationMinutes: set.durationMinutes,
  label: set.label,
  teamId: set.teamId,
  requiresMD: set.requiresMD,
  slotCapacities: set.slotCapacities as SlotCapacityMap | null,
  seats: set.assignments.filter((a) => !a.guestTeamId).map(({ userId, role }) => ({ userId, role })),
  guestSeats: set.assignments
    .filter((a) => a.guestTeamId)
    .map(({ userId, role }) => ({ userId, role })),
  editable: true,
  mdUserId: set.mdUserId,
});

/** A seat change as asked for, its short names looked up, or null. */
export function seatIn(
  ask: Input,
  key: string,
  teamId: string | null,
  s: Session
): Extract<PlanChange, { do: "plan.seat" }> | null {
  const outUserId = ask.out ? s.refs.id("person", ask.out) : null;
  const inUserId = ask.in ? s.refs.id("person", ask.in) : null;
  if ((ask.out && !outUserId) || (ask.in && !inUserId)) return null;
  const catalog = s.teams.find((t) => t.id === teamId)?.roles ?? [];
  const role = roleIn(catalog, ask.role) ?? textIn(ask.role);
  return { do: "plan.seat", key, role, outUserId, inUserId };
}

/** Seats on saved sets: the same checks as a schedule under review. */
async function suggestSeats(asks: Input[], s: Session): Promise<string[]> {
  const lines: string[] = [];
  const sets = new Map<string, SetRow>();
  const changes: Extract<PlanChange, { do: "plan.seat" }>[] = [];
  for (const ask of asks) {
    const set = await editable(ask, s);
    if (typeof set === "string") {
      lines.push(set);
      continue;
    }
    const change = seatIn(ask, set.id, set.teamId, s);
    if (!change) {
      lines.push("Look those people up with get_set, find_people or who_is_free first.");
      continue;
    }
    sets.set(set.id, set);
    changes.push(change);
  }
  for (const org of s.adminOrgs) {
    const here = [...sets.values()].filter((x) => x.orgId === org.id);
    if (here.length === 0) continue;
    const drafts = here.map(asDraft);
    const ctx = await loadAiContext(org.id, drafts);
    if (!ctx) continue;
    for (const d of drafts) {
      d.templateId = ctx.fixedSets.find((f) => f.setId === d.setId)?.templateId ?? null;
    }
    const about = changes.filter((c) => here.some((x) => x.id === c.key));
    const { accepted, refused } = checkPlanChanges(about, drafts, ctx);
    const messages =
      (await s.sendsMessages(org.id, "ROSTER_CHANGE")) || (await sendsInvites(org.id));
    for (const { change, label, warning } of accepted) {
      if (change.do !== "plan.seat") continue;
      const { role, outUserId, inUserId } = change;
      const told = [inUserId, outUserId].flatMap(
        (id) => ctx.people.find((p) => p.id === id)?.name ?? []
      );
      const warnings = [warning, messages ? `messages ${listOf(told)}` : null].filter(Boolean);
      lines.push(
        s.suggest({
          label: `${nameOfSet(sets.get(change.key)!)}, ${label}`,
          ...(warnings.length > 0 && { warning: warnings.join(", ") }),
          ...(messages && { danger: true }),
          change: { do: "set.seat", setId: change.key, role, outUserId, inUserId },
        })
      );
    }
    lines.push(...refused.map((why) => s.refuse(why)));
  }
  return lines;
}

// ── Songs ─────────────────────────────────────────────────────────────────

/** A set's songs, given as the whole list it should end up with. */
export async function changeSongs(input: Input, s: Session): Promise<string> {
  const set = await setNamed(s, input.set);
  if (!set) return "Look that set up with find_sets first.";
  const seated = set.assignments.some((a) => a.userId === s.me.id);
  if (!s.isAdminOf(set.orgId) && !seated) {
    return s.refuse(`Only an admin or someone on ${setInWords(set)} can change its songs.`);
  }
  if (!Array.isArray(input.songs)) return 'Give the whole list in "songs", in order.';
  const asked = objectsIn(input.songs, MAX_SONGS_PER_SET + 1);
  if (asked.length > MAX_SONGS_PER_SET) {
    return s.refuse(`A set can have at most ${MAX_SONGS_PER_SET} songs.`);
  }
  if (asked.some((x) => x.key && !normalizeSongKey(x.key))) {
    return `A song's key is one of ${SONG_KEYS.join(", ")}, or left out.`;
  }
  const songs = asked
    .map((x) => ({ title: textIn(x.title, MAX_SONG_TITLE_LENGTH), key: normalizeSongKey(x.key) }))
    .filter((x) => x.title);
  const what = describeSetlistChange(set.songs, songs);
  if (!what) return "Those are the songs it already has.";
  const chat = set.groupChatChannelId && set.groupChatLeadDays !== null;
  return s.suggest({
    label: `Songs for ${setInWords(set)}: ${what}`,
    ...(chat && { warning: "may post in the set's group chat" }),
    change: { do: "set.songs", setId: set.id, songs },
  });
}

/** Sets of the caller's own that are still to come, for warnings. */
export const mySetsAhead = (s: Session): Promise<SetRow[]> =>
  readSets(s, { startsAt: { gte: s.now }, assignments: { some: { userId: s.me.id } } });
