// The names behind a scheduling rule's ids: what the rules API sends along with
// the list, and how a rule's sentence spells each one. Shared by the editor
// (components/OrgRules.tsx), the review workspace and the AI pass, so a rule
// reads the same wherever it's written out.
import { DAY_ABBRS } from "./constants";
import { minutesToShortTimeLabel, shortDateTimeCompact } from "./dates";
import type { RuleNames } from "./schedulingRules";

export interface RuleOptions {
  people: {
    id: string;
    name: string;
    teams: { teamId: string; roles: string[] }[];
  }[];
  roles: { key: string; label: string }[];
  templates: {
    id: string;
    label: string;
    dayOfWeek: number;
    startMinute: number;
    teamName: string | null;
  }[];
  sets: { id: string; label: string | null; startsAt: string; teamName: string | null }[];
  teams: { id: string; name: string; roles: { key: string; label: string }[] }[];
}

export const templateLabel = (t: RuleOptions["templates"][number]) =>
  `${t.label} (${DAY_ABBRS[t.dayOfWeek]} ${minutesToShortTimeLabel(t.startMinute)})`;

export const setLabel = (s: RuleOptions["sets"][number]) =>
  `${s.label || s.teamName || "Set"} ${shortDateTimeCompact(s.startsAt)}`;

/** The names a rule's sentence needs, with a plain stand-in for any that's gone. */
export function ruleNamesFrom(options: RuleOptions | null): RuleNames {
  const people = new Map(options?.people.map((p) => [p.id, p.name]));
  const roles = new Map(options?.roles.map((r) => [r.key, r.label]));
  const templates = new Map(options?.templates.map((t) => [t.id, templateLabel(t)]));
  const sets = new Map(options?.sets.map((s) => [s.id, setLabel(s)]));
  const teams = new Map(options?.teams.map((t) => [t.id, t.name]));
  return {
    team: (id) => teams.get(id) ?? "a team",
    user: (id) => people.get(id) ?? "someone",
    role: (key) => roles.get(key) ?? key,
    template: (id) => templates.get(id) ?? "a recurring set",
    set: (id) => sets.get(id) ?? "a set",
  };
}
