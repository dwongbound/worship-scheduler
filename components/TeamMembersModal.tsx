"use client";
// Management modal for one team: its ROLE CATALOG (what roles this team has and
// how many of each a set wants), the current roster (with a per-person active
// toggle + remove), an autocomplete input to add people, the team's Slack
// channel + weekly-summary send button, and the team's delete button. Fully prop-driven so both the
// Team tab and the Org settings page can drive it with their own state.
import { useCallback, useEffect, useState } from "react";
import Button from "@/components/common/Button";
import Checkbox from "@/components/common/Checkbox";
import Input from "@/components/common/Input";
import Modal from "@/components/common/Modal";
import TeamRolesEditor from "@/components/TeamRolesEditor";
import Select from "@/components/common/Select";
import { orgHeaders } from "@/lib/api";
import { DAY_LABELS } from "@/lib/constants";
import { DEFAULT_TEAM_ROLES } from "@/lib/teamRoles";
import { minutesToTimeLabel, timeStringToMinutes } from "@/lib/dates";
import type { ApiAdminUser, ApiTeam, ApiWeeklyReminder } from "@/lib/types";
import { fetchSlackStatus } from "@/lib/slackStatus";

// Days ordered Monday→Sunday (DAY_LABELS is indexed 0=Sun) for the picker.
const DAY_OPTIONS = [1, 2, 3, 4, 5, 6, 0];

