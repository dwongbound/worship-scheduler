// What the assistant can look up for an org's admins only: who is free, what is
// waiting on approval, who still owes availability, and what happened lately.
// Every query names the orgs the caller administers, so an admin of one org
// asking about another gets nothing.
import { oneLine } from "../aiSchedule";
import { requestAudienceFor } from "../availabilityTargets";
import { prisma } from "../prisma";
import { isUserAvailable } from "../scheduler";
import { describeSetHistoryEvent } from "../setHistory";
import { atMinute, count, dayIn, daysAfter, listOf, minuteIn, type Input } from "./input";
import { listed, rolesNamed } from "./lookups";
import { dayText, readSets, seatRole, setInWords, setNamed, spanText, timeText } from "./sets";
import type { Session } from "./session";

const MAX_LINES = 60;

/** The stretch of time asked about: a set's own, or a date with two times. */
async function timeIn(input: Input, s: Session) {
  if (input.set) {
    const set = await setNamed(s, input.set);
    if (!set) return null;
    return { id: set.id, startsAt: set.startsAt, durationMinutes: set.durationMinutes, set };
  }
  const day = dayIn(input.date);
  const start = minuteIn(input.start);
  const end = minuteIn(input.end);
  if (!day || start === null || end === null || end <= start) return null;
  return { id: "", startsAt: atMinute(day, start), durationMinutes: end - start, set: null };
}

/**
 * Who could play at a time, and who said they can't. Never why: the reasons
 * people give are theirs.
 */
export async function whoIsFree(input: Input, s: Session): Promise<string> {
  const when = await timeIn(input, s);
  if (!when) return "Give a set from find_sets, or a date with a start and an end time.";
  const teamId = input.team ? s.refs.id("team", input.team) : (when.set?.teamId ?? null);
  if (input.team && !teamId) return "That isn't one of the teams in view.";
  const roles = input.role ? rolesNamed(s, input.role) : null;
  if (roles?.length === 0) return "No team in view has that role.";

  const teams = s.teams.filter(
    (t) => s.isAdminOf(t.orgId) && (teamId ? t.id === teamId : !when.set || t.orgId === when.set.orgId)
  );
  const teamIds = teams.map((t) => t.id);
  const members = await prisma.teamMember.findMany({
    where: { teamId: { in: teamIds }, ...(roles && { roles: { hasSome: roles } }) },
    select: {
      userId: true,
      roles: true,
      active: true,
      user: { select: { name: true } },
    },
    orderBy: { user: { name: "asc" } },
  });
  const userIds = [...new Set(members.map((m) => m.userId))];
  const day = daysAfter(when.startsAt, 0);
  const [blocks, sameDay, around] = await Promise.all([
    prisma.unavailability.findMany({ where: { userId: { in: userIds } } }),
    readSets(s, { startsAt: { gte: day, lt: daysAfter(day, 1) } }),
    prisma.assignment.findMany({
      where: {
        userId: { in: userIds },
        set: {
          orgId: { in: s.adminOrgs.map((o) => o.id) },
          startsAt: { gte: daysAfter(day, -28), lt: daysAfter(day, 29) },
        },
      },
      select: { userId: true, setId: true },
      distinct: ["userId", "setId"],
    }),
  ]);

  // The least busy first: they're who to ask, and a long list is cut at the end.
  const load = new Map<string, number>();
  for (const a of around) load.set(a.userId, (load.get(a.userId) ?? 0) + 1);
  const setsOf = (userId: string) => load.get(userId) ?? 0;
  userIds.sort((a, b) => setsOf(a) - setsOf(b));

  const free: string[] = [];
  const busy: string[] = [];
  for (const userId of userIds) {
    const theirs = members.filter((m) => m.userId === userId);
    const name = oneLine(theirs[0].user.name);
    const short = `${s.refs.add("person", userId, name)} ${name}`;
    if (!isUserAvailable(userId, when, blocks)) {
      busy.push(short);
      continue;
    }
    const playing = sameDay.filter((x) => x.assignments.some((a) => a.userId === userId));
    free.push(
      [
        short,
        [...new Set(theirs.flatMap((m) => m.roles))].join(", ") || "no roles",
        `${count(setsOf(userId), "set")} within 4 weeks either side`,
        playing.length > 0 ? `already on ${listOf(playing.map(setInWords))}` : null,
        theirs.every((m) => !m.active) ? "paused" : null,
      ]
        .filter(Boolean)
        .join(" | ")
    );
  }
  const until = new Date(when.startsAt.getTime() + when.durationMinutes * 60_000);
  return [
    listed(`Free ${spanText(when.startsAt, until)}`, free, MAX_LINES),
    `Said they can't: ${busy.join(", ") || "nobody"}`,
  ].join("\n");
}

const APPROVAL_SET = { select: { id: true, label: true, startsAt: true, teamId: true, team: { select: { name: true } } } } as const;

