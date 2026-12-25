// GET /api/admin/ai-schedule — { ready }: whether an AI key is set, so the
//   buttons only wear the AI mark when pressing them really uses it.
// POST /api/admin/ai-schedule — the AI half of Auto schedule. Body:
//   { sets: AiSet[] }: the draft the rules engine just made (lib/aiSchedule.ts).
// Answers { edits, report }: the seats to change, already checked against
// availability, roles, locks and the required rules, and what the AI weighed
// up. Writes NO roster: the caller lays the edits over its own staged copy, and
// they're saved the way any other edit there is.
//
// Only the draft comes from the browser. People, roles, availability, bookings
// and rules are read here, so a doctored body can't get anyone seated somewhere
// they couldn't be, or read another org's people.
//
// Org admins only (x-org-id, re-checked against the db). 503 when no AI key is
// set, 502 with a readable `error` when the AI couldn't answer.
import { NextRequest, NextResponse } from "next/server";
import { aiConfigured, askAi } from "@/lib/aiClient";
import {
  AI_ANSWER_SCHEMA,
  AI_MAX_SETS,
  AI_SYSTEM_PROMPT,
  applyAiAnswer,
  buildAiAsk,
  parseAiAnswer,
  type AiContext,
  type AiSet,
} from "@/lib/aiSchedule";
import { requireOrgAdmin } from "@/lib/org";
import { prisma } from "@/lib/prisma";
import { schedulableRolesByTeam } from "@/lib/roster";
import { ruleNamesFrom } from "@/lib/ruleNames";
import { loadOrgRules, ruleContext, ruleEditorOptions } from "@/lib/schedulingRuleStore";
import { getTeamCatalogs } from "@/lib/teamRoleStore";

// The model thinks before it answers; a quarter's plan can take a minute or more.
export const maxDuration = 300;

const str = (v: unknown): v is string => typeof v === "string" && v.length > 0 && v.length <= 200;

/** Seats from the body, keeping only well-formed ones. */
const seatsFrom = (raw: unknown) =>
  (Array.isArray(raw) ? raw : []).slice(0, 200).flatMap((a) =>
    str(a?.userId) && str(a?.role)
      ? [{ userId: a.userId as string, role: a.role as string, locked: a.locked === true }]
      : []
  );

/** The draft from the body, or null when it isn't one. */
function draftFrom(raw: unknown): AiSet[] | null {
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > AI_MAX_SETS) return null;
  const sets: AiSet[] = [];
  for (const s of raw) {
    const minutes = Number(s?.durationMinutes);
    if (!str(s?.key) || !str(s.startsAt) || Number.isNaN(Date.parse(s.startsAt))) return null;
    if (!Number.isFinite(minutes) || minutes <= 0) return null;
    const shape = s.slotCapacities;
    sets.push({
      key: s.key,
      setId: str(s.setId) ? s.setId : null,
      startsAt: new Date(s.startsAt).toISOString(),
      durationMinutes: minutes,
      label: str(s.label) ? s.label : null,
      teamId: str(s.teamId) ? s.teamId : null,
      templateId: str(s.templateId) ? s.templateId : null,
      requiresMD: s.requiresMD === true,
      slotCapacities:
        shape && typeof shape === "object" && !Array.isArray(shape)
          ? Object.fromEntries(
              Object.entries(shape as Record<string, unknown>).flatMap(([k, n]) =>
                typeof n === "number" && n >= 0 && n <= 50 ? [[k, n]] : []
              )
            )
          : null,
      seats: seatsFrom(s.seats),
      guestSeats: seatsFrom(s.guestSeats).map(({ userId, role }) => ({ userId, role })),
      editable: s.editable === true,
    });
  }
  return sets;
}

export async function GET(req: NextRequest) {
  if (!(await requireOrgAdmin(req))) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }
  return NextResponse.json({ ready: aiConfigured() });
}

export async function POST(req: NextRequest) {
  const admin = await requireOrgAdmin(req);
  if (!admin) return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  if (!aiConfigured()) {
    return NextResponse.json({ error: "AI isn't connected yet." }, { status: 503 });
  }

  const body = await req.json().catch(() => null);
  const sets = draftFrom(body?.sets);
  if (!sets) {
    return NextResponse.json(
      { error: `AI can take between 1 and ${AI_MAX_SETS} sets at once.` },
      { status: 400 }
    );
  }

  const orgId = admin.orgId;
  const teamIds = [...new Set(sets.flatMap((s) => (s.teamId ? [s.teamId] : [])))];
  const times = sets.map((s) => Date.parse(s.startsAt));
  const [teamsHere, users, rules, options] = await Promise.all([
    prisma.team.count({ where: { orgId, id: { in: teamIds } } }),
    prisma.user.findMany({
      where: { memberships: { some: { orgId } } },
      select: {
        id: true,
        name: true,
        isMD: true,
        teamMembers: {
          where: { team: { orgId } },
          select: { teamId: true, roles: true, active: true },
        },
      },
      orderBy: { name: "asc" },
    }),
    loadOrgRules(orgId),
    ruleEditorOptions(orgId),
  ]);
  if (teamsHere !== teamIds.length) {
    return NextResponse.json({ error: "One of those teams isn't in this org." }, { status: 400 });
  }
  const [unavailability, catalogs, around] = await Promise.all([
    // Busy blocks belong to the person, not the org, like everywhere else.
    prisma.unavailability.findMany({ where: { userId: { in: users.map((u) => u.id) } } }),
    getTeamCatalogs(teamIds),
    ruleContext(orgId, rules, new Date(Math.min(...times)), new Date(Math.max(...times))),
  ]);

  const ctx: AiContext = {
    people: users.map((u) => ({
      id: u.id,
      name: u.name,
      isMD: u.isMD,
      rolesByTeam: schedulableRolesByTeam(u.teamMembers),
    })),
    unavailability,
    rules,
    catalogs,
    names: ruleNamesFrom(options),
    bookings: around.periodBookings,
    fixedSets: around.fixedSets,
  };
  const ask = buildAiAsk(sets, ctx);
  const result = await askAi({
    orgId,
    kind: "schedule",
    system: AI_SYSTEM_PROMPT,
    prompt: ask.prompt,
    schema: AI_ANSWER_SCHEMA,
    signal: req.signal,
  });
  if (!result.ok) return NextResponse.json({ error: result.error }, { status: 502 });

  const answer = parseAiAnswer(result.text);
  if (!answer) {
    return NextResponse.json(
      { error: "AI's answer couldn't be read. Try again." },
      { status: 502 }
    );
  }
  return NextResponse.json(applyAiAnswer(answer, ask, sets, ctx));
}
