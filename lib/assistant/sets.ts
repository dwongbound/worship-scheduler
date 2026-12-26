// Sets as the assistant reads them: the columns it needs and how one looks as a
// line of text. Names, roles, times, songs and statuses only. Left out on
// purpose, since what is read here goes to the AI provider: a set's notes, the
// reasons people give for needing cover, and anything about how to reach them.
import { prisma } from "../prisma";
import type { Prisma } from "../generated/prisma/client";
import { STATUS_LABELS } from "../agentView";
import { oneLine } from "../aiSchedule";
import type { GuestRoleSpec } from "../guestTeams";
import { openSlotCount, setStatus } from "../setStatus";
import type { SlotCapacityMap } from "../constants";
import {
  DEFAULT_TEAM_ROLES,
  orderedRoles,
  resolveTeamCapacities,
  roleLabel,
  type TeamRoleDef,
} from "../teamRoles";
import { minutesToTimeInput, toYmd } from "../dates";
import { count } from "./input";
import type { Session } from "./session";

const SET_FIELDS = {
  id: true,
  label: true,
  startsAt: true,
  durationMinutes: true,
  orgId: true,
  teamId: true,
  isPrivate: true,
  requiresMD: true,
  mdUserId: true,
  slotCapacities: true,
  groupChatLeadDays: true,
  groupChatChannelId: true,
  team: { select: { name: true } },
  assignments: {
    select: {
      id: true,
      role: true,
      status: true,
      userId: true,
      guestTeamId: true,
      user: { select: { name: true } },
      guestTeam: { select: { teamId: true } },
    },
  },
  guestTeams: { select: { id: true, teamId: true, roles: true } },
  songs: { select: { title: true, key: true }, orderBy: { order: "asc" as const } },
  practices: {
    select: { id: true, startsAt: true, endsAt: true },
    orderBy: { startsAt: "asc" as const },
  },
} satisfies Prisma.SetSelect;

export type SetRow = Prisma.SetGetPayload<{ select: typeof SET_FIELDS }>;

/** The sets in view that match, soonest first. */
export const readSets = (s: Session, where: Prisma.SetWhereInput): Promise<SetRow[]> =>
  prisma.set.findMany({
    where: { AND: [s.setsInView(), where] },
    select: SET_FIELDS,
    orderBy: { startsAt: "asc" },
  });

/** The set behind one of the model's short names, if this person may see it. */
export async function setNamed(s: Session, short: unknown): Promise<SetRow | null> {
  const id = s.refs.id("set", short);
  if (!id) return null;
  return (await readSets(s, { id }))[0] ?? null;
}

/** Its name the way the app shows it: its own, else its team's. */
export const nameOfSet = (set: Pick<SetRow, "label" | "team">): string =>
  oneLine(set.label ?? set.team?.name ?? "Set");

const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
/** "Sun 2027-01-03", which the model can also hand back as a date. */
export const dayText = (at: Date): string => `${DAYS[at.getDay()]} ${toYmd(at)}`;
/** "09:30". */
export const timeText = (at: Date): string =>
  minutesToTimeInput(at.getHours() * 60 + at.getMinutes());
/** "Sun 2027-01-03 09:00-10:30". */
export const spanText = (from: Date, to: Date): string =>
  `${dayText(from)} ${timeText(from)}-${timeText(to)}`;
export const endOf = (set: Pick<SetRow, "startsAt" | "durationMinutes">): Date =>
  new Date(set.startsAt.getTime() + set.durationMinutes * 60_000);

/** A set for a person to read, in our own words on a button: "Sunday Service, Sun, Jan 3". */
export const setInWords = (set: Pick<SetRow, "label" | "team" | "startsAt">): string =>
  `${nameOfSet(set)}, ${set.startsAt.toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric" })}`;

const STATUS_WORDS = {
  understaffed: "has open seats",
  unconfirmed: "waiting on people to confirm",
  confirmed: "everyone confirmed",
  cover: "someone needs cover",
} as const;