/** Handovers waiting on an admin's yes. */
export async function listApprovals(_input: Input, s: Session): Promise<string> {
  const orgId = { in: s.adminOrgs.map((o) => o.id) };
  const [covers, swaps] = await Promise.all([
    prisma.assignment.findMany({
      where: { status: "PENDING_APPROVAL", pendingCoverFromUserId: { not: null }, set: { orgId } },
      select: {
        id: true,
        role: true,
        pendingCoverFromUserId: true,
        user: { select: { name: true } },
        set: APPROVAL_SET,
      },
      orderBy: { set: { startsAt: "asc" } },
    }),
    prisma.swapProposal.findMany({
      where: { status: "PENDING_APPROVAL", toAssignment: { set: { orgId } } },
      select: {
        id: true,
        requestedBy: { select: { name: true } },
        recipient: { select: { name: true } },
        fromAssignment: { select: { role: true, set: APPROVAL_SET } },
        toAssignment: { select: { role: true, set: APPROVAL_SET } },
      },
      orderBy: { createdAt: "asc" },
    }),
  ]);
  const owners = await prisma.user.findMany({
    where: { id: { in: covers.map((c) => c.pendingCoverFromUserId ?? "") } },
    select: { id: true, name: true },
  });
  const lines = covers.map((c) => {
    const owner = owners.find((o) => o.id === c.pendingCoverFromUserId)?.name ?? "someone";
    const words = `${oneLine(c.user.name)} covering for ${oneLine(owner)} as ${seatRole(s, c.set, c)} on ${setInWords(c.set)}`;
    return `${s.refs.add("approval", `cover:${c.id}`, words)} | cover | ${words}`;
  });
  for (const p of swaps) {
    // The seats changed hands when it was accepted: the recipient now holds
    // the requester's old one (`fromAssignment`), and the other way round.
    const gets = (name: string, a: (typeof p)["fromAssignment"]) =>
      `${oneLine(name)} takes ${seatRole(s, a.set, a)} on ${setInWords(a.set)}`;
    const words = `${gets(p.recipient.name, p.fromAssignment)}, and ${gets(p.requestedBy.name, p.toAssignment)}`;
    lines.push(`${s.refs.add("approval", `swap:${p.id}`, words)} | swap | ${words}`);
  }
  return listed("Waiting for approval", lines, MAX_LINES);
}

/** Who has and hasn't answered each org's latest request for availability. */
export async function availabilityReplies(_input: Input, s: Session): Promise<string> {
  const parts = await Promise.all(
    s.adminOrgs.map(async (org) => {
      const [request, { people }] = await Promise.all([
        prisma.availabilityRequest.findFirst({
          where: { orgId: org.id },
          orderBy: { createdAt: "desc" },
          select: {
            id: true,
            name: true,
            startDate: true,
            endDate: true,
            teams: { select: { id: true, name: true } },
            responses: { where: { completedAt: { not: null } }, select: { userId: true } },
          },
        }),
        s.teamFacts(org),
      ]);
      if (!request) return `${oneLine(org.name)} has never asked for availability.`;
      const done = new Set(request.responses.map((r) => r.userId));
      const teamIds = request.teams.map((t) => t.id);
      const asked = people.filter(
        (p) =>
          requestAudienceFor(
            teamIds,
            p.teams.map((t) => ({ id: t.teamId, active: t.active }))
          ) === "asked"
      );
      const waiting = asked.filter((p) => !done.has(p.id));
      const name = oneLine(request.name ?? "Availability request");
      return [
        `${s.refs.add("request", request.id, name)} | ${name} | ${oneLine(org.name)} | ` +
          `${dayText(request.startDate)} to ${dayText(request.endDate)} | asked ` +
          (request.teams.map((t) => oneLine(t.name)).join(", ") || "everyone"),
        `Answered: ${asked.length - waiting.length} of ${asked.length}`,
        `Still waiting on: ${waiting.map((p) => `${s.refs.add("person", p.id, p.name)} ${oneLine(p.name)}`).join(", ") || "nobody"}`,
      ].join("\n");
    })
  );
  return parts.join("\n\n");
}

/** What people did lately: seats changed, sets confirmed, covers, songs. */
export async function recentActivity(input: Input, s: Session): Promise<string> {
  const days = Math.min(Math.max(Math.round(Number(input.days)) || 7, 1), 90);
  const userId = input.person ? s.refs.id("person", input.person) : null;
  if (input.person && !userId) return "Look that person up with find_people first.";
  const setId = input.set ? s.refs.id("set", input.set) : null;
  if (input.set && !setId) return "Look that set up with find_sets first.";
  const person = { select: { id: true, name: true } };
  const events = await prisma.setHistoryEvent.findMany({
    where: {
      createdAt: { gte: daysAfter(s.now, -days) },
      // What a note says is between the people on the set.
      type: { not: "NOTES_CHANGED" },
      ...(setId && { setId }),
      ...(userId && {
        OR: [{ actorId: userId }, { targetUserId: userId }, { previousUserId: userId }],
      }),
      set: { orgId: { in: s.adminOrgs.map((o) => o.id) } },
    },
    select: {
      id: true,
      type: true,
      role: true,
      detail: true,
      createdAt: true,
      actor: person,
      targetUser: person,
      previousUser: person,
      set: APPROVAL_SET,
    },
    orderBy: { createdAt: "desc" },
    take: MAX_LINES + 1,
  });
  const lines = events.map((e) => {
    const { actor, tokens } = describeSetHistoryEvent({
      ...e,
      createdAt: e.createdAt.toISOString(),
      // On a cover request this is the reason they gave, which stays theirs.
      detail: e.type === "SETLIST_CHANGED" ? e.detail : null,
    });
    const what = tokens.map((t) => (typeof t === "string" ? t : t.name)).join(" ");
    return `${dayText(e.createdAt)} ${timeText(e.createdAt)} | ${oneLine(`${actor} ${what}`)} | ${setInWords(e.set)}`;
  });
  return listed(`In the last ${count(days, "day")}, newest first`, lines, MAX_LINES);
}
