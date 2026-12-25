"use client";
// The AI chat assistant: a sparkle button in the bottom-right corner that opens
// a chat about whatever screen you're on, and can propose changes to it. The
// flow and the trust model are in lib/assistant.ts.
//
// A screen opts in with useAssistantView(...). The most recently registered
// screen wins, so a modal (the schedule preview) takes over from the page under
// it while it's open and hands back when it closes. With no screen registered,
// no AI configured, or a non-admin, nothing renders at all.
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useId,
  useRef,
  useState,
  type ReactNode,
} from "react";
import SparkleIcon from "@/components/common/SparkleIcon";
import LoadingDots from "@/components/common/LoadingDots";
import { useOrgs } from "@/components/OrgProvider";
import { orgHeaders } from "@/lib/api";
import type { AssistantAction, AssistantActionDef } from "@/lib/assistant";

/** What a screen hands the assistant when a message is sent. */
export interface AssistantSnapshot {
  /** What the screen shows, as JSON, with people/sets as short refs. */
  state: unknown;
  /** One proposed action in plain words, for the confirm card. */
  describe: (action: AssistantAction) => string;
  /** Run approved actions; one result sentence per action. */
  apply: (actions: AssistantAction[]) => Promise<string[]>;
}

export interface AssistantView {
  /** Changes when the screen changes; a new key starts a new conversation. */
  key: string;
  /** Shown in the panel header, e.g. "Schedule preview". */
  title: string;
  /** One or two sentences for the AI on what this screen is. */
  about: string;
  /** Suggestions shown in an empty conversation. */
  examples?: string[];
  actions: AssistantActionDef[];
  /** Read at send time, so it's always the screen as it is now. */
  snapshot: () => AssistantSnapshot;
}

type ViewRef = { current: AssistantView | null };
interface Registration {
  id: string;
  key: string;
  ref: ViewRef;
}

const AssistantContext = createContext<{
  register: (r: Registration) => void;
  unregister: (id: string) => void;
} | null>(null);

/**
 * Offer the assistant on this screen while `view` is non-null. The view object
 * may change every render; it's read through a ref, so only `key` matters for
 * (re)registering.
 */
export function useAssistantView(view: AssistantView | null) {
  const ctx = useContext(AssistantContext);
  const id = useId();
  const ref = useRef<AssistantView | null>(view);
  ref.current = view;
  const key = view?.key ?? null;
  useEffect(() => {
    if (!ctx || key === null) return;
    ctx.register({ id, key, ref });
    return () => ctx.unregister(id);
  }, [ctx, id, key]);
}

export default function AssistantProvider({ children }: { children: ReactNode }) {
  const [stack, setStack] = useState<Registration[]>([]);
  const register = useCallback(
    (r: Registration) => setStack((s) => [...s.filter((x) => x.id !== r.id), r]),
    []
  );
  const unregister = useCallback(
    (id: string) => setStack((s) => s.filter((x) => x.id !== id)),
    []
  );
  const [api] = useState(() => ({ register, unregister }));
  const top = stack[stack.length - 1] ?? null;
  return (
    <AssistantContext.Provider value={api}>
      {children}
      {top && <AssistantChat key={top.key} viewRef={top.ref} />}
    </AssistantContext.Provider>
  );
}

// ── The panel ───────────────────────────────────────────────────────────────

interface Proposal {
  actions: AssistantAction[];
  lines: string[];
  destructive: boolean;
  apply: AssistantSnapshot["apply"];
  status: "pending" | "applying" | "applied" | "dismissed";
}

interface ChatMessage {
  role: "user" | "assistant";
  // What's shown. For the AI's turns, its reply.
  text: string;
  // What's sent back as history, when it differs from `text`.
  sent?: string;
  proposal?: Proposal;
  error?: boolean;
  // A note from the app ("[Applied] …"), shown small and grey.
  note?: boolean;
}

