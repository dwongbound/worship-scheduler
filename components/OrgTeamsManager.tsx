"use client";
// Org settings: full team management (create/delete teams, manage members,
// each team's Slack channel, and its weekly Slack reminders — all via the
// shared members modal). Admin-only; every request is scoped to `orgId` via
// the x-org-id header. Keyed on orgId by the parent so it remounts on an org
// switch. Mirrors the team management the /team tab used to hold.
import { useCallback, useEffect, useState } from "react";
import Button from "@/components/common/Button";
import GroupChatPeoplePicker from "@/components/GroupChatPeoplePicker";
import TeamMembersModal from "@/components/TeamMembersModal";
import { TEAMS_CHANGED_EVENT } from "@/components/Navbar";
import { fetchJsonArray, orgHeaders } from "@/lib/api";
import type { ApiAdminUser, ApiTeam, ApiTeamRole } from "@/lib/types";

export default function OrgTeamsManager({ orgId }: { orgId: string }) {
  const [teams, setTeams] = useState<ApiTeam[] | null>(null);
  const [users, setUsers] = useState<ApiAdminUser[] | null>(null);

  // Team management state (create + members modal).
  const [newTeamName, setNewTeamName] = useState("");
  const [addingTeam, setAddingTeam] = useState(false);
  const [teamBusy, setTeamBusy] = useState(false);
  const [teamError, setTeamError] = useState("");
  const [openTeamId, setOpenTeamId] = useState<string | null>(null);
  const [memberQuery, setMemberQuery] = useState("");
  const [confirmingTeamId, setConfirmingTeamId] = useState<string | null>(null);

  const loadTeams = useCallback(() => {
    fetchJsonArray<ApiTeam>(`/api/teams?orgId=${orgId}`).then(setTeams);
  }, [orgId]);
  const loadUsers = useCallback(() => {
    fetchJsonArray<ApiAdminUser>("/api/admin/users", {
      headers: orgHeaders(orgId),
    }).then(setUsers);
  }, [orgId]);

  useEffect(() => {
    loadTeams();
    loadUsers();
  }, [loadTeams, loadUsers]);

  // ── Teams ────────────────────────────────────────────────────────────
  async function addTeam() {
    const name = newTeamName.trim();
    if (!name) return;
    setTeamBusy(true);
    setTeamError("");
    try {
      const res = await fetch("/api/teams", {
        method: "POST",
        headers: { "Content-Type": "application/json", ...orgHeaders(orgId) },
        body: JSON.stringify({ name }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setTeamError(data.error ?? "Could not add the team.");
        return;
      }
      setNewTeamName("");
      setAddingTeam(false);
      loadTeams();
    } finally {
      setTeamBusy(false);
    }
  }

  async function deleteTeam(id: string) {
    setConfirmingTeamId(null);
    setOpenTeamId(null);
    setTeamBusy(true);
    try {
      await fetch(`/api/teams/${id}`, { method: "DELETE" });
      loadTeams();
      loadUsers();
      window.dispatchEvent(new Event(TEAMS_CHANGED_EVENT));
    } finally {
      setTeamBusy(false);
    }
  }

  // Member add/remove from the modal: optimistic user update, then PATCH.
  async function patchUserTeams(user: ApiAdminUser, nextTeams: ApiTeamRole[]) {
    setUsers(
      (prev) =>
        prev?.map((u) => (u.id === user.id ? { ...u, teams: nextTeams } : u)) ??
        prev
    );
    const res = await fetch(`/api/admin/users/${user.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json", ...orgHeaders(orgId) },
      body: JSON.stringify({ teamIds: nextTeams.map((t) => t.id) }),
    });
    if (!res.ok) loadUsers();
    window.dispatchEvent(new Event(TEAMS_CHANGED_EVENT));
  }

  // Flip a member's per-team "active" flag from the members modal. Inactive =
  // not auto-scheduled on that team; they stay pickable by hand, flagged
  // "(inactive)". Optimistic, then PATCH; reload from the server on failure.
  async function setTeamActive(
    user: ApiAdminUser,
    teamId: string,
    active: boolean
  ) {
    setUsers(
      (prev) =>
        prev?.map((u) =>
          u.id === user.id
            ? {
                ...u,
                teams: u.teams.map((t) =>
                  t.id === teamId ? { ...t, active } : t
                ),
              }
            : u
        ) ?? prev
    );
    const res = await fetch(`/api/admin/users/${user.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json", ...orgHeaders(orgId) },
      body: JSON.stringify({ teamActive: [{ teamId, active }] }),
    });
    if (!res.ok) loadUsers();
  }

  // "Include in all group chats": the org-wide list. Each recurring set's own
  // list (the weekly set time form) stacks on top of it. The picker hands back
  // the whole list; the flag lives per member, so only who changed is saved
  // (optimistic, then PATCH; reload from the server on failure).
  const groupChatAlwaysIds = (users ?? []).filter((u) => u.alwaysInGroupChats).map((u) => u.id);
  async function setGroupChatAlways(ids: string[]) {
    const changed = (users ?? []).filter((u) => u.alwaysInGroupChats !== ids.includes(u.id));
    setUsers((prev) => prev?.map((u) => ({ ...u, alwaysInGroupChats: ids.includes(u.id) })) ?? prev);
    const results = await Promise.all(
      changed.map((u) =>
        fetch(`/api/admin/users/${u.id}`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json", ...orgHeaders(orgId) },
          body: JSON.stringify({ alwaysInGroupChats: ids.includes(u.id) }),
        })
      )
    );
    if (results.some((r) => !r.ok)) loadUsers();
  }

  const memberCount = (teamId: string) =>
    users?.filter((u) => u.teams.some((t) => t.id === teamId)).length ?? 0;

  return (
    <div className="mt-6 space-y-6 border-t border-gray-200 pt-6 dark:border-gray-700">
      {/* Teams */}
      <div>
        <p className="mb-1 text-sm font-medium">Teams</p>
        <p className="mb-3 text-sm text-gray-500">
          Every set belongs to a team; only its members are scheduled on it.
          Click a team to manage members and its Slack channel.
        </p>
        <div className="flex flex-wrap items-center gap-2">
          {(teams ?? []).map((team) => (
            <button
              key={team.id}
              type="button"
              onClick={() => {
                setOpenTeamId(team.id);
                setMemberQuery("");
                setConfirmingTeamId(null);
              }}
              className="flex items-center gap-2 rounded-full bg-indigo-50 px-3 py-1 text-sm
                text-indigo-900 transition-colors hover:bg-indigo-100
                dark:bg-indigo-500/15 dark:text-indigo-100 dark:hover:bg-indigo-500/25"
            >
              <span className="font-medium">{team.name}</span>
              <span className="text-xs text-indigo-500/80 dark:text-indigo-200/60">
                {memberCount(team.id)}{" "}
                {memberCount(team.id) === 1 ? "member" : "members"}
              </span>
            </button>
          ))}

          {addingTeam ? (
            <form
              className="flex items-center gap-1.5 rounded-full border border-dashed border-gray-300 py-0.5 pl-3 pr-1 dark:border-gray-600"
              onSubmit={(e) => {
                e.preventDefault();
                addTeam();
              }}
            >
              <input
                autoFocus
                value={newTeamName}
                onChange={(e) => setNewTeamName(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Escape") {
                    setAddingTeam(false);
                    setNewTeamName("");
                  }
                }}
                placeholder="e.g. Youth Team"
                aria-label="New team name"
                className="w-36 bg-transparent text-sm focus:outline-none"
              />
              <Button size="sm" type="submit" disabled={teamBusy || !newTeamName.trim()}>
                Add
              </Button>
            </form>
          ) : (
            <button
              type="button"
              onClick={() => {
                setNewTeamName("");
                setAddingTeam(true);
              }}
              className="rounded-full border border-dashed border-gray-300 px-3 py-1 text-sm
                text-gray-500 transition-colors hover:border-indigo-400 hover:text-indigo-600
                dark:border-gray-600 dark:text-gray-400 dark:hover:border-indigo-500 dark:hover:text-indigo-400"
            >
              + Add team
            </button>
          )}
        </div>
        {teamError && (
          <p className="mt-2 text-sm font-medium text-red-600 dark:text-red-400">
            {teamError}
          </p>
        )}
      </div>

      {/* People added to EVERY Slack group chat this org creates, even for sets
          they aren't on. A recurring set's own list adds to these. */}
      {users && users.length > 0 && (
        <GroupChatPeoplePicker
          users={users}
          selectedIds={groupChatAlwaysIds}
          onChange={setGroupChatAlways}
          title="Include in all group chats"
          hint="Added to every Slack group chat this org creates, even sets they aren\u2019t on. Each weekly set time can add more people of its own."
          inputLabel="Add someone to every group chat"
        />
      )}

      <TeamMembersModal
        team={teams?.find((t) => t.id === openTeamId) ?? null}
        users={users ?? []}
        query={memberQuery}
        onQueryChange={setMemberQuery}
        busy={teamBusy}
        confirmingDelete={confirmingTeamId === openTeamId}
        onConfirmDelete={(confirming) =>
          setConfirmingTeamId(confirming ? openTeamId : null)
        }
        onDelete={deleteTeam}
        onAdd={(user, team) => {
          if (user.teams.some((t) => t.id === team.id)) return;
          // New member starts with no roles on the team (they/an admin pick them).
          patchUserTeams(user, [
            ...user.teams,
            { id: team.id, name: team.name, roles: [], active: true },
          ]);
          setMemberQuery(""); // clear so they can type the next name
        }}
        onRemove={(user, team) =>
          patchUserTeams(
            user,
            user.teams.filter((t) => t.id !== team.id)
          )
        }
        onSetActive={(user, team, active) => setTeamActive(user, team.id, active)}
        onSaved={loadTeams}
        onClose={() => setOpenTeamId(null)}
      />
    </div>
  );
}
