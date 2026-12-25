// POST /api/admin/assistant — one message to the assistant in the corner. Body:
//   { view: "plan", sets: AiSet[], turns } or { view: "team", turns }
// Answers { reply, suggestions, refused } (lib/assistant.ts). CHANGES NOTHING:
// the suggestions are applied by the page, after the admin says yes, through the
// same paths its own buttons use.
//
// Org admins only (x-org-id, re-checked against the db). 503 when no AI is set
// up, 502 with a readable `error` when it couldn't answer.
import { NextRequest, NextResponse } from "next/server";
import { aiConfigured, askAi } from "@/lib/aiClient";
import { draftFrom, loadAiContext } from "@/lib/aiDraft";
import { AI_MAX_SETS, buildAiAsk } from "@/lib/aiSchedule";
import {
  buildTeamAsk,
  checkPlanAnswer,
  checkTeamAnswer,
  parseAssistantAnswer,
  parseTurns,
  PLAN_ANSWER_SCHEMA,
  PLAN_SYSTEM_PROMPT,
  planPrompt,
  TEAM_ANSWER_SCHEMA,
  TEAM_SYSTEM_PROMPT,
  type TeamFacts,
} from "@/lib/assistant";
import { requireOrgAdmin } from "@/lib/org";
import { prisma } from "@/lib/prisma";
import { getTeamCatalogs } from "@/lib/teamRoleStore";

export const maxDuration = 120;

const refuse = (error: string, status: number) => NextResponse.json({ error }, { status });

/** The Team page's facts, for this org only. */
async function loadTeamFacts(orgId: string, me: string): Promise<TeamFacts> {
  const [teams, users, upcoming] = await Promise.all([
    prisma.team.findMany({
      where: { orgId },
      select: { id: true, name: true },
      orderBy: { name: "asc" },
    }),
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
  const catalogs = await getTeamCatalogs(teams.map((t) => t.id));
  const counts = new Map<string, number>();
  for (const a of upcoming) counts.set(a.userId, (counts.get(a.userId) ?? 0) + 1);
  return {
    me,
    teams: teams.map((t) => ({ ...t, roles: catalogs.get(t.id) ?? [] })),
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

export async function POST(req: NextRequest) {
  const admin = await requireOrgAdmin(req);
  if (!admin) return refuse("Forbidden", 403);
  if (!aiConfigured()) return refuse("AI isn't connected yet.", 503);

  const body = await req.json().catch(() => null);
  const turns = parseTurns(body?.turns);
  if (!turns) return refuse("Type a message first.", 400);
  const { orgId } = admin;
  const ask = (system: string, prompt: string, schema: Record<string, unknown>) =>
    askAi({ orgId, kind: "chat", system, prompt, schema, signal: req.signal });
  const unreadable = "AI's answer couldn't be read. Try again.";

  if (body.view === "plan") {
    const sets = draftFrom(body.sets);
    if (!sets) return refuse(`The assistant can take between 1 and ${AI_MAX_SETS} sets at once.`, 400);
    const ctx = await loadAiContext(orgId, sets);
    if (!ctx) return refuse("One of those teams isn't in this org.", 400);
    const plan = buildAiAsk(sets, ctx, true);
    const result = await ask(PLAN_SYSTEM_PROMPT, planPrompt(plan, turns), PLAN_ANSWER_SCHEMA);
    if (!result.ok) return refuse(result.error, 502);
    const answer = parseAssistantAnswer(result.text);
    if (!answer) return refuse(unreadable, 502);
    return NextResponse.json(checkPlanAnswer(answer, plan, sets, ctx));
  }

  if (body.view === "team") {
    const facts = await loadTeamFacts(orgId, admin.user.id);
    const team = buildTeamAsk(facts, turns);
    const result = await ask(TEAM_SYSTEM_PROMPT, team.prompt, TEAM_ANSWER_SCHEMA);
    if (!result.ok) return refuse(result.error, 502);
    const answer = parseAssistantAnswer(result.text);
    if (!answer) return refuse(unreadable, 502);
    return NextResponse.json(checkTeamAnswer(answer, team, facts));
  }

  return refuse("The assistant doesn't work on that page yet.", 400);
}