// Whether AI is on can't change without a redeploy, so it's asked once per
// page load and shared by every screen.
let aiStatus: Promise<boolean> | null = null;
function fetchAiStatus(orgId: string): Promise<boolean> {
  aiStatus ??= fetch("/api/admin/ai-status", { headers: orgHeaders(orgId) })
    .then((r) => (r.ok ? r.json() : { configured: false }))
    .then((d: { configured?: boolean }) => !!d.configured)
    .catch(() => {
      aiStatus = null;
      return false;
    });
  return aiStatus;
}

function AssistantChat({ viewRef }: { viewRef: ViewRef }) {
  const { adminOrgId, isAdminAny } = useOrgs();
  const [enabled, setEnabled] = useState(false);
  const [open, setOpen] = useState(false);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(false);
  const listRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const view = viewRef.current;

  useEffect(() => {
    if (!isAdminAny || !adminOrgId) return;
    let live = true;
    fetchAiStatus(adminOrgId).then((on) => live && setEnabled(on));
    return () => {
      live = false;
    };
  }, [isAdminAny, adminOrgId]);

  // Lets the scroll-to-top button step aside (see ScrollToTopButton).
  const showing = enabled && !!view;
  useEffect(() => {
    if (!showing) return;
    document.body.dataset.assistant = "on";
    return () => {
      delete document.body.dataset.assistant;
    };
  }, [showing]);

  useEffect(() => {
    listRef.current?.scrollTo({ top: listRef.current.scrollHeight });
  }, [messages, busy]);

  useEffect(() => {
    if (open) inputRef.current?.focus();
  }, [open]);

  if (!showing || !view) return null;

  // History as the AI sees it. App notes ride along as user turns, merged into
  // the next real message so turns keep alternating.
  const history = (list: ChatMessage[]) => {
    const out: { role: "user" | "assistant"; content: string }[] = [];
    for (const m of list) {
      if (m.error) continue;
      const content = m.sent ?? m.text;
      const last = out[out.length - 1];
      if (last && last.role === m.role) last.content += `\n\n${content}`;
      else out.push({ role: m.role, content });
    }
    // The API wants the conversation to start with the admin.
    while (out.length && out[0].role !== "user") out.shift();
    return out.slice(-20);
  };

  const send = async (text: string) => {
    const question = text.trim();
    if (!question || busy) return;
    setDraft("");
    const current = viewRef.current;
    if (!current) return;
    const snap = current.snapshot();
    const next: ChatMessage[] = [...messages, { role: "user", text: question }];
    setMessages(next);
    setBusy(true);
    try {
      const res = await fetch("/api/assistant", {
        method: "POST",
        headers: { "Content-Type": "application/json", ...orgHeaders(adminOrgId) },
        body: JSON.stringify({
          view: { name: current.title, about: current.about },
          state: snap.state,
          actions: current.actions,
          messages: history(next),
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setMessages((m) => [
          ...m,
          { role: "assistant", text: data.error ?? "Something went wrong. Try again.", error: true },
        ]);
        return;
      }
      const actions: AssistantAction[] = data.actions ?? [];
      const defs = new Map(current.actions.map((d) => [d.name, d]));
      const lines = actions.map((a) => snap.describe(a));
      setMessages((m) => [
        ...m,
        {
          role: "assistant",
          text: data.reply || "Here's what I'd change:",
          sent: lines.length
            ? `${data.reply}\n[Proposed, waiting for Apply: ${lines.join("; ")}]`
            : undefined,
          proposal: actions.length
            ? {
                actions,
                lines,
                destructive: actions.some((a) => defs.get(a.name)?.destructive),
                apply: snap.apply,
                status: "pending",
              }
            : undefined,
        },
      ]);
    } catch {
      setMessages((m) => [
        ...m,
        { role: "assistant", text: "Couldn't reach the assistant. Try again.", error: true },
      ]);
    } finally {
      setBusy(false);
    }
  };

  const setStatus = (idx: number, status: Proposal["status"]) =>
    setMessages((list) =>
      list.map((m, i) => (i === idx && m.proposal ? { ...m, proposal: { ...m.proposal, status } } : m))
    );

  const apply = async (idx: number) => {
    const p = messages[idx]?.proposal;
    if (!p || p.status !== "pending") return;
    setStatus(idx, "applying");
    let results: string[];
    try {
      results = await p.apply(p.actions);
    } catch {
      results = ["Something went wrong applying that."];
    }
    setStatus(idx, "applied");
    const summary = results.join(" ");
    setMessages((m) => [
      ...m,
      { role: "user", text: summary, sent: `[Applied] ${summary}`, note: true },
    ]);
  };

  const dismiss = (idx: number) => {
    setStatus(idx, "dismissed");
    setMessages((m) => [
      ...m,
      { role: "user", text: "Dismissed.", sent: "[Applied] Nothing: the admin dismissed that proposal.", note: true },
    ]);
  };

  return (
    <>
      {!open && (
        <button
          type="button"
          onClick={() => setOpen(true)}
          aria-label={`Ask the AI assistant about ${view.title}`}
          title="Ask the AI assistant"
          className="fixed bottom-24 right-4 z-[60] flex h-12 w-12 items-center justify-center rounded-full bg-gradient-to-br from-violet-500 to-indigo-600 text-white shadow-lg ring-1 ring-black/10 transition hover:scale-105 active:scale-95 lg:bottom-6 lg:right-6"
        >
          <SparkleIcon className="h-6 w-6" />
        </button>
      )}
      {open && (
        <div
          role="dialog"
          aria-label="AI assistant"
          // Typing here must never reach a modal underneath: its Escape closes
          // it, and the preview binds keys on the document.
          onKeyDown={(e) => {
            e.stopPropagation();
            if (e.key === "Escape") setOpen(false);
          }}
          className="fixed inset-x-2 bottom-24 z-[60] flex max-h-[70vh] flex-col overflow-hidden rounded-2xl bg-white shadow-2xl ring-1 ring-black/10 dark:bg-gray-800 dark:ring-white/10 sm:inset-x-auto sm:right-4 sm:w-[24rem] lg:bottom-6 lg:right-6"
        >
          <div className="flex items-center gap-2 border-b border-gray-100 px-4 py-3 dark:border-gray-700">
            <SparkleIcon className="h-4 w-4 text-violet-500" />
            <div className="min-w-0 flex-1">
              <p className="text-sm font-semibold">AI assistant</p>
              <p className="truncate text-xs text-gray-500 dark:text-gray-400">{view.title}</p>
            </div>
            {messages.length > 0 && (
              <button
                type="button"
                onClick={() => setMessages([])}
                className="rounded px-2 py-1 text-xs text-gray-500 hover:bg-gray-100 dark:text-gray-400 dark:hover:bg-gray-700"
              >
                New chat
              </button>
            )}
            <button
              type="button"
              onClick={() => setOpen(false)}
              aria-label="Close the assistant"
              className="rounded p-1 text-gray-400 hover:bg-gray-100 hover:text-gray-600 dark:hover:bg-gray-700"
            >
              ✕
            </button>
          </div>

          <div ref={listRef} className="min-h-[8rem] flex-1 space-y-3 overflow-y-auto overscroll-contain px-4 py-3 text-sm">
            {messages.length === 0 && (
              <div className="space-y-2 text-gray-500 dark:text-gray-400">
                <p>
                  Ask about what&apos;s on this screen, or ask for a change. You&apos;ll see
                  exactly what I&apos;d do and nothing happens until you press Apply.
                </p>
                {(view.examples ?? []).map((ex) => (
                  <button
                    key={ex}
                    type="button"
                    onClick={() => send(ex)}
                    className="block w-full rounded-lg bg-violet-50 px-3 py-2 text-left text-violet-800 hover:bg-violet-100 dark:bg-violet-900/30 dark:text-violet-200 dark:hover:bg-violet-900/50"
                  >
                    {ex}
                  </button>
                ))}
              </div>
            )}
            {messages.map((m, i) =>
              m.note ? (
                <p key={i} className="text-center text-xs text-gray-500 dark:text-gray-400">
                  {m.text}
                </p>
              ) : (
                <div key={i} className={m.role === "user" ? "flex justify-end" : ""}>
                  <div
                    className={`max-w-[90%] whitespace-pre-wrap rounded-2xl px-3 py-2 ${
                      m.role === "user"
                        ? "bg-indigo-600 text-white"
                        : m.error
                          ? "bg-red-50 text-red-700 dark:bg-red-900/30 dark:text-red-200"
                          : "bg-gray-100 text-gray-900 dark:bg-gray-700 dark:text-gray-100"
                    }`}
                  >
                    {m.text}
                  </div>
                  {m.proposal && (
                    <ProposalCard
                      proposal={m.proposal}
                      onApply={() => apply(i)}
                      onDismiss={() => dismiss(i)}
                    />
                  )}
                </div>
              )
            )}
            {busy && (
              <div className="flex items-center gap-2 text-gray-500">
                <LoadingDots />
              </div>
            )}
          </div>

          <form
            onSubmit={(e) => {
              e.preventDefault();
              send(draft);
            }}
            className="flex items-end gap-2 border-t border-gray-100 p-3 dark:border-gray-700"
          >
            <textarea
              ref={inputRef}
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.shiftKey) {
                  e.preventDefault();
                  send(draft);
                }
              }}
              rows={1}
              maxLength={2000}
              placeholder="Ask or tell me what to change…"
              className="max-h-32 min-h-[2.5rem] flex-1 resize-none rounded-xl border border-gray-300 bg-white px-3 py-2 text-base focus:border-indigo-500 focus:outline-none focus:ring-1 focus:ring-indigo-500 dark:border-gray-600 dark:bg-gray-900 sm:text-sm"
            />
            <button
              type="submit"
              disabled={busy || !draft.trim()}
              aria-label="Send"
              className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-indigo-600 text-white disabled:opacity-40"
            >
              ↑
            </button>
          </form>
        </div>
      )}
    </>
  );
}