export default function TeamMembersModal({
  team,
  users,
  busy,
  confirmingDelete,
  onConfirmDelete,
  onDelete,
  onAdd,
  onRemove,
  onSetActive,
  onSaved,
  onClose,
}: {
  team: ApiTeam | null; // null = closed
  users: ApiAdminUser[];
  busy: boolean;
  confirmingDelete: boolean;
  onConfirmDelete: (confirming: boolean) => void;
  onDelete: (teamId: string) => void;
  onAdd: (user: ApiAdminUser, team: ApiTeam) => void;
  onRemove: (user: ApiAdminUser, team: ApiTeam) => void;
  // Flip whether this person is schedulable ON THIS TEAM. Inactive members keep
  // their roles and history — they're just skipped by the auto-scheduler and
  // flagged "(inactive)" wherever they can still be picked by hand.
  onSetActive: (user: ApiAdminUser, team: ApiTeam, active: boolean) => void;
  onSaved: () => void; // parent refetch after the channel id changes
  onClose: () => void;
}) {
  // What's typed in "Add member". Kept in here rather than by the page, which
  // would redraw every member's card for each letter.
  const [query, setQuery] = useState("");
  useEffect(() => setQuery(""), [team?.id]);
  // Slack channel input (seeded from the team when a modal opens) + the
  // outcome of the last save/send, shown inline next to the buttons.
  const [channelId, setChannelId] = useState("");
  const [slackBusy, setSlackBusy] = useState(false);
  const [slackMsg, setSlackMsg] = useState<{ ok: boolean; text: string } | null>(
    null
  );
  // Whether THIS team's org has connected its Slack bot. Posting a summary
  // needs the org's token, so a channel id alone isn't enough.
  const [orgSlackConnected, setOrgSlackConnected] = useState(false);
  useEffect(() => {
    setChannelId(team?.slackChannelId ?? "");
    setSlackMsg(null);
    if (!team?.orgId) {
      setOrgSlackConnected(false);
      return;
    }
    fetchSlackStatus(team.orgId).then((s) => setOrgSlackConnected(s.enabled));
  }, [team?.id, team?.slackChannelId, team?.orgId]);

  // ── This team's weekly Slack reminders (moved here from Org settings) ──
  // The modal owns them: it fetches on open and drives its own add/delete, so
  // both pages that render this modal get the feature for free. Scoped to this
  // team via the org header + a client-side filter on teamId.
  const [reminders, setReminders] = useState<ApiWeeklyReminder[] | null>(null);
  const [remDay, setRemDay] = useState(0);
  const [remTime, setRemTime] = useState("09:00");
  const [remBusy, setRemBusy] = useState(false);
  const [remError, setRemError] = useState("");

  const loadReminders = useCallback((t: ApiTeam) => {
    if (!t.orgId) return;
    fetch("/api/admin/reminders", { headers: orgHeaders(t.orgId) })
      .then((r) => (r.ok ? r.json() : []))
      .then((all: ApiWeeklyReminder[]) =>
        setReminders(all.filter((rem) => rem.teamId === t.id))
      )
      .catch(() => setReminders([]));
  }, []);

  useEffect(() => {
    setReminders(null);
    setRemError("");
    if (team) loadReminders(team);
  }, [team, loadReminders]);

  if (!team) return null;

  async function addReminder(t: ApiTeam) {
    if (!t.orgId) return;
    setRemBusy(true);
    setRemError("");
    try {
      const res = await fetch("/api/admin/reminders", {
        method: "POST",
        headers: { "Content-Type": "application/json", ...orgHeaders(t.orgId) },
        body: JSON.stringify({
          teamId: t.id,
          dayOfWeek: remDay,
          minute: timeStringToMinutes(remTime),
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setRemError(data.error ?? "Could not add the reminder.");
        return;
      }
      loadReminders(t);
    } finally {
      setRemBusy(false);
    }
  }

  async function deleteReminder(t: ApiTeam, id: string) {
    await fetch(`/api/admin/reminders/${id}`, { method: "DELETE" });
    loadReminders(t);
  }

  async function saveChannel(t: ApiTeam) {
    setSlackBusy(true);
    setSlackMsg(null);
    try {
      const res = await fetch(`/api/teams/${t.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ slackChannelId: channelId.trim() || null }),
      });
      const data = await res.json().catch(() => ({}));
      setSlackMsg(
        res.ok
          ? { ok: true, text: "Saved." }
          : { ok: false, text: data.error ?? "Could not save the channel." }
      );
      if (res.ok) onSaved();
    } finally {
      setSlackBusy(false);
    }
  }

  async function sendSummary(t: ApiTeam) {
    setSlackBusy(true);
    setSlackMsg(null);
    try {
      const res = await fetch(`/api/teams/${t.id}/slack-summary`, {
        method: "POST",
      });
      const data = await res.json().catch(() => ({}));
      setSlackMsg(
        res.ok
          ? { ok: true, text: "Summary sent to Slack." }
          : { ok: false, text: data.error ?? "Could not send the summary." }
      );
    } finally {
      setSlackBusy(false);
    }
  }

  const members = users.filter((u) => u.teams.some((t) => t.id === team.id));
  // Autocomplete: non-members whose name matches the query (top 6).
  const trimmed = query.trim().toLowerCase();
  const suggestions = trimmed
    ? users
        .filter((u) => !u.teams.some((t) => t.id === team.id))
        .filter((u) => u.name.toLowerCase().includes(trimmed))
        .slice(0, 6)
    : [];

  return (
    <Modal
      open
      onClose={onClose}
      title={team.name}
      // Delete pinned bottom-left, Close bottom-right; both stay put while the
      // body scrolls. Delete opens a separate confirmation modal (below).
      footer={
        <>
          <Button
            size="sm"
            variant="dangerOutline"
            onClick={() => onConfirmDelete(true)}
            disabled={busy}
            className="mr-auto"
          >
            Delete team
          </Button>
          <Button size="sm" variant="secondary" onClick={onClose}>
            Close
          </Button>
        </>
      }
    >
      {/* This team's role catalog. It sits above the roster on purpose: the
          roles decide what the members can even be assigned to. */}
      <div className="mb-5 border-b border-gray-200 pb-4 dark:border-gray-700">
        <TeamRolesEditor
          teamId={team.id}
          roles={team.roles ?? DEFAULT_TEAM_ROLES}
          onSaved={onSaved}
        />
      </div>

      {/* Current roster */}
      <p className="mb-2 text-xs font-medium uppercase tracking-wide text-gray-500 dark:text-gray-400">
        Members ({members.length})
      </p>
      {members.length === 0 ? (
        <p className="text-sm text-gray-500 dark:text-gray-400">Nobody on this team yet.</p>
      ) : (
        <ul className="scrollbar-visible max-h-56 space-y-1 overflow-y-auto pr-1">
          {members.map((u) => {
            // Their membership row on THIS team drives the toggle (a row that
            // predates the flag reads as active).
            const active =
              u.teams.find((t) => t.id === team.id)?.active !== false;
            return (
              <li
                key={u.id}
                className="flex items-center justify-between gap-2 rounded-md bg-gray-50 px-3 py-1.5 text-sm dark:bg-gray-800/60"
              >
                <span
                  className={active ? "" : "text-gray-500 dark:text-gray-400"}
                >
                  {u.name}
                  {!active && " (inactive)"}
                </span>
                <div className="flex items-center gap-2">
                  {/* Off = not auto-scheduled on this team; they stay in the
                      manual pick lists, flagged "(inactive)". */}
                  <Checkbox
                    label="Active"
                    checked={active}
                    disabled={busy}
                    onChange={(e) => onSetActive(u, team, e.target.checked)}
                  />
                  <button
                    type="button"
                    onClick={() => onRemove(u, team)}
                    disabled={busy}
                    aria-label={`Remove ${u.name} from ${team.name}`}
                    className="touch-area rounded p-1 text-xs leading-none text-gray-500 dark:text-gray-400
                      hover:bg-red-50 hover:text-red-600 disabled:opacity-50
                      dark:hover:bg-red-900/30 dark:hover:text-red-400"
                  >
                    ✕
                  </button>
                </div>
              </li>
            );
          })}
        </ul>
      )}

      {/* Add a member: type a name, pick from the matches. */}
      <div className="mt-4">
        <Input
          label="Add member"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Start typing a name…"
        />
        {trimmed && (
          <ul className="mt-2 space-y-1">
            {suggestions.length === 0 ? (
              <li className="text-sm text-gray-500 dark:text-gray-400">No matches.</li>
            ) : (
              suggestions.map((u) => (
                <li
                  key={u.id}
                  className="flex items-center justify-between gap-2 rounded-md border border-gray-200 px-3 py-1.5 text-sm dark:border-gray-700"
                >
                  <span>{u.name}</span>
                  <Button
                    size="sm"
                    onClick={() => {
                      onAdd(u, team);
                      setQuery(""); // so they can type the next name
                    }}
                    disabled={busy}
                  >
                    Add
                  </Button>
                </li>
              ))
            )}
          </ul>
        )}
      </div>

      {/* Slack: the channel the weekly set summary is posted to, + send. */}
      <div className="mt-5 border-t border-gray-200 pt-4 dark:border-gray-700">
        <p className="mb-2 text-xs font-medium uppercase tracking-wide text-gray-500 dark:text-gray-400">
          Slack
        </p>
        <div className="flex items-end gap-2">
          <div className="flex-1">
            <Input
              label="Channel ID"
              value={channelId}
              onChange={(e) => setChannelId(e.target.value)}
              placeholder="C0123ABCD"
            />
          </div>
          <Button
            size="sm"
            variant="secondary"
            onClick={() => saveChannel(team)}
            disabled={
              slackBusy || channelId.trim() === (team.slackChannelId ?? "")
            }
          >
            Save
          </Button>
        </div>
        <p className="mt-1.5 text-xs text-gray-500 dark:text-gray-400">
          Find it in Slack under the channel&rsquo;s details → About → Channel
          ID, and invite the bot to the channel so it can post. Leave empty to
          turn summaries off.
        </p>
        <div className="mt-3 flex flex-wrap items-center gap-2">
          <Button
            size="sm"
            onClick={() => sendSummary(team)}
            disabled={slackBusy || !team.slackChannelId || !orgSlackConnected}
          >
            Send this week&rsquo;s sets
          </Button>
          {!orgSlackConnected && (
            <p className="text-xs text-gray-500 dark:text-gray-400">
              Connect this org&rsquo;s Slack first (org menu → settings).
            </p>
          )}
          {slackMsg && (
            <p
              className={`text-sm font-medium ${
                slackMsg.ok
                  ? "text-green-600 dark:text-green-400"
                  : "text-red-600 dark:text-red-400"
              }`}
            >
              {slackMsg.text}
            </p>
          )}
        </div>
      </div>

      {/* Auto group chats are configured PER SET / template now (each set's
          detail modal and the recurring-set form), not on the team — a set's
          chat is its own private channel. The team's standing summary channel
          below is a separate thing. */}

      {/* Weekly Slack reminders for THIS team (moved here from Org settings). */}
      <div className="mt-5 border-t border-gray-200 pt-4 dark:border-gray-700">
        <p className="mb-1 text-xs font-medium uppercase tracking-wide text-gray-500 dark:text-gray-400">
          Weekly reminders
        </p>
        <p className="mb-3 text-xs text-gray-500 dark:text-gray-400">
          Automatically post this team&rsquo;s upcoming sets to its Slack channel
          every week. Sent on a daily schedule, so the time is approximate.
        </p>

        {/* Existing reminders for this team, each with a delete. */}
        {reminders && reminders.length > 0 && (
          <ul className="mb-3 space-y-1">
            {reminders.map((r) => (
              <li
                key={r.id}
                className="flex items-center justify-between gap-2 rounded-md bg-gray-50 px-3 py-1.5 text-sm dark:bg-gray-800/60"
              >
                <span>
                  {DAY_LABELS[r.dayOfWeek]} · {minutesToTimeLabel(r.minute)}
                </span>
                <button
                  type="button"
                  onClick={() => deleteReminder(team, r.id)}
                  aria-label={`Delete the ${DAY_LABELS[r.dayOfWeek]} reminder`}
                  className="touch-area rounded p-1 text-xs leading-none text-gray-500 dark:text-gray-400
                    hover:bg-red-50 hover:text-red-600
                    dark:hover:bg-red-900/30 dark:hover:text-red-400"
                >
                  ✕
                </button>
              </li>
            ))}
          </ul>
        )}

        {/* Add a reminder: day + time (the team is implicit here). */}
        <div className="flex flex-wrap items-end gap-2">
          <div className="w-32">
            <Select
              label="Day"
              value={remDay}
              onChange={(e) => setRemDay(Number(e.target.value))}
            >
              {DAY_OPTIONS.map((d) => (
                <option key={d} value={d}>
                  {DAY_LABELS[d]}
                </option>
              ))}
            </Select>
          </div>
          <div>
            <label className="mb-1 block text-sm font-medium text-gray-700 dark:text-gray-300">
              Time
            </label>
            <input
              type="time"
              value={remTime}
              onChange={(e) => setRemTime(e.target.value)}
              className="rounded-lg border border-gray-300 bg-white px-2.5 py-1.5 text-sm
                dark:border-gray-600 dark:bg-gray-900"
            />
          </div>
          <Button
            size="sm"
            onClick={() => addReminder(team)}
            disabled={remBusy}
          >
            Add
          </Button>
        </div>
        {!team.slackChannelId && (
          <p className="mt-2 flex items-center gap-1 text-xs text-amber-700 dark:text-amber-400">
            <span
              aria-hidden
              className="flex h-4 w-4 items-center justify-center rounded-full bg-amber-100 text-[10px] font-bold text-amber-700 dark:bg-amber-900/50 dark:text-amber-300"
            >
              !
            </span>
            Add a Slack channel ID above for reminders to post.
          </p>
        )}
        {remError && (
          <p className="mt-2 text-sm font-medium text-red-600 dark:text-red-400">
            {remError}
          </p>
        )}
      </div>

      {/* Delete confirmation: a separate stacked modal so it reads as a
          deliberate, blocking step (its sets survive, open to everyone). */}
      {confirmingDelete && (
        <Modal
          open
          onClose={() => onConfirmDelete(false)}
          title="Delete team?"
          footer={
            <>
              <Button
                size="sm"
                variant="secondary"
                onClick={() => onConfirmDelete(false)}
                disabled={busy}
              >
                Close
              </Button>
              <Button
                size="sm"
                variant="danger"
                onClick={() => onDelete(team.id)}
                disabled={busy}
              >
                Confirm delete
              </Button>
            </>
          }
        >
          <p className="text-sm text-gray-600 dark:text-gray-400">
            Delete <span className="font-medium">{team.name}</span>? Its sets are
            kept, open to everyone.
          </p>
        </Modal>
      )}
    </Modal>
  );
}
