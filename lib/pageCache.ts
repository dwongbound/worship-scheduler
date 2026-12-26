// What each tab last showed, so coming back to it draws at once instead of
// behind a loader. Every visit still asks the server again; this only decides
// what is on screen while the answer is on its way.
//
// In memory only, so a reload or a sign-out starts empty. Each entry belongs to
// one person looking at one org, and neither can read another's. It holds what
// a page DRAWS and nothing else: who may do what is always the server's answer
// (OrgProvider), never this.

const kept = new Map<string, unknown>();

/** Names one tab's data: the tab, who is looking, and the org in view. */
export function pageKey(
  href: string,
  userId: string | undefined,
  orgId: string
): string {
  return `${href}|${userId ?? ""}|${orgId}`;
}

/** What this tab last showed, or undefined on a first visit. */
export function keptPage<T>(key: string): T | undefined {
  return kept.get(key) as T | undefined;
}

/** Remember what the server just answered, for the next visit. */
export function keepPage<T>(key: string, data: T): void {
  kept.set(key, data);
}

/** Is there anything to show on this tab straight away? */
export function hasKeptPage(href: string): boolean {
  return [...kept.keys()].some((key) => key.startsWith(`${href}|`));
}

/** Signing out: nothing of this person's is left behind. */
export function forgetPages(): void {
  kept.clear();
}

/**
 * The newer answer, unless it says exactly what's already on screen: then the
 * old object, so a refresh that changed nothing doesn't redraw the page.
 */
export function unlessSame<T>(shown: T, fresh: T): T {
  return JSON.stringify(shown) === JSON.stringify(fresh) ? shown : fresh;
}
