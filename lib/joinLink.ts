// The link a QR code (or a shared invite) carries to the join page:
// /join?key=<KEY>. Scanning it with a phone camera opens /join with the key
// already filled in, and that has to survive the login door — a stranger
// scanning it is signed out, and a brand-new account reaches /join through
// AuthGate's redirect, which drops the query. The login door stashes where
// you were headed (lib/postLogin.ts), so the key is read back from there too.

/** The query param that carries the key. */
export const JOIN_KEY_PARAM = "key";

/** The full join link for a key, on the given site. */
export function joinLink(site: string, key: string): string {
  return `${site.replace(/\/+$/, "")}/join?${JOIN_KEY_PARAM}=${encodeURIComponent(key)}`;
}

/**
 * The key to prefill on /join: the page's own ?key=, else one inside the
 * stashed post-login destination if that was /join. "" when there's none.
 */
export function prefillJoinKey(search: string | null | undefined, stashedPath: string | null | undefined): string {
  const own = new URLSearchParams(search ?? "").get(JOIN_KEY_PARAM);
  if (own?.trim()) return own.trim();
  if (stashedPath?.startsWith("/join")) {
    const q = stashedPath.indexOf("?");
    const fromStash = q < 0 ? null : new URLSearchParams(stashedPath.slice(q)).get(JOIN_KEY_PARAM);
    if (fromStash?.trim()) return fromStash.trim();
  }
  return "";
}

/** After joining, a stashed trip back to /join itself is no destination. */
export function afterJoinDestination(stashedPath: string | null | undefined): string | null {
  return stashedPath?.startsWith("/join") ? null : (stashedPath ?? null);
}
