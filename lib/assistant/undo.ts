// Taking an applied change back. Only where that really puts things as they
// were: an inverse that would lose somebody's "confirmed", their other blocks
// or their seats isn't one, and gets no Undo. Pure, from what was there before
// (and after) to the requests that restore it.
import type { ApiAdminUser, ApiSet, ApiUnavailability } from "../types";
import type { SetChange, TeamChange } from "./protocol";

/** One request, as the app's own buttons send it. */
export interface Call {
  method: "POST" | "PUT" | "PATCH" | "DELETE";
  url: string;
  orgId?: string;
  body?: unknown;
}

/** Nothing puts it back. */
const NONE: Call[] = [];

/** What a team change overwrote, restored. */
export function undoTeam(change: TeamChange, before: ApiAdminUser, orgId: string): Call[] {
  const patch = (body: unknown): Call => ({
    method: "PATCH",
    url: `/api/admin/users/${change.userId}`,
    orgId,
    body,
  });
  const was = "teamId" in change ? before.teams.find((t) => t.id === change.teamId) : undefined;
  switch (change.do) {
    // Their seats have been opened and maybe filled by now.
    case "team.remove":
      return NONE;
    case "team.rename":
      return [patch({ name: before.name })];
    case "team.director":
      return [patch({ isMD: before.isMD })];
    case "team.active":
      return was ? [patch({ teamActive: [{ teamId: was.id, active: was.active !== false }] })] : NONE;
    case "team.join":
      // Already on it: joining only rewrote their roles.
      if (was) return [patch({ teamRoles: [{ teamId: was.id, roles: was.roles }] })];
      return [patch({ teamIds: before.teams.map((t) => t.id) })];
    case "team.roles":
    case "team.leave":
      if (!was) return NONE;
      return [
        patch({
          teamRoles: [{ teamId: was.id, roles: was.roles }],
          teamActive: [{ teamId: was.id, active: was.active !== false }],
        }),
      ];
  }
}

/** A roster edit on a saved set, reversed seat for seat. */
export function undoSeat(
  change: Extract<SetChange, { do: "set.seat" }>,
  before: ApiSet,
  after: ApiSet
): Call[] {
  // The set's director moved with the seat, and a roster edit can't move it back.
  if (before.mdUserId !== after.mdUserId) return NONE;
  const seatOf = (set: ApiSet, userId: string | null) =>
    set.assignments.find((a) => a.role === change.role && a.user.id === userId);
  const was = change.outUserId ? seatOf(before, change.outUserId) : undefined;
  const now = change.inUserId ? seatOf(after, change.inUserId) : undefined;
  // Putting them back would ask someone who had already said yes to say it again.
  if (was && was.status !== "PENDING") return NONE;
  const roster = (body: unknown): Call[] => [
    { method: "PATCH", url: `/api/admin/sets/${change.setId}/roster`, body },
  ];
  if (was && now) return roster({ reassigned: [{ id: now.id, userId: was.user.id }] });
  if (now) return roster({ removed: [now.id] });
  if (was) {
    return roster({
      added: [{ role: was.role, userId: was.user.id, guestTeamId: was.guestTeamId ?? null }],
    });
  }
  return NONE;
}

/**
 * New availability blocks, deleted again. Only when adding them left every
 * older block alone: the server also folds overlapping weekly ones together.
 */
export function undoBlocks(before: ApiUnavailability[], after: ApiUnavailability[]): Call[] {
  const now = new Map(after.map((b) => [b.id, JSON.stringify(b)]));
  if (before.some((b) => now.get(b.id) !== JSON.stringify(b))) return NONE;
  const had = new Set(before.map((b) => b.id));
  return after
    .filter((b) => !had.has(b.id))
    .map((b) => ({ method: "DELETE", url: `/api/availability/${b.id}` }));
}

/** Days in a row as ranges, the way the availability routes take them. */
export function dayRuns(dates: string[]): { start: string; end: string }[] {
  const runs: { start: string; end: string }[] = [];
  for (const date of [...new Set(dates)].sort()) {
    const last = runs.at(-1);
    if (last && nextDay(last.end) === date) last.end = date;
    else runs.push({ start: date, end: date });
  }
  return runs;
}

/** The day after a "YYYY-MM-DD". In UTC, where every day has 24 hours. */
function nextDay(date: string): string {
  return new Date(Date.parse(`${date}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
}
