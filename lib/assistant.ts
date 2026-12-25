// The AI chat assistant, the pure half (shared by the browser and the server).
//
// How it works, end to end:
//   1. A screen registers itself with components/AssistantProvider.tsx: what it
//      is, a SNAPSHOT of what it's showing (JSON, people and sets as short refs
//      like p3 / s2, never ids or emails), and the ACTIONS it can take, each
//      with a typed parameter list (AssistantActionDef).
//   2. The admin types a question. The browser posts the conversation, the
//      snapshot and the action list to POST /api/assistant.
//   3. The server asks the configured AI (lib/aiScheduleClient.ts callAi, any
//      provider) for JSON matching assistantOutputSchema: a reply in words plus
//      the actions it proposes. sanitizeAssistantOutput drops anything that
//      doesn't fit the screen's own action list.
//   4. The panel shows the reply and the proposed changes as a card, worded by
//      the SCREEN (not by the AI). Nothing changes until the admin presses
//      Apply; then the screen runs the actions itself, through its own checks,
//      and the result goes back into the conversation.
//
// So the AI can only ever propose what the screen offers, can't see data the
// screen didn't hand it, and can't change anything without a human click.

/** One parameter of an action. Strings may be limited to `enum`. */
export interface AssistantParam {
  type: "string" | "boolean" | "string[]";
  description: string;
  enum?: string[];
}

/** One thing a screen lets the assistant propose. */
export interface AssistantActionDef {
  name: string;
  description: string;
  params: Record<string, AssistantParam>;
  /** Hard to undo (a real delete): the confirm card says so in red. */
  destructive?: boolean;
}

/** An action as proposed by the AI, after sanitizing. */
export interface AssistantAction {
  name: string;
  params: Record<string, string | boolean | string[]>;
}

export interface AssistantOutput {
  reply: string;
  actions: AssistantAction[];
}

/** What the browser sends to POST /api/assistant. */
export interface AssistantRequestBody {
  view: { name: string; about: string };
  state: unknown;
  actions: AssistantActionDef[];
  messages: { role: "user" | "assistant"; content: string }[];
}

// Limits, checked by the route. They keep one request's cost bounded.
export const ASSISTANT_MAX_MESSAGES = 30;
export const ASSISTANT_MAX_MESSAGE_CHARS = 4000;
export const ASSISTANT_MAX_STATE_CHARS = 150_000;
export const ASSISTANT_MAX_ACTIONS = 25;
export const ASSISTANT_MAX_REPLY_CHARS = 4000;

export const ASSISTANT_SYSTEM_PROMPT = `You are the assistant built into TapWorship, an app that schedules church worship teams. You are talking with an admin of their org.

Every message from the admin comes with the screen they are looking at: <screen> says what it is, <data> is what it currently shows (as JSON), and <actions> lists the changes you can propose on it.

How to answer:
- Answer from <data>. If something isn't there, say so. Never invent people, sets, teams or roles.
- To change something, put actions in "actions", using only refs that appear in <data> (like "s2" or "p7") and role keys exactly as written there. Nothing happens until the admin presses Apply, so in "reply" say briefly what you are proposing and why. Never say a change is done before you are told it was applied.
- Messages starting "[Applied]" report what actually happened after the admin pressed Apply. Trust them over your earlier proposal.
- If a request is ambiguous (two people with the same name, an unclear date), ask a short question and propose no actions.
- When asked to keep things fair or spread out, check the data (who plays how often, and how close together) and say what you checked. If a request conflicts with that, say so plainly and let the admin decide.
- People marked unavailable for a set can still be seated, but warn the admin when you do it.
- Keep "reply" short: a sentence or two, or a few lines starting with "- ". Plain text, no markdown headings or tables. Refer to people and sets by name and date, never by ref.
- Only help with this app and the screen's data. Politely decline anything else.`;

/** The answer's JSON Schema: a reply, plus actions drawn ONLY from `defs`. */
export function assistantOutputSchema(defs: AssistantActionDef[]): Record<string, unknown> {
  const reply = { type: "string", description: "What to tell the admin." };
  if (defs.length === 0) {
    return {
      type: "object",
      properties: { reply },
      required: ["reply"],
      additionalProperties: false,
    };
  }
  const variant = (d: AssistantActionDef) => ({
    type: "object",
    properties: {
      name: { type: "string", enum: [d.name] },
      params: {
        type: "object",
        properties: Object.fromEntries(
          Object.entries(d.params).map(([key, p]) => [key, paramSchema(p)])
        ),
        required: Object.keys(d.params),
        additionalProperties: false,
      },
    },
    required: ["name", "params"],
    additionalProperties: false,
  });
  return {
    type: "object",
    properties: {
      reply,
      actions: {
        type: "array",
        description: "Changes to propose. Empty when only answering.",
        items: defs.length === 1 ? variant(defs[0]) : { anyOf: defs.map(variant) },
      },
    },
    required: ["reply", "actions"],
    additionalProperties: false,
  };
}

