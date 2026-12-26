// Short names for things, for one answer: "p3" for a person, "c1" for a set.
// Database ids are long, cost tokens and are easy to miscopy. It is also a
// fence: the model can only name what one of its lookups has shown it, so an id
// it made up, or was talked into, points at nothing.
import { oneLine } from "../aiSchedule";

const LETTERS = {
  person: "p",
  /** A set on the calendar. */
  set: "c",
  /** A set in the schedule being reviewed (numbered by lib/aiSchedule.ts). */
  plan: "s",
  team: "t",
  /** Someone's seat on a set. */
  seat: "a",
  practice: "x",
  /** A request for availability. */
  request: "r",
  /** A handover waiting on an admin. */
  approval: "v",
  org: "o",
} as const;

export type RefKind = keyof typeof LETTERS;

export class Refs {
  private readonly byShort = new Map<string, { kind: RefKind; id: string; name: string }>();
  private readonly shortOf = new Map<string, string>();
  private readonly used = new Map<RefKind, number>();

  /** The short name for this, made up the first time it's seen. */
  add(kind: RefKind, id: string, name: string): string {
    const known = this.shortOf.get(`${kind}:${id}`);
    if (known) return known;
    const n = (this.used.get(kind) ?? 0) + 1;
    this.used.set(kind, n);
    const short = `${LETTERS[kind]}${n}`;
    this.shortOf.set(`${kind}:${id}`, short);
    this.byShort.set(short, { kind, id, name: oneLine(name) });
    return short;
  }

  /** The id behind a short name of this kind, or null. */
  id(kind: RefKind, short: unknown): string | null {
    const found = typeof short === "string" ? this.byShort.get(short.trim()) : undefined;
    return found?.kind === kind ? found.id : null;
  }

  /** Text for a person: any short name that slipped into it becomes the real one. */
  spellOut(text: string): string {
    return text.replace(/\b[a-z]\d{1,4}\b/g, (word) => this.byShort.get(word)?.name ?? word);
  }
}
