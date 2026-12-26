// Changes only an org's admins can make, sets aside: the schedule being
// reviewed, who is on which team, approvals and asking for availability.
import { membersTargetedBy } from "../availabilityTargets";
import { toYmd } from "../dates";
import { prisma } from "../prisma";
import { count, dayIn, listOf, objectsIn, textIn, textsIn, type Input } from "./input";
import { daysInWords } from "./myChanges";
import { checkPlanChanges } from "./plan";
import type { PlanChange } from "./protocol";
import { seatIn } from "./setChanges";
import type { OrgInView, Session } from "./session";
import { checkTeamChanges, type TeamAsk } from "./team";

const NONE = 'Give at least one change in "changes".';

// ── The schedule being reviewed ───────────────────────────────────────────

export const PLAN_ASKS = ["seat", "lead", "lock", "unlock"] as const;

export async function changePlan(input: Input, s: Session): Promise<string> {
  const { plan } = s;
  if (!plan) return "No schedule is being reviewed right now.";
  const asks = objectsIn(input.changes);
  if (asks.length === 0) return NONE;
  const lines: string[] = [];
  const changes: PlanChange[] = [];
  for (const ask of asks) {
    const change = readPlanChange(ask, s);
    if (typeof change === "string") lines.push(change);
    else changes.push(change);
  }
  const { accepted, refused, sets } = checkPlanChanges(changes, plan.sets, plan.ctx);
  // What comes next in this answer is judged on top of these.
  plan.sets = sets;
  lines.push(...accepted.map((c) => s.suggest(c)), ...refused.map((why) => s.refuse(why)));
  return lines.join("\n") || "That's how the schedule already is.";
}

/** One change to the plan with its short names looked up, or what's wrong. */
function readPlanChange(ask: Input, s: Session): PlanChange | string {
  const key = s.refs.id("plan", ask.set);
  const set = s.plan?.sets.find((x) => x.key === key);
  if (!key || !set) return "That isn't a set in this schedule. They're called s1, s2 and so on.";
  if (ask.do === "lead") {
    const userId = s.refs.id("person", ask.in);
    return userId ? { do: "plan.lead", key, userId } : 'Say who leads in "in".';
  }
  const seat = seatIn(ask, key, set.teamId, s);
  if (!seat) return "Those people aren't in this schedule.";
  if (ask.do === "seat") return seat;
  if (ask.do === "lock" || ask.do === "unlock") {
    const { outUserId } = seat;
    return {
      do: "plan.lock",
      key,
      locked: ask.do === "lock",
      role: outUserId ? seat.role : null,
      userId: outUserId,
    };
  }
  return `"do" is one of: ${PLAN_ASKS.join(", ")}.`;
}

// ── The team ──────────────────────────────────────────────────────────────

export async function changeTeam(input: Input, s: Session): Promise<string> {
  const asks = objectsIn(input.changes);
  if (asks.length === 0) return NONE;
  const lines: string[] = [];
  const byOrg = new Map<OrgInView, TeamAsk[]>();
  for (const ask of asks) {
    const userId = s.refs.id("person", ask.person);
    const teamId = s.refs.id("team", ask.team);
    const team = s.teams.find((t) => t.id === teamId);
    if (team && !s.isAdminOf(team.orgId)) {
      lines.push(s.refuse(`Only an admin can change ${team.name}.`));
      continue;
    }
    const orgs = (
      await Promise.all(
        s.adminOrgs.map(async (org) =>
          (await s.teamFacts(org)).people.some((p) => p.id === userId) ? [org] : []
        )
      )
    ).flat();
    const org = team ? orgs.find((o) => o.id === team.orgId) : orgs[0];
    if (!org) {
      lines.push("Look that person up with find_people first. They have to be in the team's org.");
      continue;
    }
    if (ask.do === "remove" && orgs.length > 1) {
      lines.push(s.refuse(`They're in ${listOf(orgs.map((o) => o.name))}. Switch to one of them first.`));
      continue;
    }
    const facts = await s.teamFacts(org);
    byOrg.set(org, [
      ...(byOrg.get(org) ?? []),
      {
        do: textIn(ask.do),
        person: facts.people.find((p) => p.id === userId),
        team,
        roles: textsIn(ask.roles),
        name: textIn(ask.name, 100),
      },
    ]);
  }
  for (const orgAsks of byOrg.values()) {
    const { accepted, refused } = checkTeamChanges(orgAsks, s.me.id);
    lines.push(...accepted.map((c) => s.suggest(c)), ...refused.map((why) => s.refuse(why)));
  }
  return lines.join("\n") || "That's how things already are.";
}

