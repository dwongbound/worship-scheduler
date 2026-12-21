"use client";
// The org switcher on Calendar and My Schedule: "All" first, then a chip per
// org I belong to, each with the org's icon and name. One tap switches; the
// row scrolls sideways on a phone. Hidden when I'm in only one org, where
// there is nothing to switch. It drives the same view filter the pages
// already read (OrgProvider's viewOrgId), which opens on "All".
//
// It replaced the navbar's org dropdown on these two pages (OrgSwitcher hides
// itself here), so there is one way to switch. The selected chip wears that
// org's accent; "All" wears the site's default.
import { useOrgs } from "./OrgProvider";
import { DEFAULT_APP_ICON } from "@/lib/orgBranding";
import { accentVariables } from "@/lib/webAccent";

export const ORG_CHIP_PATHS = ["/calendar", "/set-manager"];

export default function OrgChips() {
  const { orgs, viewOrgId, setViewOrg } = useOrgs();
  if (!orgs || orgs.length < 2) return null;

  const chip = (id: string, label: string, icon: string | null, color?: string) => {
    const on = viewOrgId === id;
    // The org's own shade for its selected chip, the default for All.
    const style = on && color ? (accentVariables(color) as React.CSSProperties | null) ?? undefined : undefined;
    return (
      <button
        key={id}
        type="button"
        role="radio"
        aria-checked={on}
        onClick={() => setViewOrg(id)}
        style={style}
        className={`flex h-11 shrink-0 items-center gap-2 rounded-full border px-4 text-sm font-medium transition-colors ${
          on
            ? "border-indigo-600 bg-indigo-600 text-white"
            : "border-gray-300 bg-white text-gray-700 hover:bg-gray-50 dark:border-gray-600 dark:bg-gray-800 dark:text-gray-200 dark:hover:bg-gray-700"
        }`}
      >
        {icon && (
          // eslint-disable-next-line @next/next/no-img-element -- tiny static preview
          <img src={`/app-icons/${icon}.png`} alt="" width={22} height={22} className="h-5.5 w-5.5 rounded-[22%]" />
        )}
        {label}
      </button>
    );
  };

  return (
    <div
      role="radiogroup"
      aria-label="Organization"
      className="-mx-4 flex gap-2 overflow-x-auto px-4 pb-1 [scrollbar-width:none]"
    >
      {chip("all", "All", null)}
      {orgs.map((o) => chip(o.id, o.name, o.appIcon ?? DEFAULT_APP_ICON, o.brandColor))}
    </div>
  );
}
