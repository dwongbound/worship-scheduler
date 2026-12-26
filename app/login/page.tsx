"use client";
// Auth screen: sign in (credentials), sign up (name/email/password), and
// optional Google SSO. Google only appears when it's configured on the
// server (checked via getProviders).
//
// One extra gate on the way in: if the name being registered already belongs
// to an account, we interrupt with a popup naming it (see lib/nameConflict).
// Both providers land in the same dialog — signup gets its conflicts from a
// 409, Google from the ?nameConflict params its signIn callback redirects to.
import { getProviders, signIn } from "next-auth/react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { FormEvent, Suspense, useCallback, useEffect, useState } from "react";
import Button from "@/components/common/Button";
import Card from "@/components/common/Card";
import Input from "@/components/common/Input";
import Modal from "@/components/common/Modal";
import Logo from "@/components/Logo";
import Wordmark from "@/components/Wordmark";
import Reveal from "@/components/Reveal";
import RevealRoot from "@/components/RevealRoot";
import SigningInCover from "@/components/SigningInCover";
import { LEGAL_LINKS } from "@/lib/legal";
import { REVEAL_STAGGER_CLASS } from "@/lib/reveal";
import {
  type NameConflict,
  parseNameConflicts,
} from "@/lib/nameConflict";
import {
  peekPostLogin,
  rememberPostLogin,
  safeInternalPath,
} from "@/lib/postLogin";
import { replaceUrl } from "@/lib/urlParam";

// useSearchParams() (used inside LoginForm to read ?callbackUrl) must sit
// under a Suspense boundary, so the page export just wraps the form in one.
export default function LoginPage() {
  return (
    <>
      {/* Outside the Suspense boundary on purpose: useSearchParams below makes
          the form client-rendered, and the arming script has to be in the
          document before the first paint or the card paints visible and is
          then hidden. The same component the public home page uses, so the two
          pages can't drift apart on the motion. */}
      <RevealRoot />
      <Suspense>
        <LoginForm />
      </Suspense>
    </>
  );
}

// Passwords report their own failures in place, so an ?error= is only ever
// Google's.
const GOOGLE_FAILED = "Google sign-in didn't go through. Try again.";
const NO_ANSWER = "Couldn't reach the server. Try again.";

