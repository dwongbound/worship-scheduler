// What a chat DM becomes as an iPhone push notification. Pure.
//
// Every personal DM is written once, in Slack's markup (lib/slack.ts), and
// always opens the same way: an emoji and a bold label — "🙈 *Cover
// Requested:* Sam requesting cover for …". So the push doesn't need its own
// copy: the label is its title, the rest is its body with the markup taken
// off, and the message's first link says which screen a tap should open.

import { APP_NAME } from "../brand";

export type PushMessage = {
  title: string;
  body: string;
  /** In-app path from the message's first link ("/calendar?set=…"), if any. */
  path: string | null;
};

/** Apple's limit is 4KB for the whole payload; a lock screen shows far less. */
const MAX_BODY = 600;

const LINK = /<([^|>]+)\|([^>]*)>/g;

/** The path (and query) of a URL, or null for anything that isn't one. */
function pathOf(url: string): string | null {
  try {
    const u = new URL(url);
    return `${u.pathname}${u.search}` || "/";
  } catch {
    return null;
  }
}

/** Slack markup → plain text: links keep their label, *bold* `code` _it_ lose their marks. */
export function plainText(text: string): string {
  return text
    .replace(LINK, (_m, _url, label: string) => label)
    .replace(/\*([^*\n]+)\*/g, "$1")
    .replace(/`([^`\n]+)`/g, "$1")
    .replace(/(^|\s)_([^_\n]+)_(?=\s|[.,!?:]|$)/g, "$1$2");
}

export function pushFromChatText(text: string): PushMessage {
  const firstLink = [...text.matchAll(LINK)][0];
  const bare = text.match(/https?:\/\/\S+/);
  const path = firstLink ? pathOf(firstLink[1]) : bare ? pathOf(bare[0]) : null;

  // "🙈 *Cover Requested:* rest" → title "🙈 Cover Requested", body "rest".
  const lead = text.match(/^(\S+\s+)?\*([^*\n]+?):?\*\s*/);
  let title = APP_NAME;
  let rest = text;
  if (lead) {
    title = `${lead[1] ?? ""}${lead[2]}`.trim();
    rest = text.slice(lead[0].length);
  }
  let body = plainText(rest)
    // A bare URL means nothing on a lock screen; the tap opens it anyway.
    .replace(/\s*https?:\/\/\S+/g, "")
    .replace(/\n{2,}/g, "\n")
    .trim();
  if (body.length > MAX_BODY) body = `${body.slice(0, MAX_BODY - 1).trimEnd()}…`;
  return { title, body, path };
}

// ── Registering a phone ────────────────────────────────────────────────────

export type DeviceRegistration = {
  token: string;
  environment: "sandbox" | "production";
  bundleId: string;
};

/**
 * The register body, checked: a hex APNs token (Apple's are 32 bytes today
 * but may grow, so 32–200 hex characters), an environment, and a bundle id
 * that looks like one. Anything else is null — a 400.
 */
export function parseDeviceRegistration(raw: unknown): DeviceRegistration | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  const token = typeof r.token === "string" ? r.token.trim().toLowerCase() : "";
  if (!/^[0-9a-f]{32,200}$/.test(token)) return null;
  const environment = r.environment === "sandbox" ? "sandbox" : r.environment === "production" ? "production" : null;
  if (!environment) return null;
  const bundleId = typeof r.bundleId === "string" ? r.bundleId.trim() : "com.tapworship.app";
  if (!/^[A-Za-z0-9.-]{3,155}$/.test(bundleId)) return null;
  return { token, environment, bundleId };
}
