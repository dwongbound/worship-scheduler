// NextAuth configuration: username + password (credentials), plus optional
// Google OAuth. Slack is NOT a login provider — it's a per-org integration
// connected after login (see lib/slack + the /api/slack/* routes).
import type { NextAuthOptions, Session } from "next-auth";
import { getServerSession } from "next-auth";
import Credentials from "next-auth/providers/credentials";
import Google from "next-auth/providers/google";
import bcrypt from "bcryptjs";
import { cookies, headers } from "next/headers";
import { claimPlaceholder, findUserByEmail } from "./accountClaim";
import { DUPLICATE_NAME_COOKIE, nameConflictRedirect } from "./nameConflict";
import { findNameConflicts } from "./nameConflictStore";
import { parseBearer, readMobileToken } from "./mobileToken";
import { linkSlackIdForUser } from "./slack";
import { recordGoogleSignIn } from "./googleSignIn";
import { prisma } from "./prisma";

// Google sign-in is optional: it's only enabled when its OAuth credentials
// are configured, so the app still runs (credentials-only) without them.
const googleEnabled =
  !!process.env.GOOGLE_CLIENT_ID && !!process.env.GOOGLE_CLIENT_SECRET;

export const authOptions: NextAuthOptions = {
  // Credentials logins require JWT sessions (no db session rows).
  session: { strategy: "jwt" },
  pages: { signIn: "/login" },
  providers: [
    Credentials({
      name: "Username / Email & Password",
      credentials: {
        username: { label: "Username / Email", type: "text" },
        password: { label: "Password", type: "password" },
      },
      async authorize(credentials) {
        if (!credentials?.username || !credentials.password) return null;
        const user = await verifyCredentials(
          credentials.username,
          credentials.password
        );
        if (!user) return null;
        // Whatever we return here lands in the `user` arg of the jwt
        // callback below on first sign-in.
        return {
          id: user.id,
          name: user.name,
          email: user.email ?? undefined,
        };
      },
    }),
    // Optional Google OAuth. Only registered when configured.
    ...(googleEnabled
      ? [
          Google({
            clientId: process.env.GOOGLE_CLIENT_ID!,
            clientSecret: process.env.GOOGLE_CLIENT_SECRET!,
          }),
        ]
      : []),
    // NOTE: "Sign in with Slack" was removed as a LOGIN provider — Slack
    // identity is workspace-scoped, which clashes with our multi-org (multi-
    // workspace) model. Slack is now a per-org INTEGRATION connected after
    // login (see the Slack connect/install flow), not a way to sign in.
  ],
  callbacks: {
    // Google OAuth sign-ins have no row in our User table yet: find-or-create
    // one by email so they map onto our own accounts. Credentials logins are
    // already validated in authorize(), so they pass through.
    async signIn({ user, account }) {
      // Only OAuth sign-ins (Google) need a find-or-create by email; credentials
      // are already validated in authorize() and pass straight through.
      if (account?.provider !== "google") return true;
      const email = user.email;
      if (!email) return false;

      // Case-insensitive so a placeholder imported as "name.kim@gmail.com" is
      // still found when Google reports "Name.Kim@gmail.com".
      const existing = await findUserByEmail(email);
      if (!existing) {
        // About to create a brand-new account. If someone already serves here
        // under this exact name, this is far more likely the same person on a
        // second address than a genuine namesake — and going through would
        // split their history across two rows. Bounce to /login with the
        // details so they can pick the account we found, or insist it isn't
        // theirs (which drops the consent cookie checked here).
        const conflicts = await findNameConflicts(user.name ?? "", email);
        if (conflicts.length > 0 && !(await hasDuplicateNameConsent(email))) {
          return nameConflictRedirect(email, conflicts);
        }
        await prisma.user.create({
          data: {
            email: email.toLowerCase(),
            name: user.name ?? email,
            username: email.toLowerCase(),
            passwordHash: "", // OAuth account — no usable password
            instruments: [],
            googleSignInAt: new Date(),
          },
        });
        return true;
      }
      // This person was imported from the availability form before they had an
      // account. Google has now proved they own the address, so the placeholder
      // becomes theirs — same row, so the org membership and availability the
      // import recorded are already on their account. Their Google name fills
      // in only if the import left the name blank.
      if (existing.isPlaceholder) {
        await claimPlaceholder(existing.id, {
          name: existing.name || user.name || undefined,
        });
      }
      // Remember they use Google: their row may also have a username and
      // password, and nothing else would tell the Team page.
      await recordGoogleSignIn(existing.id);
      return true;
    },
    async jwt({ token, user, account, trigger, session }) {
      // First sign-in: copy our custom fields onto the token. For Google the
      // `user` is the OAuth profile, so resolve our real user row by email.
      if (user) {
        const isOAuth = account?.provider === "google";
        if (isOAuth && user.email) {
          const dbUser = await findUserByEmail(user.email);
          if (dbUser) {
            token.id = dbUser.id;
            token.name = dbUser.name;
          }
        } else {
          token.id = user.id;
        }
      }
      // Profile page calls useSession().update({ name }) after edits so
      // the navbar shows the new name without re-login.
      if (trigger === "update" && session?.name) {
        token.name = session.name;
      }
      // Org memberships ride on the token as UI hints (tab visibility, org
      // dropdown) — the server re-checks the db on every admin request. Load
      // them on sign-in and on ANY useSession().update() call, which is how
      // the /join page refreshes tabs right after redeeming a key.
      if (token.id && (user || trigger === "update")) {
        const rows = await prisma.orgMembership.findMany({
          where: { userId: token.id },
          select: { orgId: true, isAdmin: true },
        });
        token.memberships = rows;
      }

      // Signing in is our one reliable chance to learn this person's Slack
      // member id without asking them for it: look their email up in every org
      // whose bot is installed (users.lookupByEmail) and cache what comes back
      // on the membership. Only on FIRST sign-in (`user` is set), only for
      // memberships that don't have an id yet, and awaited so a serverless
      // invocation can't be frozen mid-flight — orgs without Slack cost no
      // network call at all. A miss (their Slack account doesn't exist yet) is
      // simply retried on their next login.
      if (user && token.id) {
        await linkSlackIdForUser(token.id as string).catch(() => {});
      }
      return token;
    },
    async session({ session, token }) {
      if (session.user) {
        session.user.id = token.id as string;
        session.user.memberships = token.memberships ?? [];
        // Re-evaluated from the env allowlist on every session read, so adding
        // a super-admin takes effect without the user re-logging in.
        session.user.isSuperAdmin = isSuperAdmin(token.email as string | undefined);
      }
      return session;
    },
  },
};