function ProposalCard({
  proposal,
  onApply,
  onDismiss,
}: {
  proposal: Proposal;
  onApply: () => void;
  onDismiss: () => void;
}) {
  const done = proposal.status === "applied" || proposal.status === "dismissed";
  return (
    <div
      className={`mt-2 rounded-xl border px-3 py-2 ${
        proposal.destructive
          ? "border-red-200 bg-red-50 dark:border-red-800 dark:bg-red-900/20"
          : "border-violet-200 bg-violet-50 dark:border-violet-800 dark:bg-violet-900/20"
      } ${done ? "opacity-60" : ""}`}
    >
      <p className="mb-1 text-xs font-semibold uppercase tracking-wide text-gray-500 dark:text-gray-400">
        {proposal.actions.length === 1 ? "Proposed change" : `Proposed changes (${proposal.actions.length})`}
      </p>
      <ul className="list-disc space-y-0.5 pl-4">
        {proposal.lines.map((line, i) => (
          <li key={i}>{line}</li>
        ))}
      </ul>
      {proposal.destructive && proposal.status === "pending" && (
        <p className="mt-1 text-xs font-medium text-red-700 dark:text-red-300">
          This includes a change that can&apos;t be undone from here.
        </p>
      )}
      {proposal.status === "pending" || proposal.status === "applying" ? (
        <div className="mt-2 flex gap-2">
          <button
            type="button"
            onClick={onApply}
            disabled={proposal.status === "applying"}
            className={`rounded-lg px-3 py-1.5 text-sm font-medium text-white disabled:opacity-50 ${
              proposal.destructive ? "bg-red-600 hover:bg-red-700" : "bg-indigo-600 hover:bg-indigo-700"
            }`}
          >
            {proposal.status === "applying" ? "Applying…" : "Apply"}
          </button>
          <button
            type="button"
            onClick={onDismiss}
            disabled={proposal.status === "applying"}
            className="rounded-lg px-3 py-1.5 text-sm text-gray-600 hover:bg-white/60 dark:text-gray-300 dark:hover:bg-gray-700"
          >
            Dismiss
          </button>
        </div>
      ) : (
        <p className="mt-1 text-xs text-gray-500 dark:text-gray-400">
          {proposal.status === "applied" ? "Applied" : "Dismissed"}
        </p>
      )}
    </div>
  );
}
