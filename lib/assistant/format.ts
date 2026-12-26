// The little formatting an answer may carry: bold, lists and line breaks. It
// comes out as plain data that React draws as text, so nothing the model writes
// can ever become HTML.

export interface Span {
  text: string;
  bold: boolean;
}

export type Block =
  | { type: "text"; lines: Span[][] }
  | { type: "list"; ordered: boolean; start: number; items: Span[][] };

const BULLET = /^\s*[-*•]\s+(.*)$/;
const NUMBERED = /^\s*(\d{1,3})[.)]\s+(.*)$/;
const HEADING = /^#{1,6}\s+(.*)$/;

/**
 * One line as bold and plain runs. A `**` still waiting for its other half is
 * already bold, so text doesn't flip its weight while it streams in.
 */
export function parseSpans(line: string): Span[] {
  return line
    .split("**")
    .map((text, i) => ({ text, bold: i % 2 === 1 }))
    .filter((span) => span.text !== "");
}

/** An answer as paragraphs and lists. */
export function parseBlocks(text: string): Block[] {
  const blocks: Block[] = [];
  let paragraph: Span[][] | null = null;
  for (const line of text.split("\n")) {
    const bullet = BULLET.exec(line);
    const numbered = NUMBERED.exec(line);
    if (bullet || numbered) {
      const ordered = !bullet;
      const item = parseSpans(bullet?.[1] ?? numbered?.[2] ?? "");
      const last = blocks.at(-1);
      if (last?.type === "list" && last.ordered === ordered) last.items.push(item);
      else blocks.push({ type: "list", ordered, start: Number(numbered?.[1] ?? 1), items: [item] });
      paragraph = null;
    } else if (!line.trim()) {
      paragraph = null;
    } else {
      if (!paragraph) {
        paragraph = [];
        blocks.push({ type: "text", lines: paragraph });
      }
      const heading = HEADING.exec(line);
      paragraph.push(heading ? [{ text: heading[1], bold: true }] : parseSpans(line));
    }
  }
  return blocks;
}

/** An answer with its marks taken off, for a screen reader. */
export function plainText(text: string): string {
  return parseBlocks(text)
    .flatMap((block) => (block.type === "text" ? block.lines : block.items))
    .map((line) => line.map((span) => span.text).join(""))
    .join(". ");
}
