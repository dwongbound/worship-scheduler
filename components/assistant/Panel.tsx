"use client";
// The chat: what was said, and the box to say more in. All of it is drawn from
// useChat's state; this file only decides how it looks and which key does what.
import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type RefObject } from "react";
import AiIcon from "@/components/common/AiIcon";
import { examplesFor } from "@/lib/assistant/examples";
import type { AppPage } from "@/lib/assistant/protocol";
import { planDesk } from "@/lib/assistant/screen";
import Message from "./Message";
import type { Chat } from "./useChat";
import { useDrag } from "./useDrag";
import { useStickToBottom } from "./useStickToBottom";

interface PanelProps {
  chat: Chat;
  /** The corner it sits in. */
  side: string;
  input: RefObject<HTMLTextAreaElement | null>;
  page: AppPage | null;
  isAdmin: boolean;
  onClose: () => void;
  className: string;
}

/** What is typed but not sent, kept while the panel is closed. */
let draftKept = "";

export default function Panel({ chat, side, input, page, isAdmin, onClose, className }: PanelProps) {
  const { messages, answering, applying } = chat;
  const [draft, setDraft] = useState(draftKept);
  const panel = useRef<HTMLElement>(null);
  const drag = useDrag(panel, side);
  const { box, content, atBottom, jump } = useStickToBottom();
  const busy = answering || applying;

  useEffect(() => {
    draftKept = draft;
  }, [draft]);
  useEffect(() => input.current?.focus({ preventScroll: true }), [input]);

  // A page or a dialog that opens on our word may take the focus as it comes,
  // and a pressed Apply goes away with it. Either way it belongs back in here.
  const typing = useRef(false);
  useLayoutEffect(() => {
    if (answering) typing.current = !!panel.current?.contains(document.activeElement);
  }, [answering]);
  useEffect(() => {
    if (busy || !(typing.current || document.activeElement === document.body)) return;
    typing.current = false;
    input.current?.focus({ preventScroll: true });
    // `messages`: some changes are applied and settled within one render.
  }, [busy, messages, input]);

  function send(text: string) {
    if (busy || !text.trim()) return;
    chat.send(text);
    setDraft("");
    input.current?.focus({ preventScroll: true });
    jump();
  }

  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key !== "Escape") return;
    // Every Modal closes on Escape too, and one may be underneath.
    e.stopPropagation();
    if (answering) chat.stop();
    else onClose();
  };

  return (
    <section
      ref={panel}
      aria-label="Assistant"
      onKeyDown={onKeyDown}
      style={drag.style}
      className={`assistant-panel ${messages.length > 0 ? "assistant-talking" : ""} fixed flex w-96 flex-col overflow-hidden rounded-2xl border border-gray-200 bg-white shadow-2xl motion-safe:animate-toast-in dark:border-gray-700 dark:bg-gray-800 ${className}`}
    >
      <header
        {...drag.handle}
        className="flex cursor-grab touch-none select-none active:cursor-grabbing items-center gap-2 border-b border-gray-200 py-1.5 pl-4 pr-2 dark:border-gray-700"
      >
        <AiIcon className="h-4 w-4 text-indigo-600 dark:text-indigo-400" />
        <h2 className="mr-auto font-semibold">Assistant</h2>
        {messages.length > 0 && (
          <HeaderButton
            label="New chat"
            path="M12 5v14M5 12h14"
            onClick={chat.clear}
          />
        )}
        <HeaderButton label="Close assistant" path="M6 6l12 12M18 6L6 18" onClick={onClose} />
      </header>

      <div className="relative min-h-0 flex-1">
        <div
          ref={box}
          role="log"
          aria-label="Conversation"
          aria-live="off"
          tabIndex={0}
          className="h-full overflow-y-auto overscroll-contain focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-indigo-500"
        >
          <div ref={content} className="flex min-h-full flex-col gap-3 p-4 text-sm">
            {messages.length === 0 && (
              <Examples
                prompts={examplesFor(page, isAdmin, !!planDesk())}
                onPick={send}
              />
            )}
            {messages.map((message, i) => (
              <Message
                key={message.id}
                message={message}
                last={i === messages.length - 1}
                chat={chat}
                onAsk={send}
              />
            ))}
          </div>
        </div>
        {!atBottom && (
          <button
            type="button"
            onClick={jump}
            className="absolute bottom-3 left-1/2 flex -translate-x-1/2 items-center gap-1 rounded-full border border-gray-200 bg-white px-3 py-1.5 text-xs font-medium shadow-md hover:bg-gray-50 motion-safe:animate-toast-in dark:border-gray-600 dark:bg-gray-700 dark:hover:bg-gray-600"
          >
            Latest
            <Icon path="M12 5v14M6 13l6 6 6-6" className="h-3 w-3" />
          </button>
        )}
      </div>

      <form
        onSubmit={(e) => {
          e.preventDefault();
          send(draft);
        }}
        className="p-3 pt-0"
      >
        <div className="flex items-end gap-1 rounded-3xl border border-gray-300 bg-white py-1 pl-4 pr-1 focus-within:border-indigo-500 focus-within:ring-1 focus-within:ring-indigo-500 dark:border-gray-600 dark:bg-gray-900">
          <textarea
            ref={input}
            rows={1}
            maxLength={1000}
            value={draft}
            aria-label="Message the assistant"
            placeholder="Ask or change something"
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              // Enter sends, Shift+Enter is a new line. Not while an input
              // method is still composing a character: that Enter picks it.
              if (e.key !== "Enter" || e.shiftKey || e.nativeEvent.isComposing) return;
              e.preventDefault();
              send(draft);
            }}
            className="field-sizing-content max-h-32 min-w-0 flex-1 resize-none bg-transparent py-1.5 text-sm outline-none placeholder:text-gray-500 dark:placeholder:text-gray-400"
          />
          {answering ? (
            <RoundButton label="Stop" onClick={chat.stop}>
              <span className="h-2.5 w-2.5 rounded-[2px] bg-current" />
            </RoundButton>
          ) : (
            <RoundButton label="Send" submit disabled={applying || !draft.trim()}>
              <Icon path="M12 19V5M6 11l6-6 6 6" className="h-4 w-4" />
            </RoundButton>
          )}
        </div>
      </form>
    </section>
  );
}

