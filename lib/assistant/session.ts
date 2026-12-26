// One question to the assistant: who is asking, what they may see, and what has
// been shown and suggested so far. Every tool gets this and nothing else, so
// what a person may read or change is decided here once (server only).
//
// THE FENCE. `inView` is the caller's own orgs, clamped by lib/org.ts. A read
// goes through `setsInView` (the calendar's own visibility rule) or `teamFacts`
// (admins of that org only). The model's tool input never widens either.
import { getScopedUser } from "../org";
import { isSuperAdmin } from "../auth";
import { prisma } from "../prisma";
import { visibleSetsFilter } from "../sets";
import { getTeamCatalogs } from "../teamRoleStore";
import { orgMessagingContext } from "../orgIntegration";
import { draftFrom, loadAiContext } from "../aiDraft";
import { buildAiAsk, dateLabel, type AiContext, type AiSet } from "../aiSchedule";
import { APP_TZ } from "../appTz";
import type { NotificationType } from "../notificationPrefs";
import type { TeamRoleDef } from "../teamRoles";
import { Refs } from "./refs";
import type { Asked } from "./request";
import type { AssistantEvent, Change, ScreenActionName, Suggestion } from "./protocol";
import type { TeamFacts } from "./team";

export interface OrgInView {
  id: string;
  name: string;
  isAdmin: boolean;
}

/** The schedule being reviewed, which only this conversation's page has. */
export interface PlanInView {
  /** With the changes suggested so far in place. */
  sets: AiSet[];
  ctx: AiContext;
  /** It, in words, for the model. */
  prompt: string;
}

/** No answer suggests more than this, whatever the model thinks. */
const MAX_SUGGESTIONS = 60;

export class Session {
  readonly refs = new Refs();
  readonly now = new Date();
  /** Moves the page can make, and more once the screen has been moved. */
  readonly can: Set<ScreenActionName>;
  plan: PlanInView | null = null;
  /** Whether the screen moved or a change was suggested: an answer of its own. */
  didSomething = false;
  private readonly told = new Set<string>();
  private suggested = 0;
  private readonly facts = new Map<string, Promise<TeamFacts>>();
  private readonly messaging = new Map<string, Promise<boolean>>();

  constructor(
    readonly me: { id: string; name: string; isSuperAdmin: boolean },
    /** Every org they could switch to. */
    readonly orgs: OrgInView[],
    readonly inView: OrgInView[],
    readonly teams: { id: string; name: string; orgId: string; roles: TeamRoleDef[] }[],
    readonly asked: Asked,
    readonly emit: (event: AssistantEvent) => void
  ) {
    this.can = new Set(asked.can);
    for (const t of teams) this.refs.add("team", t.id, t.name);
    for (const o of orgs) this.refs.add("org", o.id, o.name);
  }

  get adminOrgs(): OrgInView[] {
    return this.inView.filter((o) => o.isAdmin);
  }

  isAdminOf(orgId: string): boolean {
    return this.inView.some((o) => o.id === orgId && o.isAdmin);
  }

  /** `where` for the sets in view that this person may see. */
  setsInView() {
    return {
      AND: [
        { orgId: { in: this.inView.map((o) => o.id) } },
        visibleSetsFilter({ userId: this.me.id, isSuperAdmin: this.me.isSuperAdmin }),
      ],
    };
  }

  /** An org's people and teams. Read once, and only for its admins. */
  teamFacts(org: OrgInView): Promise<TeamFacts> {
    if (!this.isAdminOf(org.id)) throw new Error("teamFacts is for an org's admins");
    let facts = this.facts.get(org.id);
    if (!facts) {
      facts = loadTeamFacts(org, this.teams.filter((t) => t.orgId === org.id));
      this.facts.set(org.id, facts);
    }
    return facts;
  }

  /** Whether a personal message of this kind would really go out in this org. */
  sendsMessages(orgId: string, type: NotificationType): Promise<boolean> {
    const key = `${orgId}:${type}`;
    let sends = this.messaging.get(key);
    if (!sends) {
      sends = orgMessagingContext(orgId, type).then((ctx) => ctx !== null);
      this.messaging.set(key, sends);
    }
    return sends;
  }

  /** Show a change for them to apply. Says the line the model is told. */
  suggest(s: Omit<Suggestion, "id">): string {
    const told = JSON.stringify(s.change satisfies Change);
    if (this.told.has(told)) return `Already suggested: ${s.label}`;
    if (this.suggested >= MAX_SUGGESTIONS) {
      return `Not suggested: ${MAX_SUGGESTIONS} changes is the most for one answer.`;
    }
    this.told.add(told);
    this.suggested++;
    this.didSomething = true;
    this.emit({ type: "change", suggestion: { id: crypto.randomUUID(), ...s } });
    return `Waiting for them to press Apply: ${s.label}${s.warning ? ` (warning shown: ${s.warning})` : ""}`;
  }