/**
 * The account a username-or-email + password signs into, or null. ONE check
 * shared by the web's credentials provider and the iOS app's
 * `POST /api/mobile/session`, so the two doors can't come to disagree about
 * who may sign in (case-insensitive retry, placeholders refused, bcrypt).
 */
export async function verifyCredentials(
  identifier: string,
  password: string
) {
  // Exact match first, so an existing account always resolves to itself.
  // Failing that, retry ignoring case: people type "Name.Kim@Gmail.com"
  // at the login form for an account stored as "name.kim@gmail.com" —
  // and every claimed placeholder has its lowercased email as username,
  // which makes that mismatch the common case rather than a rare one.
  // Google sign-in already matches case-insensitively (see signIn).
  const id = identifier.trim();
  const user =
    (await prisma.user.findFirst({
      where: { OR: [{ username: id }, { email: id }] },
    })) ??
    (await prisma.user.findFirst({
      where: {
        OR: [
          { username: { equals: id, mode: "insensitive" } },
          { email: { equals: id, mode: "insensitive" } },
        ],
      },
    }));
  if (!user) return null;

  // A placeholder (imported roster row) has no usable password and isn't
  // a real account yet — it's claimed by signing UP with its email, not
  // signed into. bcrypt would reject its empty hash anyway; this just
  // makes the intent explicit.
  if (user.isPlaceholder) return null;

  const passwordOk = await bcrypt.compare(
    password,
    user.passwordHash
  );
  if (!passwordOk) return null;

  return user;
}

type SessionUser = Session["user"];