/** The empty chat: what it's for, and things to try. */
function Examples({ prompts, onPick }: { prompts: string[]; onPick: (text: string) => void }) {
  return (
    <div className="mt-auto space-y-2">
      <p className="pb-1 text-gray-600 dark:text-gray-400">
        Ask, go anywhere, or change something. Changes wait for your OK.
      </p>
      {prompts.map((prompt) => (
        <button
          key={prompt}
          type="button"
          onClick={() => onPick(prompt)}
          className="block rounded-2xl border border-gray-200 px-3.5 py-2 text-left hover:border-indigo-300 hover:bg-indigo-50 dark:border-gray-600 dark:hover:border-indigo-500/60 dark:hover:bg-indigo-500/10"
        >
          {prompt}
        </button>
      ))}
    </div>
  );
}

/** One stroked shape, drawn in the text's colour. */
function Icon({ path, className }: { path: string; className: string }) {
  return (
    <svg
      viewBox="0 0 24 24"
      className={className}
      fill="none"
      stroke="currentColor"
      strokeWidth={2.25}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d={path} />
    </svg>
  );
}

function HeaderButton({ label, path, onClick }: { label: string; path: string; onClick: () => void }) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      onClick={onClick}
      className="flex h-9 w-9 items-center justify-center rounded-lg text-gray-600 hover:bg-gray-100 dark:text-gray-300 dark:hover:bg-gray-700"
    >
      <Icon path={path} className="h-4 w-4" />
    </button>
  );
}

/** Send, and Stop in its place while an answer is coming. */
function RoundButton({
  label,
  submit = false,
  disabled,
  onClick,
  children,
}: {
  label: string;
  submit?: boolean;
  disabled?: boolean;
  onClick?: () => void;
  children: React.ReactNode;
}) {
  return (
    <button
      type={submit ? "submit" : "button"}
      aria-label={label}
      title={label}
      disabled={disabled}
      onClick={onClick}
      className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-indigo-600 text-white transition-colors hover:bg-indigo-700 disabled:bg-gray-200 disabled:text-gray-500 dark:disabled:bg-gray-700 dark:disabled:text-gray-400"
    >
      {children}
    </button>
  );
}
