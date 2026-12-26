"use client";
// The quieter pages: Team, Approvals, Org settings and Profile.
import { findChoice } from "@/lib/assistant/find";
import { CantMove, NotHere } from "@/lib/assistant/screen";
import type { ApiAdminUser, ApiApproval, ApiOrg, ApiTeam } from "@/lib/types";
import { useScreen } from "../useScreen";

export function useTeamScreen(page: {
  users: ApiAdminUser[] | null;
  teams: ApiTeam[] | null;
  /** "all" or a team's id. */
  team: string;
  showTeam: (teamId: string) => void;
  refresh: () => unknown;
}): void {
  const teams = page.teams ?? [];
  useScreen({
    name: "team",
    ready: !!page.users && !!page.teams,
    about: () => [
      `The Team page lists all ${page.users?.length ?? 0} people in this org.`,
      `Roles are shown for: ${teams.find((t) => t.id === page.team)?.name ?? "each person's own teams"}.`,
    ],
    refresh: page.refresh,
    handlers: {
      filter: ({ teamId }) => {
        if (teamId === undefined) throw new CantMove("This page can only be set to a team.");
        const team = teams.find((t) => t.id === teamId);
        if (teamId && !team) throw new CantMove("That team isn't in this org.");
        page.showTeam(team?.id ?? "all");
        return team ? `Showing roles on ${team.name}` : "Showing everyone's own teams";
      },
      "open-person": ({ userId }) => {
        const user = page.users?.find((u) => u.id === userId);
        if (!user) throw new NotHere("They aren't in this org.");
        return `Went to ${user.name}`;
      },
    },
  });
}

export function useApprovalsScreen(items: ApiApproval[] | null, refresh: () => unknown): void {
  useScreen({
    name: "approvals",
    ready: !!items,
    about: () => [`${items?.length ?? 0} covers and swaps are waiting for an answer.`],
    refresh,
    handlers: {},
  });
}

export function useOrgSettingsScreen<K extends string>(page: {
  org: ApiOrg | undefined;
  tabs: readonly { key: K; label: string; adminOnly: boolean }[];
  tab: K;
  setTab: (tab: K) => void;
  /** A join key is typed but not saved. */
  typed: boolean;
}): void {
  const tabs = page.tabs
    .filter((t) => !t.adminOnly || page.org?.isAdmin)
    .map((t) => [t.key, t.label] as const);
  useScreen({
    name: "org-settings",
    ready: !!page.org,
    about: () => [
      `Settings of ${page.org?.name}, on the tab "${page.tab}". Tabs: ${tabs.map(([, l]) => l).join(", ")}.`,
    ],
    unsaved: () => (page.typed ? "Leave without saving the join key?" : null),
    handlers: {
      view: ({ view }) => {
        const [key, label] = findChoice(tabs, view);
        page.setTab(key);
        return label;
      },
    },
  });
}

/** Profile saves itself as it's typed, so there is nothing here to lose. */
export function useProfileScreen(ready: boolean): void {
  useScreen({
    name: "profile",
    ready,
    about: () => ["The person's own profile: name, email, password, Slack, Google Calendar."],
    handlers: {},
  });
}
