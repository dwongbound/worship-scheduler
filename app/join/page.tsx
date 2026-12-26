"use client";
// Org-key gate: a signed-in account with no org memberships lands here
// (AuthGate redirects) and can't reach any page until it redeems a key.
// Keys are handed out by org admins (defined in the ORG_KEYS env var).
import { forgetLook } from "@/lib/brandCache";
import { signOut, useSession } from "next-auth/react";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import Button from "@/components/common/Button";
import Card from "@/components/common/Card";
import Input from "@/components/common/Input";
import {
  clearPostLogin,
  peekPostLogin,
  safeInternalPath,
} from "@/lib/postLogin";
import { afterJoinDestination, prefillJoinKey } from "@/lib/joinLink";

export default function JoinPage() {
  const router = useRouter();
  const { update } = useSession();
  const [orgKey, setOrgKey] = useState("");
  const [error, setError] = useState("");
  const [submitting, setSubmitting] = useState(false);

  // A scanned invite QR (or shared link) carries the key: /join?key=…. Fill
  // it in, also when it came through the login door (lib/joinLink.ts).
  useEffect(() => {
    const key = prefillJoinKey(window.location.search, peekPostLogin());
    if (key) setOrgKey((current) => current || key);
  }, []);

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    setSubmitting(true);
    setError("");
    try {
      const res = await fetch("/api/orgs/join", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ key: orgKey }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(data.error ?? "Could not join the organization.");
        return;
      }
      // Refresh the JWT's membership hints so the navbar tabs appear
      // immediately, then enter the app — at whatever this account was trying
      // to reach when it got sent here, if anything (a set link followed while
      // signed out survives login and this gate; see lib/postLogin.ts).
      await update();
      const destination = safeInternalPath(afterJoinDestination(peekPostLogin()));
      clearPostLogin();
      router.replace(destination);
      router.refresh();
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="flex min-h-[70vh] items-center justify-center">
      <Card className="w-full max-w-sm">
        <h1 className="mb-1 text-center text-2xl font-bold text-indigo-700 dark:text-indigo-400">
          Join your organization
        </h1>
        <p className="mb-6 text-center text-sm text-gray-500 dark:text-gray-400">
          Enter the organization key your admin shared with you.
        </p>

        <form onSubmit={onSubmit} className="space-y-4">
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
          {error && <p className="text-sm text-red-600">{error}</p>}
          <Button type="submit" disabled={submitting} className="w-full">
            {submitting ? "Joining…" : "Join"}
          </Button>
        </form>

        <button
          type="button"
          onClick={() => { forgetLook(); signOut({ callbackUrl: "/login" }); }}
          className="mt-4 w-full text-center text-sm text-gray-500 dark:text-gray-400 hover:text-indigo-600 dark:hover:text-indigo-400"
        >
          Log out
        </button>
      </Card>
    </div>
  );
}
