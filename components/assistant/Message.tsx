"use client";
// One message: what the person said, or an answer with its moves, its changes
// and what to ask next.
import { memo } from "react";
import Button from "@/components/common/Button";
import LoadingDots from "@/components/common/LoadingDots";
import type { AssistantMessage, Message as ChatMessage, MovePart } from "@/lib/assistant/chat";
import { parseBlocks, type Span } from "@/lib/assistant/format";
import ChangeCard from "./ChangeCard";
import type { Chat } from "./useChat";

interface MessageProps {
  message: ChatMessage;
  /** The newest one: only it offers a retry and what to ask next. */
  last: boolean;
  chat: Chat;
  onAsk: (text: string) => void;
}

function Message({ message, last, chat, onAsk }: MessageProps) {
  if (message.from === "person") {
    return (
      <p className="ml-10 w-fit max-w-full self-end whitespace-pre-wrap break-words rounded-2xl rounded-br-md bg-indigo-600 px-3.5 py-2 text-white">
        <span className="sr-only">You: </span>
        {message.text}
      </p>
    );
  }
  return <Answer message={message} last={last} chat={chat} onAsk={onAsk} />;
}

// Words stream into the last answer many times a second. The ones before it
// only change with what is being applied or undone.
export default memo(
  Message,
  (a, b) =>
    a.message === b.message &&
    a.last === b.last &&
    !b.last &&
    a.chat.applying === b.chat.applying &&
    a.chat.undoable === b.chat.undoable
);

function Answer({ message, last, chat, onAsk }: MessageProps & { message: AssistantMessage }) {
  const { parts, items, refused, state } = message;
  const waiting = state === "answering" && !isShowingWork(message);
  return (
    <div className="space-y-2">
      <span className="sr-only">Assistant: </span>
      {parts.map((part, i) =>
        part.kind === "text" ? (
          <Bubble key={i} text={part.text} />
        ) : (
          <MoveLine key={part.id} part={part} onAnswer={chat.answerAsk} />
        )
      )}
      {waiting && (
        <p className="flex items-center gap-2 px-1 text-xs text-gray-500 dark:text-gray-400">
          <LoadingDots size="sm" label={message.status || "Thinking"} />
          {message.status}
        </p>
      )}
      {refused.length > 0 && (
        <ul className="space-y-1 px-1 text-xs text-amber-700 dark:text-amber-300">
          {refused.map((text) => (
            <li key={text}>{text}</li>
          ))}
        </ul>
      )}
      {items.length > 0 && (
        <ChangeCard
          items={items}
          waiting={state === "answering"}
          applying={chat.applying}
          canUndo={chat.undoable?.messageId === message.id}
          partUndo={(chat.undoable?.ids.length ?? 0) < items.filter((i) => i.state === "applied").length}
          onApply={(ids) => void chat.apply(message.id, ids)}
          onDismiss={(ids) => chat.dismiss(message.id, ids)}
          onUndo={() => void chat.undo()}
        />
      )}
      {(state === "stopped" || state === "failed") && (
        <p className="flex items-center gap-2 px-1 text-xs text-gray-600 dark:text-gray-400">
          {state === "stopped" ? "Stopped" : message.error}
          {last && (
            <Button size="sm" variant="secondary" onClick={chat.retry}>
              Retry
            </Button>
          )}
        </p>
      )}
      {last && state === "done" && message.next.length > 0 && (
        <div className="flex flex-wrap gap-1.5 pt-1">
          {message.next.map((prompt) => (
            <button
              key={prompt}
              type="button"
              onClick={() => onAsk(prompt)}
              className="rounded-full border border-indigo-200 px-3 py-1 text-left text-xs font-medium text-indigo-700 hover:bg-indigo-50 dark:border-indigo-500/50 dark:text-indigo-300 dark:hover:bg-indigo-500/10"
            >
              {prompt}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

/** Is there something moving already: words arriving, or a move under way? */
function isShowingWork({ parts, status }: AssistantMessage): boolean {
  const last = parts.at(-1);
  if (last?.kind === "move") return last.state === "running" || last.state === "asking";
  return !!last && !status;
}

/** What it says, with its bold and its lists. Always text, never HTML. */
function Bubble({ text }: { text: string }) {
  if (!text.trim()) return null;
  return (
    <div className="mr-6 w-fit max-w-full space-y-2 break-words rounded-2xl rounded-bl-md bg-gray-100 px-3.5 py-2 dark:bg-gray-700">
      {parseBlocks(text).map((block, i) => {
        if (block.type === "text") {
          return (
            <p key={i}>
              {block.lines.map((line, j) => (
                <span key={j} className="block">
                  <Spans spans={line} />
                </span>
              ))}
            </p>
          );
        }
        const List = block.ordered ? "ol" : "ul";
        return (
          <List
            key={i}
            start={block.ordered ? block.start : undefined}
            className={`space-y-0.5 pl-4 ${block.ordered ? "list-decimal" : "list-disc"}`}
          >
            {block.items.map((item, j) => (
              <li key={j}>
                <Spans spans={item} />
              </li>
            ))}
          </List>
        );
      })}
    </div>
  );
}

const Spans = ({ spans }: { spans: Span[] }) =>
  spans.map((span, i) =>
    span.bold ? (
      <strong key={i} className="font-semibold">
        {span.text}
      </strong>
    ) : (
      <span key={i}>{span.text}</span>
    )
  );

const MOVE_MARKS: Record<MovePart["state"], string> = {
  running: "M5 12h14M13 6l6 6-6 6",
  asking: "M12 4.5v9.5M12 19v.5",
  done: "M5 12.5l4.5 4.5L19 7.5",
  failed: "M12 4.5v9.5M12 19v.5",
  skipped: "M6 12h12",
};

/** "Opened Sunday, Jan 11", or the question a move has to ask first. */
function MoveLine({ part, onAnswer }: { part: MovePart; onAnswer: (yes: boolean) => void }) {
  if (part.state === "skipped") return null;
  const asking = part.state === "asking";
  return (
    <div className={asking ? "rounded-xl border border-amber-300 p-3 dark:border-amber-500/50" : ""}>
      <p
        className={`flex items-center gap-1.5 px-1 text-xs ${
          part.state === "failed"
            ? "text-amber-700 dark:text-amber-300"
            : "text-gray-600 dark:text-gray-400"
        } ${part.state === "running" ? "motion-safe:animate-pulse" : ""}`}
      >
        <svg
          viewBox="0 0 24 24"
          className="h-3.5 w-3.5 shrink-0"
          fill="none"
          stroke="currentColor"
          strokeWidth={2.25}
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <path d={MOVE_MARKS[part.state]} />
        </svg>
        {part.text}
      </p>
      {asking && (
        <div className="mt-2 flex justify-end gap-2">
          <Button size="sm" variant="secondary" onClick={() => onAnswer(false)}>
            Stay
          </Button>
          <Button size="sm" variant="danger" onClick={() => onAnswer(true)}>
            Leave
          </Button>
        </div>
      )}
    </div>
  );
}
