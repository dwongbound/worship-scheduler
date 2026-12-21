// When AuthGate sends a signed-in person to /join ("enter an org key").
//
// Only when /api/me ANSWERED and said they belong to no org. A failed /api/me
// (a 500 mid-deploy, a dev server reloading, a network blip) has no
// memberships in it either, and treating that as "no orgs" bounced an admin to
// the join-key page right after saving Org settings → Customize (Dylan,
// 2026-12-20): the save's refetch of /api/me hit a moment the server couldn't
// answer, and the gate read the empty reply as "you're in no org".

export function shouldSendToJoin(
  httpStatus: number,
  me: { memberships?: readonly unknown[] } | null,
  pathname: string
): boolean {
  if (pathname === "/join") return false;
  if (httpStatus !== 200 || !me || !Array.isArray(me.memberships)) return false;
  return me.memberships.length === 0;
}