  /** Say that something can't be done. Says the line the model is told. */
  refuse(why: string): string {
    if (!this.told.has(why)) this.emit({ type: "refused", text: why });
    this.told.add(why);
    return `Can't be done: ${why}`;
  }
}

/**
 * Everything one question needs, or the reason it can't be asked. The caller is
 * read from the session cookie or the iPhone app's token; an access key is not
 * accepted.
 */
export async function openSession(
  asked: Asked,
  emit: (event: AssistantEvent) => void
): Promise<Session | { error: string; status: number }> {
  const viewer = await getScopedUser(asked.orgId);
  if (!viewer) return { error: "Unauthorized", status: 401 };
  const { user, scope } = viewer;
  const superAdmin = isSuperAdmin(user.email);
  const [me, memberships, scoped, teams] = await Promise.all([
    prisma.user.findUnique({ where: { id: user.id }, select: { name: true } }),
    prisma.orgMembership.findMany({
      where: { userId: user.id },
      select: { isAdmin: true, org: { select: { id: true, name: true } } },
      orderBy: { org: { name: "asc" } },
    }),
    prisma.org.findMany({
      where: { id: { in: scope } },
      select: { id: true, name: true },
      orderBy: { name: "asc" },
    }),
    prisma.team.findMany({
      where: { orgId: { in: scope } },
      select: { id: true, name: true, orgId: true },
      orderBy: { name: "asc" },
    }),
  ]);
  if (!me || scoped.length === 0) return { error: "That isn't one of your organizations.", status: 403 };

  const mine = memberships.map((m) => ({ ...m.org, isAdmin: superAdmin || m.isAdmin }));
  const inView = scoped.map((o) => mine.find((m) => m.id === o.id) ?? { ...o, isAdmin: superAdmin });
  const catalogs = await getTeamCatalogs(teams.map((t) => t.id));
  const session = new Session(
    { id: user.id, name: me.name, isSuperAdmin: superAdmin },
    // A platform owner may be looking at an org they never joined.
    [...mine, ...inView.filter((o) => !mine.some((m) => m.id === o.id))],
    inView,
    teams.map((t) => ({ ...t, roles: catalogs.get(t.id) ?? [] })),
    asked,
    emit
  );
  if (asked.plan) await openPlan(session, asked.plan);
  return session;
}

/** Read the schedule under review, when there is one and it's theirs to edit. */
async function openPlan(s: Session, plan: NonNullable<Asked["plan"]>): Promise<void> {
  const org = s.adminOrgs.find((o) => o.id === plan.orgId);
  const sets = org && draftFrom(plan.sets);
  const ctx = sets && (await loadAiContext(org.id, sets));
  if (!ctx) return;
  const ask = buildAiAsk(sets, ctx, true);
  const nameOf = (id: string) => ctx.people.find((p) => p.id === id)?.name ?? "someone";
  // In the order they were numbered, so each gets the same short name here.
  for (const id of ask.people.values()) s.refs.add("person", id, nameOf(id));
  for (const key of ask.sets.values()) {
    const at = sets.find((x) => x.key === key)?.startsAt ?? "";
    s.refs.add("plan", key, dateLabel(new Date(at), ctx.timeZone ?? APP_TZ));
  }
  s.plan = { sets, ctx, prompt: ask.prompt };
}

async function loadTeamFacts(org: OrgInView, teams: Session["teams"]): Promise<TeamFacts> {
  const orgId = org.id;
  const [users, upcoming] = await Promise.all([
    prisma.user.findMany({
      where: { memberships: { some: { orgId } } },
      select: {
        id: true,
        name: true,
        isMD: true,
        memberships: { where: { orgId }, select: { isAdmin: true } },
        teamMembers: {
          where: { team: { orgId } },
          select: { teamId: true, roles: true, active: true },
        },
      },
      orderBy: { name: "asc" },
    }),
    // One row per person and set, so two roles on one set count once.
    prisma.assignment.findMany({
      where: { set: { orgId, startsAt: { gte: new Date() } } },
      select: { userId: true, setId: true },
      distinct: ["userId", "setId"],
    }),
  ]);
  const counts = new Map<string, number>();
  for (const a of upcoming) counts.set(a.userId, (counts.get(a.userId) ?? 0) + 1);
  return {
    orgId,
    orgName: org.name,
    teams,
    people: users.map((u) => ({
      id: u.id,
      name: u.name,
      isMD: u.isMD,
      isAdmin: u.memberships[0]?.isAdmin ?? false,
      upcoming: counts.get(u.id) ?? 0,
      teams: u.teamMembers,
    })),
  };
}
