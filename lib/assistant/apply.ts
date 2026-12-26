// Doing a change the person pressed Apply on: the same requests, in the same
// order, that the app's own buttons send, so every permission check, message
// and calendar invite happens exactly as it would by hand. Nothing here decides
// whether a change is allowed. Each one resolves to the requests that would
// undo it (lib/assistant/undo.ts; empty = it can't be), or throws the reason.
//
// Changes to a schedule being reviewed aren't here: they are staged by the
// review itself (components/assistant/screens/review.ts).
import type { ApiAdminUser, ApiSet, ApiTeam, ApiUnavailability } from "../types";
import { orgHeaders } from "../api";
import { allDayBlockedDays, FULL_DAY_MIN } from "../availability";
import type { AdminChange, Change, MyChange, PlanChange, SetChange, TeamChange } from "./protocol";
import { dayRuns, undoBlocks, undoSeat, undoTeam, type Call } from "./undo";

export type SavedChange = Exclude<Change, PlanChange>;

/** Which orgs a change that doesn't name one can be about. */
export interface ApplyScope {
  /** The one to use when nothing says otherwise. */
  orgId: string;
  /** Every org this person administers. */
  adminOrgIds: string[];
}

/** An answer that wasn't a yes, with the server's own words for it. */
class Refused extends Error {
  constructor(
    message: string,
    readonly status: number
  ) {
    super(message);
  }
}

