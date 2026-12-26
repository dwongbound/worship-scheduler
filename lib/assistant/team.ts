// The Team page's edits, as the assistant suggests them: who is in the org, on
// which team, and what they play. Pure; the facts come from
// lib/assistant/session.ts. Granting admin rights isn't here on purpose. That
// stays a button.
import { oneLine } from "../aiSchedule";
import { MD_KEY, roleLabel, type TeamRoleDef } from "../teamRoles";
import { count, listOf, roleIn } from "./input";
import type { Checked } from "./plan";
import type { TeamChange } from "./protocol";

/** One org's people and teams, as an admin of it sees them. */
export interface TeamFacts {
  orgId: string;
  orgName: string;
  teams: { id: string; name: string; roles: TeamRoleDef[] }[];
  people: TeamPerson[];
}

export interface TeamPerson {
  id: string;
  name: string;
  isAdmin: boolean;
  isMD: boolean;
  /** Upcoming sets they're on in this org. */
  upcoming: number;
  teams: { teamId: string; roles: string[]; active: boolean }[];
}

export const TEAM_ASKS = [
  "join",
  "leave",
  "add_roles",
  "remove_roles",
  "pause",
  "unpause",
  "can_lead",
  "cannot_lead",
  "rename",
  "remove",
] as const;

/** One change as the model asked for it, its short names already looked up. */
export interface TeamAsk {
  do: string;
  person: TeamPerson | undefined;
  team: TeamFacts["teams"][number] | undefined;
  roles: string[];
  name: string;
}

export interface TeamAnswer {
  accepted: Checked<TeamChange>[];
  refused: string[];
}

/** Check changes in order, so joining a team first makes room for what follows. */
export function checkTeamChanges(asks: TeamAsk[], me: string): TeamAnswer {
  const out: TeamAnswer = { accepted: [], refused: [] };
  for (const ask of asks) {
    if (!ask.person) out.refused.push("One of those people isn't here.");
    else if (ask.do === "remove") checkRemove(ask.person, me, out);
    else if (ask.do === "rename") checkRename(ask.person, ask.name, out);
    else if (ask.do === "can_lead" || ask.do === "cannot_lead") {
      checkDirector(ask.person, ask.do === "can_lead", out);
    } else if (!ask.team) out.refused.push("Say which team that's for.");
    else checkOnTeam(ask, ask.person, ask.team, out);
  }
  return { ...out, refused: [...new Set(out.refused)] };
}

function checkRemove(person: TeamPerson, me: string, out: TeamAnswer): void {
  if (person.id === me) {
    out.refused.push("You can't remove yourself.");
    return;
  }
  const sets = person.upcoming;
  out.accepted.push({
    label: `Remove ${oneLine(person.name)} from the organization`,
    ...(sets > 0 && { warning: `on ${count(sets, "upcoming set")}, which will open up` }),
    danger: true,
    change: { do: "team.remove", userId: person.id },
  });
}

function checkRename(person: TeamPerson, name: string, out: TeamAnswer): void {
  const who = oneLine(person.name);
  if (!name || name === who) return;
  out.accepted.push({
    label: `Rename ${who} to ${name}`,
    change: { do: "team.rename", userId: person.id, name },
  });
}

/** Being a musical director is a fact about the person, not a role on a team. */
function checkDirector(person: TeamPerson, on: boolean, out: TeamAnswer): void {
  if (person.isMD === on) return;
  const who = oneLine(person.name);
  out.accepted.push({
    label: on ? `${who} can be musical director` : `${who} is no longer a musical director`,
    change: { do: "team.director", userId: person.id, on },
  });
}

/** Everything about one person on one team. */
function checkOnTeam(
  ask: TeamAsk,
  person: TeamPerson,
  team: TeamFacts["teams"][number],
  out: TeamAnswer
): void {
  const who = oneLine(person.name);
  const teamName = oneLine(team.name);
  const about = { userId: person.id, teamId: team.id };
  const words = (keys: string[]) => listOf(keys.map((k) => roleLabel(k, team.roles)));
  const on = person.teams.find((t) => t.teamId === team.id);
  const joining = out.accepted.some(
    ({ change: c }) =>
      c.do === "team.join" && c.userId === person.id && c.teamId === team.id
  );

  const known = ask.roles.map((r) => roleIn(team.roles, r));
  if (known.includes(null)) out.refused.push(`${teamName} doesn't use one of those roles.`);
  const roles = known.filter((k): k is string => k !== null && k !== MD_KEY);
  const director = known.includes(MD_KEY);

  if (ask.do === "join" && !on && !joining) {
    out.accepted.push({
      label: `Add ${who} to ${teamName}${roles.length > 0 ? ` on ${words(roles)}` : ""}`,
      ...(roles.length === 0 && { warning: "no roles yet" }),
      change: { do: "team.join", ...about, roles },
    });
  } else if (!on && !joining) {
    out.refused.push(`${who} isn't on ${teamName}.`);
    return;
  } else if (ask.do === "join" || ask.do === "add_roles") {
    const add = roles.filter((k) => !on?.roles.includes(k));
    if (add.length > 0) {
      out.accepted.push({
        label: `${teamName}: ${who} also plays ${words(add)}`,
        change: { do: "team.roles", ...about, add, remove: [] },
      });
    }
  } else if (ask.do === "remove_roles") {
    const remove = roles.filter((k) => on?.roles.includes(k));
    if (remove.length > 0) {
      out.accepted.push({
        label: `${teamName}: ${who} no longer plays ${words(remove)}`,
        change: { do: "team.roles", ...about, add: [], remove },
      });
    }
  } else if (ask.do === "leave") {
    out.accepted.push({
      label: `Take ${who} off ${teamName}`,
      warning: "their roles there are forgotten",
      change: { do: "team.leave", ...about },
    });
  } else if (ask.do === "pause" || ask.do === "unpause") {
    const active = ask.do === "unpause";
    if (on?.active !== active) {
      out.accepted.push({
        label: `${active ? "Unpause" : "Pause"} ${who} on ${teamName}`,
        change: { do: "team.active", ...about, active },
      });
    }
  }

  if (director && ask.do === "remove_roles") checkDirector(person, false, out);
  else if (director && (ask.do === "join" || ask.do === "add_roles")) {
    checkDirector(person, true, out);
  }
}
