// Small client-side fetch helpers.

/**
 * Fetch a URL that is expected to return a JSON array. Returns [] on any
 * network error, non-2xx response, or non-array body, so callers can render
 * an empty list instead of crashing on `.map(...)`.
 */
export function fetchJsonArray<T>(
  url: string,
  init?: RequestInit
): Promise<T[]> {
  return readJsonArray<T>(fetch(url, init));
}

/** The same, for a request that has already been sent. */
export async function readJsonArray<T>(sent: Promise<Response>): Promise<T[]> {
  try {
    const res = await sent;
    if (!res.ok) return [];
    const data = await res.json();
    return Array.isArray(data) ? data : [];
  } catch {
    return [];
  }
}

/**
 * Header that names the org an admin request operates on. Admin collection
 * routes require it (server verifies the caller is an admin of THAT org).
 */
export function orgHeaders(orgId: string): Record<string, string> {
  return { "x-org-id": orgId };
}
