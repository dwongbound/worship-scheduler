// Small client-side fetch helpers.

/**
 * Fetch a URL that is expected to return a JSON array. Returns [] on any
 * network error, non-2xx response, or non-array body, so callers can render
 * an empty list instead of crashing on `.map(...)`. `onFail` hears about it,
 * for a page that would otherwise show "nothing here" for "couldn't load".
 */
export function fetchJsonArray<T>(
  url: string,
  init?: RequestInit,
  onFail?: () => void
): Promise<T[]> {
  return readJsonArray<T>(fetch(url, init), onFail);
}

/** The same, for a request that has already been sent. */
export async function readJsonArray<T>(
  sent: Promise<Response>,
  onFail?: () => void
): Promise<T[]> {
  try {
    const res = await sent;
    if (res.ok) {
      const data = await res.json();
      if (Array.isArray(data)) return data;
    }
  } catch {
    // Falls through: a dropped connection fails the same way as a bad answer.
  }
  onFail?.();
  return [];
}

/**
 * Header that names the org an admin request operates on. Admin collection
 * routes require it (server verifies the caller is an admin of THAT org).
 */
export function orgHeaders(orgId: string): Record<string, string> {
  return { "x-org-id": orgId };
}
