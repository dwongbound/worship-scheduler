// Matching what the assistant names to what a page holds. It is told the names
// on screen, but it writes them its own way: "sam", "Tuesday", "week".
import { CantMove } from "./screen";

const plain = (text: string) => text.trim().toLowerCase();

/** The one person meant, or a CantMove saying why there isn't one. */
export function findPerson<P extends { id: string; name: string }>(people: P[], text: string): P {
  const want = plain(text);
  const exact = people.filter((p) => p.id === text || plain(p.name) === want);
  const close = people.filter((p) => plain(p.name).split(/\s+/).includes(want));
  const found = exact.length > 0 ? exact : close;
  if (found.length === 1) return found[0];
  if (found.length === 0) throw new CantMove(`I couldn't find ${text.trim()} here.`);
  throw new CantMove(`More than one person here is called ${text.trim()}.`);
}

/** The choice meant, by its key, its label, part of one or a few words more. */
export function findChoice<K extends string>(
  choices: readonly (readonly [key: K, label: string])[],
  text: string
): readonly [key: K, label: string] {
  const want = plain(text);
  const found =
    choices.find(([key, label]) => plain(key) === want || plain(label) === want) ??
    choices.find(([key, label]) => plain(key).startsWith(want) || plain(label).includes(want)) ??
    choices.find(([, label]) => want.includes(plain(label)));
  if (!want || !found) {
    throw new CantMove(`Pick one of: ${choices.map(([, label]) => label).join(", ")}.`);
  }
  return found;
}

/** "YYYY-MM-DD" as that day here, or a CantMove when it isn't one. */
export function dayOf(ymd: string): Date {
  const [y, m, d] = ymd.split("-").map(Number);
  const day = new Date(y, m - 1, d);
  if (!/^\d{4}-\d\d-\d\d$/.test(ymd) || day.getMonth() !== m - 1) {
    throw new CantMove("That isn't a date.");
  }
  return day;
}

/** "January 2027" */
export const monthOf = (day: Date) =>
  day.toLocaleDateString("en-US", { month: "long", year: "numeric" });

/** "Sun, Jan 11" */
export const shortDay = (day: Date) =>
  day.toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric" });