const rolesOfTeam = (s: Session, teamId: string | null): TeamRoleDef[] =>
  s.teams.find((t) => t.id === teamId)?.roles ?? DEFAULT_TEAM_ROLES;

/** What lib/setStatus.ts reads off a set. */
const forStatus = (s: Session, set: SetRow) => ({
  assignments: set.assignments,
  slotCapacities: set.slotCapacities as SlotCapacityMap | null,
  team: { roles: rolesOfTeam(s, set.teamId) },
  guestTeams: set.guestTeams.map((g) => ({ ...g, roles: g.roles as unknown as GuestRoleSpec[] })),
});
export const statusOf = (s: Session, set: SetRow) => setStatus(forStatus(s, set));

/** A seat's role in words, read against the team the seat came from. */
export const seatRole = (
  s: Session,
  set: Pick<SetRow, "teamId">,
  seat: { role: string; guestTeam?: { teamId: string } | null }
): string => oneLine(roleLabel(seat.role, rolesOfTeam(s, seat.guestTeam?.teamId ?? set.teamId)));

/** One line: its short name, when, what, whose, and how full it is. */
export function setLine(s: Session, set: SetRow): string {
  const short = s.refs.add("set", set.id, setInWords(set));
  const open = openSlotCount(forStatus(s, set));
  const people = new Set(set.assignments.map((a) => a.userId)).size;
  return [
    short,
    spanText(set.startsAt, endOf(set)),
    nameOfSet(set),
    set.team && set.label ? oneLine(set.team.name) : null,
    s.inView.length > 1 ? s.inView.find((o) => o.id === set.orgId)?.name : null,
    count(people, "person", "people"),
    open > 0 ? count(open, "open seat") : null,
    STATUS_WORDS[statusOf(s, set)],
    set.isPrivate ? "private" : null,
  ]
    .filter(Boolean)
    .join(" | ");
}

/** Everything about one set that its page shows, notes aside. */
export function setInFull(s: Session, set: SetRow): string {
  const catalog = rolesOfTeam(s, set.teamId);
  const shape = resolveTeamCapacities(catalog, set.slotCapacities as SlotCapacityMap | null);
  const person = (a: SetRow["assignments"][number]) =>
    `${s.refs.add("person", a.userId, a.user.name)} ${oneLine(a.user.name)}` +
    `${a.userId === set.mdUserId ? " (musical director)" : ""} (${STATUS_LABELS[a.status].toLowerCase()})`;

  const lines = [setLine(s, set)];
  for (const role of orderedRoles(catalog)) {
    const seats = set.assignments.filter((a) => !a.guestTeamId && a.role === role.key).map(person);
    for (let n = seats.length; n < (shape[role.key] ?? 0); n++) seats.push("open seat");
    if (seats.length > 0) lines.push(`${role.key} (${oneLine(role.label)}): ${seats.join(", ")}`);
  }
  // Seats in a role the team has since dropped, and ones lent by other teams.
  const rest = set.assignments.filter(
    (a) => a.guestTeamId || !catalog.some((r) => r.key === a.role)
  );
  for (const a of rest) {
    lines.push(`${seatRole(s, set, a)}${a.guestTeamId ? " (guest)" : ""}: ${person(a)}`);
  }
  const songs = set.songs.map((x) => `${oneLine(x.title)}${x.key ? ` (${x.key})` : ""}`);
  lines.push(`Songs, in order: ${songs.join("; ") || "none yet"}`);
  const practices = set.practices.map(
    (p) =>
      `${s.refs.add("practice", p.id, `the ${dayText(p.startsAt)} practice`)} ${spanText(p.startsAt, p.endsAt)}`
  );
  lines.push(`Practices: ${practices.join("; ") || "none"}`);
  if (set.requiresMD && !set.mdUserId) lines.push("It needs a musical director and has none.");
  return lines.join("\n");
}
