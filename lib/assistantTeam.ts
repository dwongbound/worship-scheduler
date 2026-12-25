// The AI assistant on the Team page (app/users/page.tsx). Pure: the snapshot
// and the checks that turn one approved action into ONE request to the
// existing admin route (PATCH / DELETE /api/admin/users/[id]), which re-checks
// everything server-side as it always has. Unit-tested in
// tests/unit/assistantTeam.test.ts.
//
// Unlike the schedule preview these are REAL writes, so each one runs only
// after the admin presses Apply on the card that names it, and removing
// someone from the org is marked destructive (the card turns red). Granting or
// revoking admin is deliberately NOT offered: that stays a manual click.
import type { AssistantAction, AssistantActionDef } from "./assistant";
import { DEFAULT_TEAM_ROLES, orderedRoles, type TeamRoleDef } from "./teamRoles";

export interface TeamPagePerson {
  id: string;
  name: string;
  isAdmin: boolean;
  isMD: boolean;
  teams: { id: string; roles: string[]; active?: boolean }[];
}

export interface TeamPageTeam {
  id: string;
  name: string;
  roles?: TeamRoleDef[];
}

export interface TeamRefs {
  personId: Map<string, string>;
  teamId: Map<string, string>;
}

export const TEAM_ABOUT =
  "The Team page: everyone in this org, the teams they're on, the roles they play on each team, whether they're active (auto-scheduled) there, and whether they're an MD (musical director). Changes here are saved straight away once the admin presses Apply.";

export const TEAM_EXAMPLES = [
  "Who isn't on any team yet?",
  "Which teams have no keys player?",
  "Who's inactive right now?",
];

export const TEAM_ACTIONS: AssistantActionDef[] = [
  {
    name: "add_to_team",
    description: "Add a person to a team, with the roles they'll play there (may be empty).",
    params: {
      person: { type: "string", description: "Person ref, e.g. p4" },
      team: { type: "string", description: "Team ref, e.g. t1" },
      roles: { type: "string[]", description: "Role keys from that team's catalog" },
    },
  },
  {
    name: "remove_from_team",
    description: "Take a person off a team (they stay in the org).",
    params: {
      person: { type: "string", description: "Person ref" },
      team: { type: "string", description: "Team ref" },
    },
  },
  {
    name: "set_roles",
    description: "Replace the roles a person plays on a team they're already on.",
    params: {
      person: { type: "string", description: "Person ref" },
      team: { type: "string", description: "Team ref" },
      roles: { type: "string[]", description: "The full new list of role keys" },
    },
  },
  {
    name: "set_active",
    description: "Make a person active (auto-scheduled) or inactive (paused) on a team.",
    params: {
      person: { type: "string", description: "Person ref" },
      team: { type: "string", description: "Team ref" },
      active: { type: "boolean", description: "true = active, false = paused" },
    },
  },
  {
    name: "set_md",
    description: "Mark whether a person can be a musical director (MD).",
    params: {
      person: { type: "string", description: "Person ref" },
      isMD: { type: "boolean", description: "true = can be MD" },
    },
  },
  {
    name: "remove_from_org",
    description: "Remove a person from this org entirely: off every team and every upcoming set. Their account itself stays.",
    destructive: true,
    params: { person: { type: "string", description: "Person ref" } },
  },
];

const catalogOf = (t: TeamPageTeam | undefined) => t?.roles ?? DEFAULT_TEAM_ROLES;

export function teamSnapshot(people: TeamPagePerson[], teams: TeamPageTeam[], myId?: string | null) {
  const refs: TeamRefs = { personId: new Map(), teamId: new Map() };
  const teamRef = new Map<string, string>();
  teams.forEach((t, i) => {
    refs.teamId.set(`t${i + 1}`, t.id);
    teamRef.set(t.id, `t${i + 1}`);
  });
  const state = {
    teams: teams.map((t) => ({
      ref: teamRef.get(t.id),
      name: t.name,
      roles: orderedRoles(catalogOf(t)).map((r) => ({ key: r.key, label: r.label })),
    })),
    people: people.map((p, i) => {
      refs.personId.set(`p${i + 1}`, p.id);
      return {
        ref: `p${i + 1}`,
        name: p.name,
        ...(p.id === myId ? { isYou: true } : {}),
        ...(p.isAdmin ? { admin: true } : {}),
        ...(p.isMD ? { md: true } : {}),
        teams: p.teams
          .filter((m) => teamRef.has(m.id))
          .map((m) => ({
            team: teamRef.get(m.id),
            roles: m.roles,
            ...(m.active === false ? { active: false } : {}),
          })),
      };
    }),
  };
  return { state, refs };
}