function paramSchema(p: AssistantParam): Record<string, unknown> {
  if (p.type === "boolean") return { type: "boolean", description: p.description };
  if (p.type === "string[]") {
    return {
      type: "array",
      description: p.description,
      items: p.enum ? { type: "string", enum: p.enum } : { type: "string" },
    };
  }
  return p.enum
    ? { type: "string", enum: p.enum, description: p.description }
    : { type: "string", description: p.description };
}

/**
 * Keep only what fits: a string reply, and actions whose name is one of the
 * screen's and whose params are all there with the right types. A provider
 * that can't enforce the schema (lib/aiProviders/openaiCompatible.ts steps
 * down to plain JSON) is what makes this necessary.
 */
export function sanitizeAssistantOutput(
  raw: unknown,
  defs: AssistantActionDef[]
): AssistantOutput {
  const obj = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const reply =
    typeof obj.reply === "string" ? obj.reply.trim().slice(0, ASSISTANT_MAX_REPLY_CHARS) : "";
  const byName = new Map(defs.map((d) => [d.name, d]));
  const actions: AssistantAction[] = [];
  for (const a of Array.isArray(obj.actions) ? obj.actions : []) {
    if (actions.length >= ASSISTANT_MAX_ACTIONS) break;
    if (!a || typeof a !== "object") continue;
    const { name, params } = a as { name?: unknown; params?: unknown };
    const def = typeof name === "string" ? byName.get(name) : undefined;
    if (!def || !params || typeof params !== "object") continue;
    const clean = cleanParams(params as Record<string, unknown>, def);
    if (clean) actions.push({ name: def.name, params: clean });
  }
  return { reply, actions };
}

function cleanParams(
  params: Record<string, unknown>,
  def: AssistantActionDef
): AssistantAction["params"] | null {
  const out: AssistantAction["params"] = {};
  for (const [key, spec] of Object.entries(def.params)) {
    const v = params[key];
    if (spec.type === "boolean") {
      if (typeof v !== "boolean") return null;
      out[key] = v;
    } else if (spec.type === "string[]") {
      if (!Array.isArray(v) || !v.every((x) => typeof x === "string")) return null;
      if (spec.enum && !v.every((x) => spec.enum!.includes(x))) return null;
      out[key] = v;
    } else {
      if (typeof v !== "string" || !v) return null;
      if (spec.enum && !spec.enum.includes(v)) return null;
      out[key] = v;
    }
  }
  return out;
}

/** The text of the admin's latest turn: the screen, its data, its actions, then the question. */
export function assistantTurn(body: AssistantRequestBody, question: string): string {
  const actionLines = body.actions.length
    ? body.actions
        .map((a) => {
          const params = Object.entries(a.params)
            .map(([k, p]) => `${k} (${p.type}): ${p.description}`)
            .join("; ");
          return `- ${a.name}: ${a.description}${a.destructive ? " [hard to undo]" : ""}${params ? ` Params: ${params}` : ""}`;
        })
        .join("\n")
    : "(none on this screen: you can only answer questions here)";
  return [
    `<screen name="${body.view.name}">${body.view.about}</screen>`,
    `<data>${JSON.stringify(body.state)}</data>`,
    `<actions>\n${actionLines}\n</actions>`,
    "",
    question,
  ].join("\n");
}

/** Check a request body's shape and size. Returns an error sentence, or null. */
export function assistantBodyError(body: unknown): string | null {
  const b = body as Partial<AssistantRequestBody> | null;
  if (!b || typeof b !== "object") return "Bad request.";
  if (!b.view || typeof b.view.name !== "string" || typeof b.view.about !== "string") {
    return "Bad request.";
  }
  if (!Array.isArray(b.actions) || !Array.isArray(b.messages)) return "Bad request.";
  if (b.messages.length === 0 || b.messages.length > ASSISTANT_MAX_MESSAGES) {
    return "This conversation is too long. Start a new one.";
  }
  for (const m of b.messages) {
    if (!m || (m.role !== "user" && m.role !== "assistant") || typeof m.content !== "string") {
      return "Bad request.";
    }
    if (m.content.length > ASSISTANT_MAX_MESSAGE_CHARS) return "That message is too long.";
  }
  if (b.messages[b.messages.length - 1].role !== "user") return "Bad request.";
  if (JSON.stringify(b.state ?? null).length > ASSISTANT_MAX_STATE_CHARS) {
    return "There's too much on this screen for the assistant. Narrow it down and try again.";
  }
  return null;
}
