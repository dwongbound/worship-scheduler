// What the assistant can look up for anyone: sets, people, and the person's own
// schedule, covers and availability. Only what they could find in the app
// themselves. The ones only an admin gets are in adminLookups.ts.
//
// Each answers with plain lines of text, a short name first on anything that can
// be named again. Names and titles in them are other people's words, and the
// instructions say to treat them as such.
import { STATUS_LABELS } from "../agentView";
import { oneLine } from "../aiSchedule";
import { FULL_DAY_MIN } from "../availability";
import { DAY_LABELS } from "../constants";
import { minutesToTimeInput, toYmd } from "../dates";
import { availabilityStatus } from "../notifications";
import { openCoversFor } from "../openCovers";
import { prisma } from "../prisma";
import { count, dayIn, daysAfter, listOf, roleIn, textIn, type Input } from "./input";
import {
  dayText,
  readSets,
  seatRole,
  setInFull,
  setInWords,
  setLine,
  setNamed,
  statusOf,
} from "./sets";
import type { OrgInView, Session } from "./session";
import type { TeamPerson } from "./team";

const MAX_SETS = 40;
const MAX_PEOPLE = 60;
const MAX_WINDOW_DAYS = 400;

/** The dates asked for, from today and a month on unless said otherwise. */
export function windowIn(
  s: Session,
  input: Input,
  days = 31
): { from: Date; to: Date; words: string } {
  const from = dayIn(input.from) ?? daysAfter(s.now, 0);
  const asked = dayIn(input.to);
  const last = asked && asked >= from ? asked : daysAfter(from, days);
  const latest = daysAfter(from, MAX_WINDOW_DAYS);
  const end = last > latest ? latest : last;
  return { from, to: daysAfter(end, 1), words: `${dayText(from)} to ${dayText(end)}` };
}

/** Lines under a heading, with a word about any left out. */
export function listed(heading: string, lines: string[], max: number): string {
  if (lines.length === 0) return `${heading}: none.`;
  const more = lines.length - max;
  return [
    `${heading}:`,
    ...lines.slice(0, max),
    ...(more > 0 ? [`(${more} more not shown. Narrow it down to see them.)`] : []),
  ].join("\n");
}

const SET_STATUSES = ["understaffed", "unconfirmed", "confirmed", "cover"];

/** Sets by date, person, team, name or status. */
export async function findSets(input: Input, s: Session): Promise<string> {
  const { from, to, words } = windowIn(s, input);
  const userId = input.person ? s.refs.id("person", input.person) : null;
  if (input.person && !userId) return "Look that person up with find_people first.";
  const teamId = input.team ? s.refs.id("team", input.team) : null;
  if (input.team && !teamId) return "That isn't one of the teams in view.";
  const name = textIn(input.name).toLowerCase();
  const status = textIn(input.status);

  const rows = await readSets(s, {
    startsAt: { gte: from, lt: to },
    ...(userId && { assignments: { some: { userId } } }),
    ...(teamId && { teamId }),
  });
  const found = rows.filter(
    (set) =>
      (!name || `${set.label ?? ""} ${set.team?.name ?? ""}`.toLowerCase().includes(name)) &&
      (!SET_STATUSES.includes(status) || statusOf(s, set) === status)
  );
  const lines = found.map((set) => {
    const seats = set.assignments.filter((a) => a.userId === userId);
    const theirs = seats.map((a) => `${seatRole(s, set, a)}, ${STATUS_LABELS[a.status].toLowerCase()}`);
    return theirs.length > 0 ? `${setLine(s, set)} | they play ${theirs.join("; ")}` : setLine(s, set);
  });
  return listed(`${count(found.length, "set")} from ${words}`, lines, MAX_SETS);
}

/** One set in full. */
export async function getSet(input: Input, s: Session): Promise<string> {
  const set = await setNamed(s, input.set);
  return set ? setInFull(s, set) : "Look that set up with find_sets first.";
}

