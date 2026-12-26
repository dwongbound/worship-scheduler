// Things worth trying, by page and by who is asking: what the empty chat offers.
// Written so a tap on one works as it stands.
import type { AppPage } from "./protocol";

const EVERYWHERE = ["When do I serve next?", "I can't make my next set"];

const MEMBER: Partial<Record<AppPage, string[]>> = {
  calendar: ["When do I serve next?", "Show me next month", "Who is on with me next time?"],
  "my-schedule": ["When do I serve next?", "Confirm all my sets", "I can't make my next set"],
  availability: ["I'm away next weekend", "Block Tuesday evenings", "What have I blocked next month?"],
};

const ADMIN: Partial<Record<AppPage, string[]>> = {
  calendar: ["Which sets still need people?", "Show me next month", "Review next month's schedule"],
  "my-schedule": ["When do I serve next?", "Confirm all my sets", "Which covers are open?"],
  availability: ["I'm away next weekend", "Block Tuesday evenings", "Who hasn't sent availability?"],
  create: ["Who hasn't sent availability?", "Ask for next month's availability", "Plan next month"],
  team: ["Who hasn't served lately?", "Who can play drums?", "Who is on more than one team?"],
  approvals: ["What needs my answer?", "Is anyone free for the open covers?"],
};

const REVIEW = ["Why is a seat empty?", "Who serves the most here?", "Fill the open seats"];

/** What to offer here. */
export function examplesFor(page: AppPage | null, isAdmin: boolean, reviewing: boolean): string[] {
  if (reviewing) return REVIEW;
  const byPage = isAdmin ? ADMIN : MEMBER;
  return (page && byPage[page]) ?? EVERYWHERE;
}
