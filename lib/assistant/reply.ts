// The model's words on their way to the screen. They arrive in pieces cut
// anywhere, and two things in them aren't for reading:
//   • a short name such as "p3" that slipped out, which becomes the real name;
//   • a last line "NEXT: this | that", which becomes the "next" event. Asking
//     for it this way costs no second call to the AI.
// So a piece is held back only while it could still turn out to be one of those.
import type { Refs } from "./refs";

const MARK = "NEXT:";
const MAX_PROMPTS = 3;
const MAX_PROMPT = 80;

export class ReplyText {
  private held = "";
  /** Line breaks and spaces, sent only once something follows them. */
  private gap = "";
  private lineStart = true;
  private spoken = false;
  /** What it suggested asking next. */
  next: string[] = [];

  constructor(
    private readonly refs: Refs,
    private readonly say: (text: string) => void
  ) {}

  push(piece: string): void {
    this.held += piece;
    while (this.takeLine(false));
  }

  /** The model stopped, to look something up or for good. */
  endRound(): void {
    while (this.takeLine(true));
    this.lineStart = true;
    // What it says after looking something up is a new paragraph.
    this.gap = "\n\n";
  }

  /** Whether anything has been said at all. */
  get empty(): boolean {
    return !this.spoken;
  }

  /** Deal with the next stretch that's safe to. False when there isn't one. */
  private takeLine(last: boolean): boolean {
    if (!this.held) return false;
    if (this.lineStart) {
      const start = this.held.slice(0, MARK.length);
      if (!last && this.held.length < MARK.length && MARK.startsWith(start)) return false;
      if (start === MARK) return this.takeNext(last);
    }
    const newline = this.held.indexOf("\n");
    let upTo = newline + 1;
    if (newline === -1) upTo = last ? this.held.length : this.held.search(/\w*$/);
    if (upTo === 0) return false;
    this.send(this.held.slice(0, upTo));
    this.held = this.held.slice(upTo);
    this.lineStart = newline !== -1;
    return true;
  }

  /** Read a NEXT line, once all of it is here. */
  private takeNext(last: boolean): boolean {
    const newline = this.held.indexOf("\n");
    if (newline === -1 && !last) return false;
    const end = newline === -1 ? this.held.length : newline + 1;
    this.next = this.held
      .slice(MARK.length, end)
      .split("|")
      .map((p) => this.refs.spellOut(p).trim())
      .filter((p) => p && p.length <= MAX_PROMPT)
      .slice(0, MAX_PROMPTS);
    this.held = this.held.slice(end);
    return true;
  }

  private send(text: string): void {
    const words = this.refs.spellOut(text);
    const body = words.trimEnd();
    if (!body) {
      this.gap += words;
      return;
    }
    this.say(this.spoken ? this.gap + body : body.trimStart());
    this.spoken = true;
    this.gap = words.slice(body.length);
  }
}
