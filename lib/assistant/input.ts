// Reading what the model put in a tool call, field by field. None of it is
// trusted to be the right type, so each reader gives back a clean value or
// nothing. Dates and times are the app's own clock (the server's TZ).
import { parseLocalDate, toYmd } from "../dates";
import { oneLine } from "../aiSchedule";
import type { TeamRoleDef } from "../teamRoles";

export type Input = Record<string, unknown>;

/** One line of text, or "" when it isn't text. */
export const textIn = (v: unknown, max = 200): string =>
  typeof v === "string" ? oneLine(v).slice(0, max) : "";

/** A list of short texts. A single one is taken as a list of one. */
export const textsIn = (v: unknown, max = 60): string[] =>
  (Array.isArray(v) ? v : [v])
    .slice(0, max)
    .map((x) => textIn(x))
    .filter(Boolean);

/** A list of objects, such as several changes at once. */
export const objectsIn = (v: unknown, max = 60): Input[] =>
  (Array.isArray(v) ? v : [])
    .slice(0, max)
    .filter((x): x is Input => !!x && typeof x === "object" && !Array.isArray(x));

/** Midnight on a "YYYY-MM-DD" that really exists, or null. */
export function dayIn(v: unknown): Date | null {
  const day = parseLocalDate(v);
  // parseLocalDate rolls "2027-02-31" on to March.
  return day && toYmd(day) === v ? day : null;
}

/** "19:30" as minutes from midnight, or null. "24:00" is the end of the day. */
export function minuteIn(v: unknown): number | null {
  const parts = typeof v === "string" ? /^(\d{1,2}):(\d{2})$/.exec(v.trim()) : null;
  if (!parts) return null;
  const minutes = Number(parts[1]) * 60 + Number(parts[2]);
  return Number(parts[2]) < 60 && minutes <= 1440 ? minutes : null;
}

/** A day at some minutes past midnight. */
export const atMinute = (day: Date, minutes: number): Date =>
  new Date(day.getFullYear(), day.getMonth(), day.getDate(), 0, minutes);

/** Some days after another, at midnight. */
export const daysAfter = (day: Date, days: number): Date =>
  new Date(day.getFullYear(), day.getMonth(), day.getDate() + days);

/** The role a team knows by this key or name, or null. */
export function roleIn(catalog: TeamRoleDef[], v: unknown): string | null {
  const said = textIn(v).toLowerCase();
  const found = catalog.find(
    (r) => r.key.toLowerCase() === said || r.label.toLowerCase() === said
  );
  return found?.key ?? null;
}

/** "Amy", "Amy and Bob", "Amy, Bob and Cy". */
export const listOf = (words: string[]): string =>
  words.length < 2 ? words.join("") : `${words.slice(0, -1).join(", ")} and ${words.at(-1)}`;

/** "1 set", "3 sets". */
export const count = (n: number, one: string, many = `${one}s`): string =>
  `${n} ${n === 1 ? one : many}`;
