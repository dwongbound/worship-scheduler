// Apple Push Notification service: send one notification to one device.
//
// Token-based auth (a .p8 key from the Apple developer account), HTTP/2 —
// APNs speaks nothing else, which is why this uses node:http2 rather than
// fetch. Configured by four env vars; with any missing it's a dry run that
// sends nothing, so dev, test and CI behave without a key. Never throws: a
// push is a courtesy on top of a change that has already been saved.
import { createPrivateKey, sign, type KeyObject } from "node:crypto";
import http2 from "node:http2";

export type ApnsEnvironment = "sandbox" | "production";

export type ApnsConfig = {
  keyId: string;
  teamId: string;
  /** The .p8 contents (PEM). Literal "\n"s are accepted, as env UIs store them. */
  privateKey: string;
  bundleId: string;
};

/** What Apple made of one send. "gone" = forget this token. */
export type ApnsResult = "sent" | "gone" | "failed" | "skipped";

export type ApnsPayload = {
  title: string;
  body: string;
  /** Rides along for the app: which screen a tap opens. */
  path?: string | null;
  /** The home-screen icon's number (lib/appBadge.ts); absent = leave it. */
  badge?: number | null;
};

const HOSTS: Record<ApnsEnvironment, string> = {
  production: "https://api.push.apple.com",
  sandbox: "https://api.sandbox.push.apple.com",
};

/** The config from env, or null (dry run) if any piece is missing. */
export function apnsConfig(env: Record<string, string | undefined> = process.env): ApnsConfig | null {
  const keyId = env.APNS_KEY_ID?.trim();
  const teamId = env.APNS_TEAM_ID?.trim();
  const privateKey = env.APNS_PRIVATE_KEY?.replace(/\\n/g, "\n").trim();
  const bundleId = env.APNS_BUNDLE_ID?.trim() || "com.tapworship.app";
  if (!keyId || !teamId || !privateKey) return null;
  return { keyId, teamId, privateKey, bundleId };
}

const b64url = (data: Buffer | string) => Buffer.from(data).toString("base64url");

/** The provider token: an ES256 JWT, good for an hour; Apple wants it reused. */
export function providerToken(config: ApnsConfig, now: number, key?: KeyObject): string {
  const header = b64url(JSON.stringify({ alg: "ES256", kid: config.keyId }));
  const claims = b64url(JSON.stringify({ iss: config.teamId, iat: Math.floor(now / 1000) }));
  const signature = sign("sha256", Buffer.from(`${header}.${claims}`), {
    key: key ?? createPrivateKey(config.privateKey),
    dsaEncoding: "ieee-p1363",
  });
  return `${header}.${claims}.${b64url(signature)}`;
}

/** The JSON Apple delivers: a banner with sound, plus the tap's destination. */
export function apnsBody(payload: ApnsPayload): string {
  return JSON.stringify({
    aps: {
      alert: { title: payload.title, body: payload.body },
      sound: "default",
      ...(typeof payload.badge === "number" ? { badge: Math.max(0, Math.floor(payload.badge)) } : {}),
    },
    ...(payload.path ? { path: payload.path } : {}),
  });
}

/** Apple's verdict on a status + reason: is this token dead for good? */
export function isGone(status: number, reason: string | undefined): boolean {
  return (
    status === 410 ||
    (status === 400 && (reason === "BadDeviceToken" || reason === "DeviceTokenNotForTopic"))
  );
}

// One cached JWT (Apple refuses a new one more than every 20 minutes and
// expires them after 60) and one HTTP/2 connection per host.
let cachedToken: { value: string; at: number } | null = null;
const TOKEN_LIFE_MS = 50 * 60 * 1000;
const sessions = new Map<string, http2.ClientHttp2Session>();

function tokenFor(config: ApnsConfig): string {
  const now = Date.now();
  if (!cachedToken || now - cachedToken.at > TOKEN_LIFE_MS) {
    cachedToken = { value: providerToken(config, now), at: now };
  }
  return cachedToken.value;
}

function sessionFor(host: string): http2.ClientHttp2Session {
  const open = sessions.get(host);
  if (open && !open.closed && !open.destroyed) return open;
  const session = http2.connect(host);
  session.on("error", () => sessions.delete(host));
  session.on("close", () => sessions.delete(host));
  // Don't hold a serverless function (or a test run) open for the socket.
  session.unref();
  sessions.set(host, session);
  return session;
}

/** POST one notification; resolves to Apple's status and reason. */
export type ApnsTransport = (
  host: string,
  path: string,
  headers: Record<string, string>,
  body: string
) => Promise<{ status: number; reason?: string }>;

const http2Transport: ApnsTransport = (host, path, headers, body) =>
  new Promise((resolve, reject) => {
    const req = sessionFor(host).request({ ":method": "POST", ":path": path, ...headers });
    let status = 0;
    let data = "";
    req.setEncoding("utf8");
    req.setTimeout(10_000, () => req.close(http2.constants.NGHTTP2_CANCEL));
    req.on("response", (h) => (status = Number(h[":status"] ?? 0)));
    req.on("data", (chunk: string) => (data += chunk));
    req.on("end", () => {
      let reason: string | undefined;
      try {
        reason = data ? (JSON.parse(data) as { reason?: string }).reason : undefined;
      } catch {}
      resolve({ status, reason });
    });
    req.on("error", reject);
    req.end(body);
  });

export async function sendApns(
  device: { token: string; environment: string },
  payload: ApnsPayload,
  options: { config?: ApnsConfig | null; transport?: ApnsTransport } = {}
): Promise<ApnsResult> {
  const config = options.config === undefined ? apnsConfig() : options.config;
  if (!config) return "skipped";
  try {
    const env: ApnsEnvironment = device.environment === "sandbox" ? "sandbox" : "production";
    const { status, reason } = await (options.transport ?? http2Transport)(
      HOSTS[env],
      `/3/device/${device.token}`,
      {
        authorization: `bearer ${tokenFor(config)}`,
        "apns-topic": config.bundleId,
        "apns-push-type": "alert",
        "content-type": "application/json",
      },
      apnsBody(payload)
    );
    if (status === 200) return "sent";
    if (isGone(status, reason)) return "gone";
    console.error(`[push] APNs refused a notification: ${status} ${reason ?? ""}`);
    return "failed";
  } catch (err) {
    console.error("[push] APNs send failed", err);
    return "failed";
  }
}
