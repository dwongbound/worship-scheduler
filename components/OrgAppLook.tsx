"use client";

// Org settings → Customize: which built-in home-screen icon
// this org's members' app switches to, and its accent colour. The same two
// settings an admin can change from the app's Account tab; both save through
// PATCH /api/orgs/[id] and reach every member's app via GET /api/me.
//
// Icons are a fixed catalog (lib/orgBranding.ts APP_ICONS), not an upload:
// iOS can only switch to icons built into the app. The previews here are
// copies of those same images, in public/app-icons.

import { useState } from "react";
import InfoTooltip from "@/components/common/InfoTooltip";
import { ORGS_CHANGED_EVENT } from "@/components/OrgProvider";
import {
  APP_ICONS,
  BRAND_COLOR_PRESETS,
  DEFAULT_APP_ICON,
  DEFAULT_BRAND_COLOR,
} from "@/lib/orgBranding";
import { normalizeHex } from "@/lib/colors";

export default function OrgAppLook({
  orgId,
  appIcon,
  brandColor,
  onSaved,
}: {
  orgId: string;
  appIcon: string | null | undefined;
  brandColor: string | null | undefined;
  onSaved: () => void;
}) {
  // Optimistic: the pick shows at once and rolls back if the save is refused.
  const [icon, setIcon] = useState(appIcon ?? DEFAULT_APP_ICON);
  const [color, setColor] = useState(brandColor ?? DEFAULT_BRAND_COLOR);
  const [hexDraft, setHexDraft] = useState(brandColor ?? DEFAULT_BRAND_COLOR);
  const [error, setError] = useState("");

  async function save(body: { appIcon?: string; brandColor?: string }, undo: () => void) {
    setError("");
    const res = await fetch(`/api/orgs/${orgId}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }).catch(() => null);
    if (!res?.ok) {
      undo();
      const data = await res?.json().catch(() => null);
      setError(data?.error ?? "Couldn't save that. Try again.");
      return;
    }
    onSaved();
    // The navbar's logo is this org's icon: have the org list reload.
    window.dispatchEvent(new Event(ORGS_CHANGED_EVENT));
  }

  function pickIcon(key: string) {
    const before = icon;
    setIcon(key);
    save({ appIcon: key }, () => setIcon(before));
  }

  function pickColor(raw: string) {
    const hex = normalizeHex(raw);
    if (!hex || hex === color) return;
    const before = color;
    setColor(hex);
    setHexDraft(hex);
    save({ brandColor: hex }, () => {
      setColor(before);
      setHexDraft(before);
    });
  }

  return (
    <div className="mt-6 space-y-3 border-t border-gray-200 pt-4 dark:border-gray-700">
      <div className="flex items-center gap-2">
        <p className="text-sm font-medium">Icon and colour</p>
        <InfoTooltip text="This org's icon is the logo at the top left of the website and the home-screen icon in the iPhone app (each member can pick their own icon on their phone). The accent colour is used throughout the iPhone app. iPhone shows a short notice the first time the icon changes. The icons are the ones built into the app; to add your own, ask for it to be included in an app update." />
      </div>

      <div>
        <p className="mb-2 text-xs font-medium uppercase tracking-wide text-gray-500">Icon</p>
        <div className="grid grid-cols-5 gap-3 sm:grid-cols-9" role="radiogroup" aria-label="App icon">
          {APP_ICONS.map((i) => {
            const on = i.key === icon;
            return (
              <button
                key={i.key}
                type="button"
                role="radio"
                aria-checked={on}
                aria-label={i.label}
                title={i.label}
                onClick={() => pickIcon(i.key)}
                className="flex flex-col items-center gap-1"
              >
                {/* eslint-disable-next-line @next/next/no-img-element -- 9 tiny static tiles */}
                <img
                  src={`/app-icons/${i.key}.png`}
                  alt=""
                  width={52}
                  height={52}
                  className={`h-12 w-12 rounded-[22%] ring-offset-2 ring-offset-white dark:ring-offset-gray-800 ${
                    on ? "ring-2 ring-indigo-600" : "ring-1 ring-gray-200 dark:ring-gray-700"
                  }`}
                />
                <span className="text-[11px] text-gray-500">{i.label}</span>
              </button>
            );
          })}
        </div>
      </div>

      <div>
        <p className="mb-2 text-xs font-medium uppercase tracking-wide text-gray-500">Accent colour</p>
        <div className="flex flex-wrap items-center gap-2">
          {BRAND_COLOR_PRESETS.map((c) => (
            <button
              key={c}
              type="button"
              aria-label={c}
              aria-pressed={c === color}
              onClick={() => pickColor(c)}
              className={`h-8 w-8 rounded-full ring-offset-2 ring-offset-white dark:ring-offset-gray-800 ${
                c === color ? "ring-2 ring-gray-900 dark:ring-white" : ""
              }`}
              style={{ backgroundColor: c }}
            />
          ))}
          <input
            value={hexDraft}
            onChange={(e) => setHexDraft(e.target.value)}
            onBlur={() => pickColor(hexDraft)}
            onKeyDown={(e) => {
              if (e.key === "Enter") pickColor(hexDraft);
            }}
            aria-label="Accent colour, as a hex code"
            className="w-28 rounded-md border border-gray-300 bg-white px-2 py-1 font-mono text-base dark:border-gray-600 dark:bg-gray-900 sm:text-sm"
          />
        </div>
      </div>

      {error && <p className="text-sm text-red-600">{error}</p>}
    </div>
  );
}