/** Send one request and read the answer. */
export async function send<T = unknown>(call: Call | { method: "GET"; url: string; orgId?: string }): Promise<T> {
  const body = "body" in call ? call.body : undefined;
  const res = await fetch(call.url, {
    method: call.method,
    headers: {
      ...(body !== undefined && { "Content-Type": "application/json" }),
      ...(call.orgId && orgHeaders(call.orgId)),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  }).catch(() => {
    throw new Refused("Couldn't reach the server.", 0);
  });
  const data = await res.json().catch(() => null);
  if (!res.ok) throw new Refused(data?.error ?? "That didn't go through.", res.status);
  return data as T;
}

/** Read something, the short way. */
const read = <T>(url: string, orgId?: string) => send<T>({ method: "GET", url, orgId });

/** Do it. Resolves to how to undo it. */
export function applyChange(change: SavedChange, scope: ApplyScope): Promise<Call[]> {
  if (change.do.startsWith("team.")) return applyTeam(change as TeamChange, scope);
  if (change.do.startsWith("set.")) return applySet(change as SetChange);
  if (change.do.startsWith("my.")) return applyMine(change as MyChange);
  return applyAdmin(change as AdminChange, scope);
}

/** The Team page's edits, each on top of where that person stands right now. */
async function applyTeam(change: TeamChange, scope: ApplyScope): Promise<Call[]> {
  let orgId = scope.orgId;
  if ("teamId" in change) {
    const team = (await read<ApiTeam[]>("/api/teams")).find((t) => t.id === change.teamId);
    if (!team) throw new Refused("That team is gone.", 404);
    orgId = team.orgId ?? orgId;
  }
  const person = (await read<ApiAdminUser[]>("/api/admin/users", orgId)).find(
    (u) => u.id === change.userId
  );
  if (!person) throw new Refused("They aren't in this organization.", 404);
  const url = `/api/admin/users/${change.userId}`;
  if (change.do === "team.remove") await send({ method: "DELETE", url, orgId });
  else await send({ method: "PATCH", url, orgId, body: teamBody(change, person) });
  return undoTeam(change, person, orgId);
}

/** What the member route takes for one team edit. It wants whole lists. */
function teamBody(change: Exclude<TeamChange, { do: "team.remove" }>, person: ApiAdminUser) {
  switch (change.do) {
    case "team.rename":
      return { name: change.name };
    case "team.director":
      return { isMD: change.on };
    case "team.active":
      return { teamActive: [{ teamId: change.teamId, active: change.active }] };
    case "team.join":
      return { teamRoles: [{ teamId: change.teamId, roles: change.roles }] };
    case "team.leave":
      return { teamIds: person.teams.map((t) => t.id).filter((id) => id !== change.teamId) };
    case "team.roles": {
      const had = person.teams.find((t) => t.id === change.teamId)?.roles ?? [];
      const roles = [...new Set([...had, ...change.add])].filter((r) => !change.remove.includes(r));
      return { teamRoles: [{ teamId: change.teamId, roles }] };
    }
  }
}

/** Edits to sets on the calendar. */
async function applySet(change: SetChange): Promise<Call[]> {
  if (change.do === "set.create") {
    const { teamId, startsAt, durationMinutes, label } = change;
    const set = await send<{ id: string }>({
      method: "POST",
      url: "/api/sets",
      body: { teamId, startsAt, durationMinutes, label },
    });
    return [{ method: "DELETE", url: `/api/sets/${set.id}` }];
  }
  const url = `/api/sets/${change.setId}`;
  if (change.do === "set.delete") {
    await send({ method: "DELETE", url });
    return [];
  }
  const before = await read<ApiSet>(url);
  switch (change.do) {
    case "set.edit": {
      const { do: _do, setId: _setId, ...fields } = change;
      await send({ method: "PATCH", url, body: fields });
      const { startsAt, durationMinutes, label } = before;
      return [{ method: "PATCH", url, body: { startsAt, durationMinutes, label } }];
    }
    case "set.seat": {
      await send({ method: "PATCH", url: `/api/admin/sets/${change.setId}/roster`, body: seatBody(change, before) });
      return undoSeat(change, before, await read<ApiSet>(url));
    }
    case "set.songs": {
      const songs = (before.songs ?? []).map(({ title, key }) => ({ title, key }));
      await send({ method: "PUT", url: `${url}/songs`, body: { songs: change.songs } });
      return [{ method: "PUT", url: `${url}/songs`, body: { songs } }];
    }
    case "set.practice": {
      const { startsAt, endsAt } = change;
      const made = await send<{ id: string }>({
        method: "POST",
        url: `${url}/practices`,
        body: { startsAt, endsAt },
      });
      return [{ method: "DELETE", url: `${url}/practices/${made.id}` }];
    }
    case "set.practice-delete": {
      const was = before.practices?.find((p) => p.id === change.practiceId);
      await send({ method: "DELETE", url: `${url}/practices/${change.practiceId}` });
      if (!was) return [];
      return [
        {
          method: "POST",
          url: `${url}/practices`,
          body: { startsAt: was.startsAt, endsAt: was.endsAt },
        },
      ];
    }
  }
}

/** One seat's edit as the roster route takes it, against the set as it is. */
function seatBody(change: Extract<SetChange, { do: "set.seat" }>, set: ApiSet) {
  const { role, outUserId, inUserId } = change;
  if (!outUserId) return { added: [{ role, userId: inUserId }] };
  const seat = set.assignments.find((a) => a.role === role && a.user.id === outUserId);
  if (!seat) throw new Refused("That seat has changed since.", 409);
  return inUserId ? { reassigned: [{ id: seat.id, userId: inUserId }] } : { removed: [seat.id] };
}

/** The person's own seats and availability. */
async function applyMine(change: MyChange): Promise<Call[]> {
  const seat = (id: string, body: unknown): Call => ({
    method: "PATCH",
    url: `/api/assignments/${id}`,
    body,
  });
  switch (change.do) {
    case "my.confirm":
      for (const id of change.assignmentIds) await send(seat(id, { action: "confirm" }));
      return [];
    case "my.cover": {
      const id = change.assignmentId;
      const mine = await read<{ id: string; status: string }[]>("/api/assignments");
      const was = mine.find((a) => a.id === id)?.status;
      await send(seat(id, { action: "requestSwap", reason: change.reason }));
      const back = [seat(id, { action: "cancelSwap" })];
      if (was === "PENDING") return back;
      // Taking the request back leaves a seat unconfirmed, so say yes again.
      return was === "CONFIRMED" ? [...back, seat(id, { action: "confirm" })] : [];
    }
    case "my.cover-cancel":
      await send(seat(change.assignmentId, { action: "cancelSwap" }));
      return [];
    case "my.take":
      await send({ method: "POST", url: `/api/swaps/${change.assignmentId}/take` });
      return [];
    case "my.free":
      for (const { start, end } of dayRuns(change.dates)) {
        await send({
          method: "POST",
          url: "/api/availability/block-days",
          body: { start, end, blocked: false },
        });
      }
      return [];
    case "my.block":
    case "my.block-weekly": {
      const before = await myBlocks();
      await addBlocks(change, before);
      return undoBlocks(before, await myBlocks());
    }
  }
}

/** My blocks as they stand. */
async function myBlocks(): Promise<ApiUnavailability[]> {
  return (await read<{ entries: ApiUnavailability[] }>("/api/availability")).entries;
}

/** Block days, or a weekday every week. */
async function addBlocks(
  change: Extract<MyChange, { do: "my.block" | "my.block-weekly" }>,
  before: ApiUnavailability[]
): Promise<void> {
  const { startMinute, endMinute } = change;
  const post = (body: unknown) => send({ method: "POST", url: "/api/availability", body });
  if (change.do === "my.block-weekly") {
    await post({
      type: "RECURRING",
      blocks: change.daysOfWeek.map((dayOfWeek) => ({
        dayOfWeek,
        startMinute,
        endMinute,
        startDate: null,
        endDate: change.until,
      })),
    });
    return;
  }
  // A day already blocked from end to end would only gain a second row.
  const taken = allDayBlockedDays(before);
  const dates = change.dates.filter((d) => !taken.has(d));
  if (dates.length === 0) throw new Refused("Already blocked.", 409);
  for (const { start, end } of dayRuns(dates)) {
    await post({
      type: "SPECIFIC",
      date: start,
      endDate: end === start ? undefined : end,
      windows: [{ startMinute, endMinute: Math.min(endMinute, FULL_DAY_MIN) }],
    });
  }
}

/** Approvals and availability requests. None of them can be unsaid. */
async function applyAdmin(change: AdminChange, scope: ApplyScope): Promise<Call[]> {
  if (change.do === "admin.request") {
    const { orgId, name, startDate, endDate, teamIds } = change;
    await send({
      method: "POST",
      url: "/api/admin/availability-request",
      orgId,
      body: { name, startDate, endDate, ...(teamIds.length > 0 && { teamIds }) },
    });
    return [];
  }
  const callFor = (orgId: string): Call =>
    change.do === "admin.decide"
      ? {
          method: "POST",
          url: "/api/admin/approvals",
          orgId,
          body: { kind: change.kind, id: change.id, action: change.approve ? "approve" : "reject" },
        }
      : {
          method: "POST",
          url: `/api/admin/availability-request/${change.requestId}/remind`,
          orgId,
        };
  // Its id belongs to one org and says not found in the others.
  const orgIds = [...new Set([scope.orgId, ...scope.adminOrgIds])];
  for (const [i, orgId] of orgIds.entries()) {
    try {
      await send(callFor(orgId));
      return [];
    } catch (err) {
      const elsewhere = err instanceof Refused && err.status === 404 && i < orgIds.length - 1;
      if (!elsewhere) throw err;
    }
  }
  return [];
}
