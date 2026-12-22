// The number on the iPhone app's home-screen icon: what its tab badges add up
// to. Pure, so the app (TapWorshipKit AppBadge.total) and every push
// (lib/push pushToUser → aps.badge) count the same way.
//
//   open covers / swap requests waiting on me  (My Schedule's badge)
// + availability requests I still owe          (Availability's badge)
// + approvals waiting in orgs I administer     (Admin's badge)
//
// The app's Admin badge shows the org its Admin tab is pointed at; a push
// can't know which that is, so it counts every org the person administers.
// For someone who administers one org (nearly everyone) the two are the same.
export interface BadgeParts {
  swapCount: number;
  availabilityOwed: number;
  approvalCount: number;
}

export function appBadgeCount(parts: BadgeParts): number {
  const n = (v: number) => (Number.isFinite(v) && v > 0 ? Math.floor(v) : 0);
  return n(parts.swapCount) + n(parts.availabilityOwed) + n(parts.approvalCount);
}
