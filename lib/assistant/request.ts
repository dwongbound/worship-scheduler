// The body of POST /api/assistant, checked and cut to size. It comes from a
// browser, so none of it is trusted: the org is clamped by the route, the plan
// is read by lib/aiDraft.ts, and the words are only ever words.
import { oneLine } from "../aiSchedule";
import type { AiOpening } from "../aiConversation";
import type { ChatTurn, ScreenActionName } from "./protocol";

const MAX_TURNS = 12;
const MAX_ASKED = 1_000;
const MAX_ANSWERED = 2_000;
const MAX_ABOUT_LINES = 60;
const MAX_ABOUT_LINE = 400;

/** Every move there is, so an unknown one in a request is dropped. */
export const SCREEN_MOVES: ScreenActionName[] = [
  "go",
  "org",
  "date",
  "view",
  "filter",
  "open-set",
  "open-person",
  "point",
  "close",
  "preview",
  "group",
  "auto-schedule",
];

export interface Asked {
  orgId: string;
  path: string;
  about: string[];
  can: ScreenActionName[];
  /** The schedule under review and the org it's for, still unread. */
  plan: { orgId: string; sets: unknown } | null;
  /** Starts and ends with the person. */
  turns: AiOpening["turns"];
}

/** The request, or null when there's no question in it. */
export function parseRequest(raw: unknown): Asked | null {
  if (!raw || typeof raw !== "object") return null;
  const { orgId, screen, turns } = raw as Record<string, unknown>;
  const conversation = parseTurns(turns);
  if (!conversation) return null;
  const s = (screen && typeof screen === "object" ? screen : {}) as Record<string, unknown>;
  const org = typeof orgId === "string" && orgId ? orgId : "all";
  const plan = (s.plan && typeof s.plan === "object" ? s.plan : null) as Record<
    string,
    unknown
  > | null;
  return {
    orgId: org,
    path: typeof s.path === "string" ? oneLine(s.path).slice(0, 100) : "",
    about: (Array.isArray(s.about) ? s.about : [])
      .filter((l) => typeof l === "string")
      .slice(0, MAX_ABOUT_LINES)
      .map((l) => oneLine(l).slice(0, MAX_ABOUT_LINE)),
    can: SCREEN_MOVES.filter((m) => Array.isArray(s.can) && s.can.includes(m)),
    plan: plan && {
      orgId: typeof plan.orgId === "string" ? plan.orgId : org,
      sets: plan.sets,
    },
    turns: conversation,
  };
}

/** One turn, or nothing when it isn't one. */
function parseTurn(raw: unknown): ChatTurn[] {
  const t = raw as Partial<ChatTurn> | null;
  if (typeof t?.text !== "string" || (t.from !== "person" && t.from !== "assistant")) return [];
  const max = t.from === "person" ? MAX_ASKED : MAX_ANSWERED;
  const changes = (Array.isArray(t.changes) ? t.changes : [])
    .filter((c) => typeof c?.label === "string" && typeof c.outcome === "string")
    .slice(0, 60)
    .map((c) => ({ label: oneLine(c.label).slice(0, 300), outcome: c.outcome }));
  return [{ from: t.from, text: t.text.trim().slice(0, max), changes }];
}

/**
 * The conversation so far, or null when it doesn't end with a question. What
 * became of the changes an answer suggested is told at the top of the message
 * after it, in the app's voice: it happened between the two.
 */
function parseTurns(raw: unknown): Asked["turns"] | null {
  if (!Array.isArray(raw)) return null;
  const turns = raw.slice(-MAX_TURNS).flatMap(parseTurn);
  const last = turns.at(-1);
  if (last?.from !== "person" || !last.text) return null;

  const out: Asked["turns"] = [];
  let news = "";
  for (const t of turns) {
    let text = t.text;
    if (t.from === "assistant") {
      news = outcomes(t.changes ?? []);
      text ||= "(No words, only suggested changes.)";
    } else if (news) {
      text = `${news}\n\n${text}`;
      news = "";
    }
    const before = out.at(-1);
    // Claude wants the two sides to take turns, starting with the person.
    if (before?.from === t.from) before.text += `\n\n${text}`;
    else if (before || t.from === "person") out.push({ from: t.from, text });
  }
  return out;
}

const OUTCOMES: Record<string, string> = {
  applied: "Applied",
  dismissed: "Not applied",
  failed: "Failed when applied",
  undone: "Applied, then undone",
};

/** "[App: what became of the changes you suggested. Applied: …]" */
function outcomes(changes: NonNullable<ChatTurn["changes"]>): string {
  const groups = Object.entries(OUTCOMES).flatMap(([outcome, words]) => {
    const labels = changes.filter((c) => c.outcome === outcome).map((c) => c.label);
    return labels.length > 0 ? [`${words}: ${labels.join("; ")}.`] : [];
  });
  return groups.length > 0
    ? `[App: what became of the changes you suggested. ${groups.join(" ")}]`
    : "";
}