/** Whether every word asked for starts a word of the name. */
function nameMatches(name: string, asked: string): boolean {
  const plain = (t: string) => t.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
  const words = plain(name).split(/[\s'-]+/);
  return plain(asked)
    .split(/[\s'-]+/)
    .every((w) => words.some((x) => x.startsWith(w)));
}

/** The role keys the teams in view use for a role, given its key or its name. */
export const rolesNamed = (s: Session, role: unknown): string[] => [
  ...new Set(s.teams.flatMap((t) => roleIn(t.roles, role) ?? [])),
];

/** One person as an admin sees them: teams, roles and how much they're on. */
export function personLine(s: Session, org: OrgInView, p: TeamPerson): string {
  const teams = p.teams.map((t) => {
    const team = s.teams.find((x) => x.id === t.teamId);
    return (
      `${s.refs.add("team", t.teamId, team?.name ?? "a team")} ${oneLine(team?.name ?? "")}: ` +
      `${t.roles.join(", ") || "no roles"}${t.active ? "" : " (paused)"}`
    );
  });
  return [
    `${s.refs.add("person", p.id, p.name)} | ${oneLine(p.name)}`,
    s.adminOrgs.length > 1 ? oneLine(org.name) : null,
    p.isAdmin ? "admin" : null,
    p.isMD ? "can be musical director" : null,
    count(p.upcoming, "upcoming set"),
    teams.join("; ") || "on no team",
  ]
    .filter(Boolean)
    .join(" | ");
}

/**
 * People by name, team or role. An admin sees everyone in their org. Anyone
 * else sees who they could already find on a set, by name alone.
 */
export async function findPeople(input: Input, s: Session): Promise<string> {
  const name = textIn(input.name);
  const teamId = input.team ? s.refs.id("team", input.team) : null;
  if (input.team && !teamId) return "That isn't one of the teams in view.";
  const roles = input.role ? rolesNamed(s, input.role) : null;
  if (roles?.length === 0) return "No team in view has that role.";

  const lines: string[] = [];
  for (const org of s.adminOrgs) {
    const { people } = await s.teamFacts(org);
    for (const p of people) {
      const there = p.teams.filter((t) => !teamId || t.teamId === teamId);
      if (name && !nameMatches(p.name, name)) continue;
      if (teamId && there.length === 0) continue;
      if (roles && !there.some((t) => t.roles.some((r) => roles.includes(r)))) continue;
      lines.push(personLine(s, org, p));
    }
  }
  if (s.adminOrgs.length < s.inView.length) {
    lines.push(...(await fellowPlayers(s, name, teamId, roles)));
  }
  return listed(count(lines.length, "person", "people"), lines, MAX_PEOPLE);
}

/** The people on sets this person can see, in the orgs they don't administer. */
async function fellowPlayers(
  s: Session,
  name: string,
  teamId: string | null,
  roles: string[] | null
) {
  const seats = await prisma.assignment.findMany({
    where: {
      ...(roles && { role: { in: roles } }),
      set: {
        AND: [
          s.setsInView(),
          {
            orgId: { notIn: s.adminOrgs.map((o) => o.id) },
            startsAt: { gte: daysAfter(s.now, -90) },
            ...(teamId && { teamId }),
          },
        ],
      },
    },
    select: { userId: true, user: { select: { name: true } } },
    distinct: ["userId"],
    orderBy: { user: { name: "asc" } },
  });
  return seats
    .filter((a) => !name || nameMatches(a.user.name, name))
    .map((a) => `${s.refs.add("person", a.userId, a.user.name)} | ${oneLine(a.user.name)}`);
}

/** One person: what they're on, how often lately, and for an admin their teams. */
export async function getPerson(input: Input, s: Session): Promise<string> {
  const userId = s.refs.id("person", input.person);
  if (!userId) return "Look that person up with find_people first.";
  const lines: string[] = [];
  for (const org of s.adminOrgs) {
    const person = (await s.teamFacts(org)).people.find((p) => p.id === userId);
    if (person) lines.push(personLine(s, org, person));
  }
  const past = await readSets(s, {
    startsAt: { gte: daysAfter(s.now, -90), lt: s.now },
    assignments: { some: { userId } },
  });
  lines.push(`Sets in the last 90 days: ${past.length}`);
  lines.push(await findSets({ ...input, to: input.to ?? toYmd(daysAfter(s.now, 90)) }, s));
  return lines.join("\n");
}

/** The person's own seats, with what each needs from them. */
export async function mySchedule(input: Input, s: Session): Promise<string> {
  const { from, to, words } = windowIn(s, input, 90);
  const rows = await readSets(s, {
    startsAt: { gte: from, lt: to },
    assignments: { some: { userId: s.me.id } },
  });
  const lines = rows.flatMap((set) =>
    set.assignments
      .filter((a) => a.userId === s.me.id)
      .map((a) => {
        const role = seatRole(s, set, a);
        const seat = s.refs.add("seat", a.id, `${role} on ${setInWords(set)}`);
        return `seat ${seat} | ${role} | ${STATUS_LABELS[a.status].toLowerCase()} | set ${setLine(s, set)}`;
      })
  );
  return listed(`Their own seats from ${words}`, lines, MAX_SETS);
}

/** Seats other people need covered that this person could take. */
export async function openCovers(_input: Input, s: Session): Promise<string> {
  const covers = await openCoversFor(
    s.me.id,
    s.inView.map((o) => o.id)
  );
  // A private set's cover is only for those who can see the set.
  const visible = new Map(
    (await readSets(s, { id: { in: covers.map((c) => c.setId) } })).map((set) => [set.id, set])
  );
  const lines = covers.flatMap((c) => {
    const set = visible.get(c.setId);
    if (!set) return [];
    const role = seatRole(s, set, { role: c.role });
    const seat = s.refs.add("seat", c.id, `${role} on ${setInWords(set)}`);
    const asker = `${s.refs.add("person", c.user.id, c.user.name)} ${oneLine(c.user.name)}`;
    return [`seat ${seat} | ${role} | asked by ${asker} | set ${setLine(s, set)}`];
  });
  return listed("Covers they could take", lines, MAX_SETS);
}

/** "all day", "19:00-21:00". */
const hours = (b: { startMinute: number | null; endMinute: number | null }): string => {
  const from = b.startMinute ?? 0;
  const to = b.endMinute ?? FULL_DAY_MIN;
  if (from <= 0 && to >= FULL_DAY_MIN) return "all day";
  return `${minutesToTimeInput(from)}-${minutesToTimeInput(to)}`;
};

/** The person's own blocked times, and what they've been asked to fill in. */
export async function myAvailability(_input: Input, s: Session): Promise<string> {
  const today = daysAfter(s.now, 0);
  const [status, blocks] = await Promise.all([
    availabilityStatus(s.me.id),
    prisma.unavailability.findMany({
      where: {
        userId: s.me.id,
        OR: [
          { endDate: { gte: today } },
          { endDate: null, startDate: { gte: today } },
          { endDate: null, type: "RECURRING" },
        ],
      },
      select: {
        type: true,
        dayOfWeek: true,
        startMinute: true,
        endMinute: true,
        startDate: true,
        endDate: true,
        exceptDates: true,
        fromGoogle: true,
      },
      orderBy: { startDate: "asc" },
    }),
  ]);
  const requests = status.items
    .filter((i) => s.inView.some((o) => o.id === i.request.orgId))
    .map(({ request: r, needsResponse }) =>
      [
        oneLine(r.name ?? "Availability request"),
        oneLine(r.org.name),
        `${dayText(r.startDate)} to ${dayText(r.endDate)}`,
        needsResponse ? "not submitted yet" : "submitted",
      ].join(" | ")
    );
  const lines = blocks.map((b) => {
    if (b.type === "RECURRING") {
      const free = b.exceptDates.filter((d) => d >= toYmd(today));
      return [
        `every ${DAY_LABELS[b.dayOfWeek ?? 0]} ${hours(b)}`,
        b.startDate && b.startDate > today ? `from ${dayText(b.startDate)}` : null,
        b.endDate ? `until ${dayText(b.endDate)}` : null,
        free.length > 0 ? `but free on ${listOf(free)}` : null,
      ]
        .filter(Boolean)
        .join(" ");
    }
    const from = b.startDate ? dayText(b.startDate) : "any day";
    const to = b.endDate && b.startDate && b.endDate > b.startDate ? ` to ${dayText(b.endDate)}` : "";
    return `${from}${to} ${hours(b)}${b.fromGoogle ? " (from Google Calendar)" : ""}`;
  });
  return [
    listed("Requests for their availability", requests, 20),
    listed("Times they can't play, from today", lines, MAX_PEOPLE),
  ].join("\n");
}