/** One action in words, for the confirm card. */
export function describeTeamAction(
  a: AssistantAction,
  people: TeamPagePerson[],
  teams: TeamPageTeam[],
  refs: TeamRefs
): string {
  const person = people.find((p) => p.id === refs.personId.get(String(a.params.person)));
  const team = teams.find((t) => t.id === refs.teamId.get(String(a.params.team)));
  const who = person?.name ?? `someone (${String(a.params.person)})`;
  const where = team?.name ?? `an unknown team (${String(a.params.team)})`;
  const roles = (list: unknown) => {
    const keys = Array.isArray(list) ? (list as string[]) : [];
    if (keys.length === 0) return "no roles";
    const cat = catalogOf(team);
    return keys.map((k) => cat.find((r) => r.key === k)?.label ?? k).join(", ");
  };
  switch (a.name) {
    case "add_to_team":
      return `Add ${who} to ${where} (${roles(a.params.roles)})`;
    case "remove_from_team":
      return `Take ${who} off ${where}`;
    case "set_roles":
      return `Set ${who}'s roles on ${where} to ${roles(a.params.roles)}`;
    case "set_active":
      return `Make ${who} ${a.params.active ? "active" : "inactive"} on ${where}`;
    case "set_md":
      return a.params.isMD ? `Mark ${who} as an MD` : `Stop ${who} being an MD`;
    case "remove_from_org":
      return `Remove ${who} from the org`;
    default:
      return a.name;
  }
}

export type TeamRequest =
  | { ok: true; userId: string; method: "PATCH" | "DELETE"; body?: Record<string, unknown> }
  | { ok: false; error: string };

/**
 * The request for one action, checked against `people` as they stand (pass
 * the copy you've been updating as earlier actions land).
 */
export function teamRequest(
  a: AssistantAction,
  people: TeamPagePerson[],
  teams: TeamPageTeam[],
  refs: TeamRefs,
  myId?: string | null
): TeamRequest {
  const person = people.find((p) => p.id === refs.personId.get(String(a.params.person)));
  if (!person) return { ok: false, error: "I don't know that person" };
  if (a.name === "set_md") {
    return { ok: true, userId: person.id, method: "PATCH", body: { isMD: a.params.isMD === true } };
  }
  if (a.name === "remove_from_org") {
    if (person.id === myId) return { ok: false, error: "you can't remove yourself" };
    return { ok: true, userId: person.id, method: "DELETE" };
  }

  const team = teams.find((t) => t.id === refs.teamId.get(String(a.params.team)));
  if (!team) return { ok: false, error: "I don't know that team" };
  const onTeam = person.teams.some((m) => m.id === team.id);
  const offered = new Set(catalogOf(team).map((r) => r.key));
  const roles = Array.isArray(a.params.roles) ? (a.params.roles as string[]) : [];
  const badRole = roles.find((r) => !offered.has(r));

  switch (a.name) {
    case "add_to_team":
      if (onTeam) return { ok: false, error: "they're already on that team" };
      if (badRole) return { ok: false, error: `${team.name} has no "${badRole}" role` };
      // teamRoles upserts the membership, so this joins AND sets roles at once.
      return { ok: true, userId: person.id, method: "PATCH", body: { teamRoles: [{ teamId: team.id, roles }] } };
    case "set_roles":
      if (!onTeam) return { ok: false, error: "they aren't on that team" };
      if (badRole) return { ok: false, error: `${team.name} has no "${badRole}" role` };
      return { ok: true, userId: person.id, method: "PATCH", body: { teamRoles: [{ teamId: team.id, roles }] } };
    case "remove_from_team":
      if (!onTeam) return { ok: false, error: "they aren't on that team" };
      return {
        ok: true,
        userId: person.id,
        method: "PATCH",
        body: { teamIds: person.teams.map((m) => m.id).filter((id) => id !== team.id) },
      };
    case "set_active":
      if (!onTeam) return { ok: false, error: "they aren't on that team" };
      return {
        ok: true,
        userId: person.id,
        method: "PATCH",
        body: { teamActive: [{ teamId: team.id, active: a.params.active === true }] },
      };
    default:
      return { ok: false, error: "that isn't something I can do here" };
  }
}

/** `people` after a request succeeded, so the next action sees it. */
export function afterTeamRequest(
  people: TeamPagePerson[],
  req: Extract<TeamRequest, { ok: true }>
): TeamPagePerson[] {
  if (req.method === "DELETE") return people.filter((p) => p.id !== req.userId);
  const b = req.body ?? {};
  return people.map((p) => {
    if (p.id !== req.userId) return p;
    let teams = p.teams;
    if (Array.isArray(b.teamIds)) teams = teams.filter((m) => (b.teamIds as string[]).includes(m.id));
    for (const e of (b.teamRoles as { teamId: string; roles: string[] }[] | undefined) ?? []) {
      teams = teams.some((m) => m.id === e.teamId)
        ? teams.map((m) => (m.id === e.teamId ? { ...m, roles: e.roles } : m))
        : [...teams, { id: e.teamId, roles: e.roles, active: true }];
    }
    for (const e of (b.teamActive as { teamId: string; active: boolean }[] | undefined) ?? []) {
      teams = teams.map((m) => (m.id === e.teamId ? { ...m, active: e.active } : m));
    }
    return { ...p, teams, ...(typeof b.isMD === "boolean" ? { isMD: b.isMD } : {}) };
  });
}
