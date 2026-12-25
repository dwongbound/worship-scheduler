// The sparkle that marks anything AI does: the Auto schedule buttons, the AI
// rules and the "What AI considered" panel. Drawn, not an emoji, so it takes
// the button's own colour. Decorative: the words beside it carry the meaning.
export default function AiIcon({ className = "h-4 w-4" }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="currentColor"
      aria-hidden="true"
      data-ai-icon
      className={`shrink-0 ${className}`}
    >
      <path d="M10 3.5c.3 0 .55.2.63.48l1.2 4.06a5 5 0 0 0 3.37 3.37l4.07 1.2a.66.66 0 0 1 0 1.26l-4.07 1.2a5 5 0 0 0-3.37 3.38l-1.2 4.06a.66.66 0 0 1-1.26 0l-1.2-4.06a5 5 0 0 0-3.37-3.38l-4.07-1.2a.66.66 0 0 1 0-1.26l4.07-1.2a5 5 0 0 0 3.37-3.37l1.2-4.06A.66.66 0 0 1 10 3.5Z" />
      <path d="M18.5 1.5c.2 0 .38.14.43.33l.36 1.24c.15.5.55.9 1.05 1.05l1.24.36a.45.45 0 0 1 0 .86l-1.24.37c-.5.15-.9.54-1.05 1.05l-.36 1.23a.45.45 0 0 1-.86 0l-.37-1.23a1.55 1.55 0 0 0-1.05-1.05l-1.23-.37a.45.45 0 0 1 0-.86l1.23-.36c.5-.15.9-.55 1.05-1.05l.37-1.24a.45.45 0 0 1 .43-.33Z" />
    </svg>
  );
}