// ── Approvals and asking for availability ─────────────────────────────────

export const REQUEST_ASKS = ["approve", "turn_down", "ask_availability", "remind"] as const;

export async function changeRequests(input: Input, s: Session): Promise<string> {
  const asks = objectsIn(input.changes);
  if (asks.length === 0) return NONE;
  const lines: string[] = [];
  for (const ask of asks) {
    if (ask.do === "approve" || ask.do === "turn_down") lines.push(suggestDecision(ask, s));
    else if (ask.do === "ask_availability") lines.push(await suggestAsking(ask, s));
    else if (ask.do === "remind") lines.push(await suggestReminder(ask, s));
    else lines.push(`"do" is one of: ${REQUEST_ASKS.join(", ")}.`);
  }
  return lines.join("\n");
}

/** Say yes or no to a handover. Its short name says which kind it is. */
function suggestDecision(ask: Input, s: Session): string {
  const [kind, id] = (s.refs.id("approval", ask.approval) ?? "").split(":");
  if (!id || (kind !== "cover" && kind !== "swap")) return "Read them with list_approvals first.";
  const approve = ask.do === "approve";
  const back =
    kind === "cover"
      ? "it goes back to needing cover"
      : "everyone goes back to the seat they had";
  return s.suggest({
    label: `${approve ? "Approve" : "Turn down"}: ${s.refs.spellOut(String(ask.approval))}`,
    ...(!approve && { warning: back }),
    danger: true,
    change: { do: "admin.decide", kind, id, approve },
  });
}

/** Who a request reaches as a message, for its warning. */
async function reach(s: Session, orgId: string, teamIds: string[]) {
  const people = await prisma.orgMembership.count({
    where: { orgId, ...membersTargetedBy(orgId, teamIds) },
  });
  const messages = await s.sendsMessages(orgId, "AVAILABILITY_REQUEST");
  const who = count(people, "person", "people");
  return messages ? `messages ${who}` : `${who} will see it in the app, with no message`;
}

async function suggestAsking(ask: Input, s: Session): Promise<string> {
  const teams = textsIn(ask.teams).map((t) => s.teams.find((x) => x.id === s.refs.id("team", t)));
  if (teams.includes(undefined)) return "One of those isn't a team in view.";
  const orgIds = new Set(teams.map((t) => t!.orgId));
  if (orgIds.size > 1) return "Ask one org's teams at a time.";
  const orgId = [...orgIds][0] ?? (s.adminOrgs.length === 1 ? s.adminOrgs[0].id : null);
  if (!orgId) return "Say which teams to ask, or which org by naming its teams.";
  if (!s.isAdminOf(orgId)) return s.refuse("Only an admin can ask for availability there.");
  const from = dayIn(ask.from);
  const to = dayIn(ask.to);
  if (!from || !to || to < from) return 'Give "from" and "to" as YYYY-MM-DD.';
  if (to < s.now) return s.refuse("Those dates have already passed.");
  // Nobody named means every team, spelled out so the count is right.
  const asked = teams.length > 0 ? teams : s.teams.filter((t) => t.orgId === orgId);
  const teamIds = asked.map((t) => t!.id);
  const whom = teams.length > 0 ? listOf(teams.map((t) => t!.name)) : "everyone";
  return s.suggest({
    label: `Ask ${whom} for their availability, ${daysInWords([from])} to ${daysInWords([to])}`,
    warning: await reach(s, orgId, teamIds),
    danger: true,
    change: {
      do: "admin.request",
      orgId,
      name: textIn(ask.name, 100),
      startDate: toYmd(from),
      endDate: toYmd(to),
      teamIds,
    },
  });
}

async function suggestReminder(ask: Input, s: Session): Promise<string> {
  const id = s.refs.id("request", ask.request);
  const request =
    id &&
    (await prisma.availabilityRequest.findFirst({
      where: { id, orgId: { in: s.adminOrgs.map((o) => o.id) } },
      select: { id: true, name: true, orgId: true, teams: { select: { id: true } } },
    }));
  if (!request) return "Read it with availability_replies first.";
  if (!(await s.sendsMessages(request.orgId, "AVAILABILITY_REQUEST"))) {
    return s.refuse("Messages aren't set up for this organization, so a reminder can't go out.");
  }
  const people = await reach(
    s,
    request.orgId,
    request.teams.map((t) => t.id)
  );
  return s.suggest({
    label: `Send the reminder for ${request.name ?? "the availability request"} again`,
    warning: `${people}, those who answered included`,
    danger: true,
    change: { do: "admin.remind", requestId: request.id },
  });
}
