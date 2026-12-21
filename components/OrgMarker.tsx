"use client";
// Under "All" on Calendar and My Schedule, a tiny copy of the set's org icon
// so sets of different orgs tell apart (lib/orgBranding.ts orgMarkerFor).
// Renders nothing when one org is picked or I'm in only one.
import { useOrgs } from "./OrgProvider";
import { orgMarkerFor } from "@/lib/orgBranding";

export default function OrgMarker({ orgId, size = 14 }: { orgId?: string | null; size?: number }) {
  const { orgs, viewOrgId } = useOrgs();
  const marker = orgMarkerFor(orgs, viewOrgId, orgId);
  if (!marker) return null;
  return (
    // eslint-disable-next-line @next/next/no-img-element -- tiny static icon
    <img
      src={`/app-icons/${marker.icon}.png`}
      alt={marker.name}
      title={marker.name}
      width={size}
      height={size}
      className="shrink-0 rounded-[22%]"
      style={{ width: size, height: size }}
    />
  );
}
