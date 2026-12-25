// The "this uses AI" mark: one large four-point star with a small one beside
// it. Drawn rather than an emoji so it takes the text colour (and so a ✨ glyph
// doesn't render differently on every platform). Decorative — whatever it sits
// beside carries the words, so it's hidden from screen readers.
export default function SparkleIcon({ className = "h-4 w-4" }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="currentColor"
      aria-hidden="true"
      className={className}
    >
      <path d="M10 2.5c.4 0 .7.3.8.6l1.1 3.9a5 5 0 0 0 3.4 3.4l3.9 1.1a.8.8 0 0 1 0 1.6l-3.9 1.1a5 5 0 0 0-3.4 3.4l-1.1 3.9a.8.8 0 0 1-1.6 0l-1.1-3.9a5 5 0 0 0-3.4-3.4l-3.9-1.1a.8.8 0 0 1 0-1.6l3.9-1.1a5 5 0 0 0 3.4-3.4l1.1-3.9c.1-.3.4-.6.8-.6Z" />
      <path d="M19 1.5c.3 0 .5.2.6.4l.4 1.4a1.6 1.6 0 0 0 1.1 1.1l1.4.4a.6.6 0 0 1 0 1.2l-1.4.4a1.6 1.6 0 0 0-1.1 1.1l-.4 1.4a.6.6 0 0 1-1.2 0l-.4-1.4a1.6 1.6 0 0 0-1.1-1.1l-1.4-.4a.6.6 0 0 1 0-1.2l1.4-.4a1.6 1.6 0 0 0 1.1-1.1l.4-1.4c.1-.2.3-.4.6-.4Z" />
    </svg>
  );
}