/**
 * Who a request's token names: the web app's cookie session first; failing
 * that, the iOS app's `Authorization: Bearer` token (lib/mobileToken.ts), which
 * is the same NextAuth JWT carried in a header, so every route serves the app
 * without knowing it exists. No database read, so this is NOT a signed-in check
 * on its own: the token stays valid after its user row is gone (a deleted
 * account, a dev reseed). Only for callers whose own query proves the account
 * is still there; everyone else wants getSessionUser or loadForSessionUser.
 */
export async function readSessionToken(): Promise<SessionUser | null> {
  const session = await getServerSession(authOptions);
  return session?.user?.id ? session.user : getBearerUser();
}

/** Is this account's row still there? A token for a deleted one is signed out. */
async function accountExists(userId: string): Promise<boolean> {
  const row = await prisma.user.findUnique({
    where: { id: userId },
    select: { id: true },
  });
  return !!row;
}

/**
 * Convenience: current session user (or null) for API routes. Re-checks the id
 * against the db so a "ghost" session is treated as logged-out: every API route
 * then 401s and the client guard boots it to /login instead of silently
 * rendering an empty app.
 */
export async function getSessionUser(): Promise<SessionUser | null> {
  const user = await readSessionToken();
  return user && (await accountExists(user.id)) ? user : null;
}

/**
 * getSessionUser for a route that only reads: runs `load` ALONGSIDE the account
 * check instead of after it, which saves the page a trip to the database. Null
 * = signed out, and whatever `load` found is thrown away. Never write in `load`.
 */
export async function loadForSessionUser<T>(
  load: (user: SessionUser) => Promise<T>
): Promise<{ user: SessionUser; data: T } | null> {
  const user = await readSessionToken();
  if (!user) return null;
  const [exists, data] = await Promise.all([accountExists(user.id), load(user)]);
  return exists ? { user, data } : null;
}

/**
 * The user an `Authorization: Bearer` token names. Outside a request scope
 * (`headers()` throws) there is no header, so no user.
 */
async function getBearerUser(): Promise<SessionUser | null> {
  let header: string | null = null;
  try {
    header = (await headers()).get("authorization");
  } catch {
    return null;
  }
  const user = await readMobileToken(
    parseBearer(header),
    process.env.NEXTAUTH_SECRET
  );
  if (!user) return null;
  return {
    id: user.id,
    name: user.name,
    email: user.email,
    memberships: user.memberships,
    isSuperAdmin: isSuperAdmin(user.email),
  };
}

// Admin checks are per-org now — see requireOrgAdmin / requireOrgAdminFor in
// lib/org.ts (the old global getAdminUser() was removed with User.isAdmin).

// Platform super-admins (create orgs, rotate keys, manage the app itself) are a
// small env allowlist — a bootstrap capability that changes ~never, so it stays
// in env rather than the db. Comma-separated emails, case-insensitive.
function superAdminEmails(): string[] {
  return (process.env.SUPERADMIN_EMAILS ?? "")
    .split(",")
    .map((e) => e.trim().toLowerCase())
    .filter(Boolean);
}

export function isSuperAdmin(email: string | null | undefined): boolean {
  return !!email && superAdminEmails().includes(email.toLowerCase());
}

/** Guard for /platform routes + APIs. Returns the user, or null if not a super-admin. */
export async function requireSuperAdmin() {
  const user = await getSessionUser();
  if (!isSuperAdmin(user?.email)) return null;
  return user;
}

/**
 * Did this person already see the duplicate-name warning for THIS address and
 * choose to continue? The cookie is dropped by
 * POST /api/auth/allow-duplicate-name and expires in minutes.
 *
 * Reading cookies here works because NextAuth's callbacks run inside the route
 * handler's request scope. If that ever stops holding we fail CLOSED — no
 * consent — which shows the warning again rather than silently creating the
 * twin account this check exists to prevent.
 */
async function hasDuplicateNameConsent(email: string): Promise<boolean> {
  try {
    const store = await cookies();
    const granted = store.get(DUPLICATE_NAME_COOKIE)?.value;
    return !!granted && granted.toLowerCase() === email.toLowerCase();
  } catch {
    return false;
  }
}