function LoginForm() {
  const router = useRouter();
  // Where to go after a successful login. proxy.ts appends ?callbackUrl when it
  // bounces you here from a protected page — following a link to a set while
  // signed out lands here with `/calendar?set=…` on the query string, and that
  // is where you end up once you're in.
  //
  // The param is also stashed for this tab (lib/postLogin.ts), because it can't
  // survive every route through this page: Google's duplicate-name check
  // bounces back with its own params and no callbackUrl. `stashed` is read once
  // on mount so the first render doesn't touch sessionStorage.
  const searchParams = useSearchParams();
  const rawCallback = searchParams.get("callbackUrl");
  const [stashed, setStashed] = useState<string | null>(null);
  useEffect(() => {
    if (rawCallback) {
      rememberPostLogin(rawCallback);
      return;
    }
    setStashed(peekPostLogin());
  }, [rawCallback]);
  // Sanitized: a callbackUrl is attacker-controllable, so only in-app paths are
  // ever followed (see safeInternalPath).
  const callbackUrl = safeInternalPath(rawCallback ?? stashed);
  // Send them on. The stash is deliberately NOT cleared here: an account with
  // no org yet is bounced to /join before it can reach anything, and that gate
  // is what consumes it (otherwise it just expires).
  const goAfterLogin = () => {
    setLeaving(true);
    router.push(callbackUrl);
    router.refresh();
  };
  const [mode, setMode] = useState<"signin" | "signup">("signin");
  const [googleAvailable, setGoogleAvailable] = useState(false);
  const [error, setError] = useState("");
  const [submitting, setSubmitting] = useState(false);
  // On the way out (to Google, or into the app). The loading screen covers the
  // form from the press (`submitting`) until the next page replaces it, for
  // every way in (Dylan 2026-12-26: "a full screen loader, not just a subtle
  // in button loader"). The form stays mounted under it, so a wrong password
  // comes back to what was typed.
  const [leaving, setLeaving] = useState(false);
  const comeBack = useCallback(() => {
    setLeaving(false);
    setSubmitting(false);
  }, []);
  const goToGoogle = () => {
    setError("");
    setLeaving(true);
    signIn("google", { callbackUrl }).catch(() => {
      comeBack();
      setError(GOOGLE_FAILED);
    });
  };

  // Sign-in fields
  const [usernameOrEmail, setUsernameOrEmail] = useState("");
  const [password, setPassword] = useState("");

  // Sign-up fields
  const [firstName, setFirstName] = useState("");
  const [lastName, setLastName] = useState("");
  const [email, setEmail] = useState("");
  const [signupPassword, setSignupPassword] = useState("");
  const [signupPassword2, setSignupPassword2] = useState("");
  // Revealed only when the server says this email already has a PLACEHOLDER
  // account waiting (one an admin imported from the availability form). Claiming
  // it needs the org key, since the placeholder is already inside the org and
  // would otherwise skip the /join gate. Ordinary signups never see this field.
  const [needsOrgKey, setNeedsOrgKey] = useState(false);
  const [orgKey, setOrgKey] = useState("");

  // The duplicate-name warning: which existing accounts we found, and which
  // provider was interrupted (that decides what "Continue anyway" has to do —
  // resubmit the signup, or re-run Google after recording consent server-side).
  // `googleEmail` is the address Google was signing in with, present only on
  // that path.
  const [conflicts, setConflicts] = useState<NameConflict[] | null>(null);
  const [googleEmail, setGoogleEmail] = useState("");

  useEffect(() => {
    getProviders().then((providers) => {
      setGoogleAvailable(!!providers?.google);
    });
  }, []);

  // Google's signIn callback bounced us back here with the accounts it found.
  // Show the same dialog the signup 409 shows, then strip the params so a
  // refresh (or a later visit) doesn't resurrect a stale warning.
  useEffect(() => {
    const email = searchParams.get("nameConflict");
    const found = parseNameConflicts(searchParams.get("conflicts"));
    if (!email || found.length === 0) return;
    setGoogleEmail(email);
    setConflicts(found);
    // Strip the conflict params, but keep any destination: this bounce is
    // mid-journey, and "Continue anyway" re-runs Google with it.
    //
    // Through `replaceUrl`, not `router.replace`: this lands on /login from
    // /login, and in a PRODUCTION build the router discards a navigation to
    // the pathname already on screen, so the params survived and a refresh
    // resurrected the very warning this is here to clear (lib/urlParam.ts).
    replaceUrl(
      rawCallback
        ? `/login?callbackUrl=${encodeURIComponent(rawCallback)}`
        : "/login"
    );
  }, [searchParams, rawCallback]);

  // NextAuth sends a sign-in that fell over (or was refused at Google) back
  // here with ?error=…. Say so, or it reads as the button doing nothing.
  useEffect(() => {
    if (!searchParams.get("error")) return;
    setError(GOOGLE_FAILED);
    replaceUrl(
      rawCallback
        ? `/login?callbackUrl=${encodeURIComponent(rawCallback)}`
        : "/login"
    );
  }, [searchParams, rawCallback]);

  function switchMode(next: "signin" | "signup") {
    setMode(next);
    setError("");
    setNeedsOrgKey(false);
    setOrgKey("");
    setConflicts(null);
  }

  // "That's me" — take them to the account we found instead of making a second
  // one. A real account is SIGNED IN to; an unclaimed roster row has no password
  // yet, so that one goes to signup with the address prefilled (which claims it).
  function useExistingAccount(conflict: NameConflict) {
    if (conflict.isPlaceholder) {
      switchMode("signup");
      setEmail(conflict.email);
    } else {
      switchMode("signin");
      setUsernameOrEmail(conflict.email);
    }
  }

  // "Not me, keep going." Credentials just resubmits with the override; Google
  // has no request body to carry one, so record consent in a cookie first and
  // re-run the provider (see /api/auth/allow-duplicate-name).
  async function continueAnyway() {
    const viaGoogle = !!googleEmail;
    setConflicts(null);
    if (!viaGoogle) {
      submitSignup(true);
      return;
    }
    setSubmitting(true);
    const res = await fetch("/api/auth/allow-duplicate-name", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: googleEmail }),
    }).catch(() => null);
    if (!res?.ok) {
      setSubmitting(false);
      setError("Couldn't continue with Google — sign up with a password instead.");
      return;
    }
    goToGoogle();
  }

  async function onSignIn(e: FormEvent) {
    e.preventDefault();
    setError("");
    setSubmitting(true);
    // redirect:false → we handle success/failure ourselves.
    const result = await signIn("credentials", {
      redirect: false,
      username: usernameOrEmail,
      password,
    }).catch(() => null);
    setSubmitting(false);
    // No connection: say so, rather than leave the loading screen up for good.
    if (!result) {
      setError(NO_ANSWER);
      return;
    }
    if (result.error) {
      setError("Invalid username or password.");
    } else {
      goAfterLogin();
    }
  }

  function onSignUp(e: FormEvent) {
    e.preventDefault();
    if (signupPassword !== signupPassword2) {
      setError("Passwords don't match.");
      return;
    }
    submitSignup(false);
  }

  // The signup POST itself, split out because the duplicate-name dialog's
  // "This is someone else" re-runs it with the override set.
  async function submitSignup(allowDuplicateName: boolean) {
    setError("");
    setSubmitting(true);
    const res = await fetch("/api/signup", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        firstName,
        lastName,
        email,
        password: signupPassword,
        // Only meaningful when claiming a placeholder; ignored otherwise.
        orgKey: orgKey.trim() || undefined,
        // Only sent on the second pass, after they've seen the warning.
        allowDuplicateName: allowDuplicateName || undefined,
      }),
    }).catch(() => null);
    if (!res) {
      setError(NO_ANSWER);
      setSubmitting(false);
      return;
    }
    if (!res.ok) {
      const data = await res.json().catch(() => ({}));
      // "There's already an account for you — prove you're in the org." Reveal
      // the key field and let them submit again with it filled in.
      if (data.needsOrgKey) setNeedsOrgKey(true);
      // Someone already serves under this name. Open the dialog instead of
      // showing the bare error — the useful part is WHICH account we found.
      if (Array.isArray(data.nameConflicts) && data.nameConflicts.length > 0) {
        setGoogleEmail("");
        setConflicts(data.nameConflicts);
        setSubmitting(false);
        return;
      }
      setError(data.error ?? "Could not create account.");
      setSubmitting(false);
      return;
    }
    // Auto sign-in with the brand-new credentials (email is the username).
    const result = await signIn("credentials", {
      redirect: false,
      username: email,
      password: signupPassword,
    }).catch(() => null);
    setSubmitting(false);
    if (!result || result.error) {
      setError("Account created — please sign in.");
      switchMode("signin");
    } else {
      goAfterLogin();
    }
  }

  return (
    <div className="relative flex min-h-[70vh] items-center justify-center">
      {(submitting || leaving) && <SigningInCover onBack={comeBack} />}
      {/* The same soft wash the home page opens on, so arriving here from
          "Sign in" doesn't drop you onto flat grey. Decorative and inert: it
          takes no space and is hidden from the accessibility tree. */}
      <div
        aria-hidden
        className="pointer-events-none absolute top-1/2 left-1/2 h-[22rem] w-[40rem] max-w-[140vw] -translate-x-1/2 -translate-y-[65%] rounded-full bg-indigo-200/45 blur-3xl dark:bg-indigo-500/10"
      />
      {/* The card rises in as one piece and its rows follow — one observer
          for the lot, the stagger being pure CSS. The stagger class goes on
          the CARD, not this wrapper: it drives the wrapper's DIRECT children,
          and the wrapper has exactly one.

          With the motion off (no script, or "reduce motion") none of this
          hides anything: the markup is visible as it stands and `Reveal`
          contributes only a class. See lib/reveal.ts. */}
      <Reveal className="relative w-full max-w-sm">
        <Card className={REVEAL_STAGGER_CLASS}>
          {/* The mark above the name: this is the page Google's OAuth review
              lands on from the consent screen, and the two have to match. */}
          <div className="mb-3 flex justify-center">
            <Logo className="h-12 w-12" />
          </div>
          <h1 className="mb-2 flex justify-center">
            <Wordmark className="text-2xl" />
          </h1>
          <p className="mb-6 text-center text-sm text-gray-500 dark:text-gray-400">
            {mode === "signin" ? "Sign in to your account" : "Create your account"}
          </p>

          {googleAvailable && (
            <>
              <div className="space-y-2">
                <Button
                  type="button"
                  variant="secondary"
                  className="w-full"
                  onClick={goToGoogle}
                >
                  Continue with Google
                </Button>
              </div>
              <div className="my-4 flex items-center gap-3 text-xs text-gray-500 dark:text-gray-400">
                <span className="h-px flex-1 bg-gray-200 dark:bg-gray-700" />
                or
                <span className="h-px flex-1 bg-gray-200 dark:bg-gray-700" />
              </div>
            </>
          )}

          {mode === "signin" ? (
            <form onSubmit={onSignIn} className="space-y-4">
              <Input
                label="Username / Email"
                autoCapitalize="none"
                autoCorrect="off"
                spellCheck={false}
                value={usernameOrEmail}
                onChange={(e) => setUsernameOrEmail(e.target.value)}
                autoComplete="username"
                required
              />
              <Input
                label="Password"
                type="password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                autoComplete="current-password"
                enterKeyHint="go"
                required
              />
              {error && <p className="text-sm text-red-600">{error}</p>}
              <Button type="submit" disabled={submitting} className="w-full">
                Sign in
              </Button>
            </form>
          ) : (
            <form onSubmit={onSignUp} className="space-y-4">
              <div className="grid grid-cols-2 gap-3">
                <Input
                  label="First name"
                  value={firstName}
                  onChange={(e) => setFirstName(e.target.value)}
                  autoComplete="given-name"
                  required
                />
                <Input
                  label="Last name"
                  value={lastName}
                  onChange={(e) => setLastName(e.target.value)}
                  autoComplete="family-name"
                  required
                />
              </div>
              <Input
                label="Email"
                type="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                autoComplete="email"
                required
              />
              <Input
                label="Password"
                type="password"
                value={signupPassword}
                onChange={(e) => setSignupPassword(e.target.value)}
                autoComplete="new-password"
                required
              />
              <Input
                label="Confirm password"
                type="password"
                value={signupPassword2}
                onChange={(e) => setSignupPassword2(e.target.value)}
                autoComplete="new-password"
                required
              />
              {needsOrgKey && (
                <Input
                  label="Organization key"
                  autoCapitalize="none"
                  autoCorrect="off"
                  spellCheck={false}
                  value={orgKey}
                  onChange={(e) => setOrgKey(e.target.value)}
                  autoComplete="off"
                  autoFocus
                  required
                />
              )}
              {error && <p className="text-sm text-red-600">{error}</p>}
              <Button type="submit" disabled={submitting} className="w-full">
                {needsOrgKey ? "Claim my account" : "Sign up"}
              </Button>
            </form>
          )}

          <div className="mt-6 text-center text-sm text-gray-500 dark:text-gray-400">
            {mode === "signin" ? (
              <>
                Don&rsquo;t have an account?{" "}
                <button
                  type="button"
                  onClick={() => switchMode("signup")}
                  className="font-medium text-indigo-700 hover:underline dark:text-indigo-400"
                >
                  Sign up
                </button>
              </>
            ) : (
              <>
                Already have an account?{" "}
                <button
                  type="button"
                  onClick={() => switchMode("signin")}
                  className="font-medium text-indigo-700 hover:underline dark:text-indigo-400"
                >
                  Sign in
                </button>
              </>
            )}
          </div>

          <LegalFooter />
          <VersionFooter />
        </Card>
      </Reveal>

      {/* Duplicate-name warning. Not a block — two people really can share a
          name — but the account we found is named in full so the far more
          likely case (same person, second address) is one click to fix. */}
      {conflicts && conflicts.length > 0 && (
        <Modal
          open
          onClose={() => setConflicts(null)}
          title={
            conflicts.length > 1
              ? "Accounts with this name already exist"
              : "An account with this name already exists"
          }
          footer={
            <>
              <Button
                size="sm"
                variant="secondary"
                onClick={() => setConflicts(null)}
              >
                Close
              </Button>
              <Button size="sm" onClick={continueAnyway} disabled={submitting}>
                {submitting ? "Continuing…" : "This is someone else — continue"}
              </Button>
            </>
          }
        >
          <p className="text-sm text-gray-600 dark:text-gray-400">
            {googleEmail ? (
              <>
                You&rsquo;re signing in as{" "}
                <span className="font-medium">{googleEmail}</span>, but we
                already have{conflicts.length > 1 ? "" : " an account"} under
                that name:
              </>
            ) : (
              <>
                We already have{conflicts.length > 1 ? "" : " an account"} under
                that name:
              </>
            )}
          </p>

          <ul className="mt-3 space-y-2">
            {conflicts.map((c) => (
              <li
                key={c.email}
                className="rounded-lg border border-gray-200 p-3 dark:border-gray-700"
              >
                <p className="text-sm font-medium">{c.name}</p>
                <p className="break-all text-sm text-gray-500 dark:text-gray-400">
                  {c.email}
                </p>
                <button
                  type="button"
                  onClick={() => useExistingAccount(c)}
                  className="mt-2 text-sm font-medium text-indigo-700 hover:underline dark:text-indigo-400"
                >
                  {c.isPlaceholder
                    ? "That's me — sign up with that email"
                    : "That's me — sign in with that email"}
                </button>
              </li>
            ))}
          </ul>

          <p className="mt-3 text-sm text-gray-600 dark:text-gray-400">
            If that&rsquo;s you, use that email — otherwise your sets, roles and
            availability end up split across two accounts. If it&rsquo;s a
            different person who happens to share your name, continue: your org
            will simply have two people with the same name.
          </p>
        </Modal>
      )}
    </div>
  );
}

// Build stamp: app version + a link to the exact commit on GitHub. Both values
// are inlined at build time by next.config.js. The commit link is hidden when
// the sha is unknown (e.g. git unavailable in the build sandbox).
function LegalFooter() {
  return (
    <p className="mt-4 text-center text-xs text-gray-500 dark:text-gray-400">
      {LEGAL_LINKS.map((l, i) => (
        <span key={l.href}>
          {i > 0 && " · "}
          <Link href={l.href} className="hover:underline">
            {l.label}
          </Link>
        </span>
      ))}
    </p>
  );
}

function VersionFooter() {
  const version = process.env.NEXT_PUBLIC_APP_VERSION;
  const sha = process.env.NEXT_PUBLIC_COMMIT_SHA;
  const repo = "https://github.com/dwongbound/worship-scheduler";

  return (
    <p className="mt-4 text-center text-xs text-gray-500 dark:text-gray-400">
      v{version}
      {sha && (
        <>
          {" · "}
          <a
            href={`${repo}/commit/${sha}`}
            target="_blank"
            rel="noopener noreferrer"
            className="font-mono hover:underline"
          >
            {sha.slice(0, 7)}
          </a>
        </>
      )}
    </p>
  );
}
