"use client";

// Org settings → Customize: how the app looks and reads for this org's
// members. Four settings, each saved the moment it changes (PATCH
// /api/orgs/[id]) with a short "Saved" beside its heading:
//   • Icon — the navbar logo on the website and the iPhone home-screen icon.
//     A fixed catalog (lib/orgBranding.ts APP_ICONS), not an upload: iOS can
//     only switch to icons built into the app. The previews here are copies
//     of those same images, in public/app-icons.
//   • Color — the accent across the website (lib/webAccent.ts) and the app.
//   • App name and Loading message — what the loading screens say.
// Every default is stored as nothing, so picking the first icon and the first
// color and leaving the two fields blank is exactly how an org that never
// customised anything looks.

import { useEffect, useRef, useState } from "react";
import Input from "@/components/common/Input";
import { ORGS_CHANGED_EVENT } from "@/components/OrgProvider";
import {
  APP_ICONS,
  APP_NAME_MAX,
  BRAND_COLOR_PRESETS,
  DEFAULT_APP_ICON,
  DEFAULT_APP_NAME,
  DEFAULT_BRAND_COLOR,
  DEFAULT_LOADING_MESSAGE,
  LOADING_MESSAGE_MAX,
} from "@/lib/orgBranding";
import { normalizeHex } from "@/lib/colors";

type Field = "appIcon" | "brandColor" | "appName" | "loadingMessage";

const SAVED_FOR_MS = 2000;

export default function OrgAppLook({
  orgId,
  appIcon,
  brandColor,
  appName,
  loadingMessage,
  onSaved,
}: {
  orgId: string;
  appIcon: string | null | undefined;
  brandColor: string | null | undefined;
  appName: string | null | undefined;
  loadingMessage: string | null | undefined;
  onSaved: () => void;
}) {
  // Optimistic: a pick shows at once and rolls back if the save is refused.
  const [icon, setIcon] = useState(appIcon ?? DEFAULT_APP_ICON);
  const [color, setColor] = useState(brandColor ?? DEFAULT_BRAND_COLOR);
  const [hexDraft, setHexDraft] = useState(brandColor ?? DEFAULT_BRAND_COLOR);
  // The text fields show blank for the default, with the default as placeholder.
  const blankIfDefault = (v: string | null | undefined, def: string) => (!v || v === def ? "" : v);
  const [name, setName] = useState(blankIfDefault(appName, DEFAULT_APP_NAME));
  const [message, setMessage] = useState(blankIfDefault(loadingMessage, DEFAULT_LOADING_MESSAGE));
  const savedName = useRef(name);
  const savedMessage = useRef(message);

  const [saved, setSaved] = useState<Field | null>(null);
  const [error, setError] = useState<{ field: Field; text: string } | null>(null);
  const savedTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => {
    if (savedTimer.current) clearTimeout(savedTimer.current);
  }, []);

  async function save(field: Field, value: string, undo: () => void) {
    setError(null);
    const res = await fetch(`/api/orgs/${orgId}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ [field]: value }),
    }).catch(() => null);
    if (!res?.ok) {
      undo();
      const data = await res?.json().catch(() => null);
      setError({ field, text: data?.error ?? "Couldn't save that. Try again." });
      return;
    }
    setSaved(field);
    if (savedTimer.current) clearTimeout(savedTimer.current);
    savedTimer.current = setTimeout(() => setSaved(null), SAVED_FOR_MS);
    onSaved();
    // The navbar's logo, the site's accent and the remembered splash all come
    // from the org list: have it reload.
    window.dispatchEvent(new Event(ORGS_CHANGED_EVENT));
  }

  function pickIcon(key: string) {
    if (key === icon) return;
    const before = icon;
    setIcon(key);
    save("appIcon", key, () => setIcon(before));
  }

  function pickColor(raw: string) {
    const hex = normalizeHex(raw);
    if (!hex) {
      setHexDraft(color);
      setError({ field: "brandColor", text: "That isn't a color. Use a hex code like #3e8a9e." });
      return;
    }
    if (hex === color) return setHexDraft(hex);
    const before = color;
    setColor(hex);
    setHexDraft(hex);
    save("brandColor", hex, () => {
      setColor(before);
      setHexDraft(before);
    });
  }

  function saveText(field: "appName" | "loadingMessage") {
    const ref = field === "appName" ? savedName : savedMessage;
    const value = (field === "appName" ? name : message).trim();
    const setValue = field === "appName" ? setName : setMessage;
    setValue(value);
    if (value === ref.current) return;
    const before = ref.current;
    ref.current = value;
    save(field, value, () => {
      ref.current = before;
      setValue(before);
    });
  }

  return (
    <div className="space-y-8">
      <Section
        title="Icon"
        hint="The logo at the top left of the website, and the home-screen icon in the iPhone app. Each member can still pick their own icon on their phone."
        saved={saved === "appIcon"}
        error={error?.field === "appIcon" ? error.text : null}
      >
        <div
          role="radiogroup"
          aria-label="Icon"
          className="grid max-w-xl grid-cols-3 gap-2 sm:grid-cols-5"
        >
          {APP_ICONS.map((i) => {
            const on = i.key === icon;
            return (
              <button
                key={i.key}
                type="button"
                role="radio"
                aria-checked={on}
                onClick={() => pickIcon(i.key)}
                className={`flex flex-col items-center gap-2 rounded-xl border-2 p-3 transition-colors ${
                  on
                    ? "border-indigo-600 bg-indigo-50 dark:border-indigo-400 dark:bg-indigo-950/40"
                    : "border-transparent hover:bg-gray-100 dark:hover:bg-gray-700/50"
                }`}
              >
                {/* eslint-disable-next-line @next/next/no-img-element -- five tiny static tiles */}
                <img
                  src={`/app-icons/${i.key}.png`}
                  alt=""
                  width={56}
                  height={56}
                  className="h-14 w-14 rounded-[22%] shadow-sm"
                />
                <span className="text-center text-xs font-medium text-gray-700 dark:text-gray-200">
                  {i.label}
                  {i.key === DEFAULT_APP_ICON && (
                    <span className="block font-normal text-gray-500 dark:text-gray-400">Default</span>
                  )}
                </span>
              </button>
            );
          })}
        </div>
      </Section>

      <Section
        title="Color"
        hint="The accent across the website (tabs, buttons, today on the calendar) and the iPhone app. The first one is the default: today's look."
        saved={saved === "brandColor"}
        error={error?.field === "brandColor" ? error.text : null}
      >
        <div className="flex flex-wrap items-center gap-1" role="radiogroup" aria-label="Color">
          {BRAND_COLOR_PRESETS.map((c, i) => {
            const on = c === color;
            return (
              <button
                key={c}
                type="button"
                role="radio"
                aria-checked={on}
                aria-label={i === 0 ? `${c} (default)` : c}
                title={i === 0 ? "Default" : c}
                onClick={() => pickColor(c)}
                className="flex h-11 w-11 items-center justify-center rounded-full"
              >
                <span
                  className={`h-8 w-8 rounded-full ring-offset-2 ring-offset-white dark:ring-offset-gray-800 ${
                    on ? "ring-2 ring-gray-900 dark:ring-white" : ""
                  }`}
                  style={{ backgroundColor: c }}
                />
              </button>
            );
          })}
        </div>
        <div className="mt-3 flex max-w-xs items-end gap-3">
          <span
            aria-hidden="true"
            className="mb-1 h-9 w-9 shrink-0 rounded-md border border-gray-200 dark:border-gray-600"
            style={{ backgroundColor: color }}
          />
          <div className="flex-1">
            <Input
              label="Custom hex"
              value={hexDraft}
              onChange={(e) => setHexDraft(e.target.value)}
              onBlur={() => pickColor(hexDraft)}
              onKeyDown={(e) => {
                if (e.key === "Enter") pickColor(hexDraft);
              }}
              className="font-mono"
              spellCheck={false}
            />
          </div>
        </div>
      </Section>

      <Section
        title="Loading screen"
        hint="What the loading screen says while the app opens, on the website and the iPhone. Leave a field blank for the default. Members' devices remember it, so it shows even before they sign in again."
        saved={saved === "appName" || saved === "loadingMessage"}
        error={
          error?.field === "appName" || error?.field === "loadingMessage" ? error.text : null
        }
      >
        <div className="grid max-w-xl gap-4">
          <Input
            label="App name"
            value={name}
            maxLength={APP_NAME_MAX}
            placeholder={DEFAULT_APP_NAME}
            onChange={(e) => setName(e.target.value)}
            onBlur={() => saveText("appName")}
            onKeyDown={(e) => {
              if (e.key === "Enter") saveText("appName");
            }}
          />
          <Input
            label="Loading message"
            value={message}
            maxLength={LOADING_MESSAGE_MAX}
            placeholder={DEFAULT_LOADING_MESSAGE}
            onChange={(e) => setMessage(e.target.value)}
            onBlur={() => saveText("loadingMessage")}
            onKeyDown={(e) => {
              if (e.key === "Enter") saveText("loadingMessage");
            }}
          />
        </div>
      </Section>
    </div>
  );
}

/** One setting: heading (with "Saved" when it just saved), a line, the control. */
function Section({
  title,
  hint,
  saved,
  error,
  children,
}: {
  title: string;
  hint: string;
  saved: boolean;
  error: string | null;
  children: React.ReactNode;
}) {
  return (
    <section className="space-y-3">
      <div>
        <div className="flex items-center gap-2">
          <h3 className="text-sm font-medium">{title}</h3>
          <span
            role="status"
            className={`text-xs font-medium text-green-600 transition-opacity dark:text-green-400 ${
              saved ? "opacity-100" : "opacity-0"
            }`}
          >
            {saved ? "✓ Saved" : ""}
          </span>
        </div>
        <p className="mt-1 max-w-xl text-sm text-gray-500">{hint}</p>
      </div>
      {children}
      {error && <p className="text-sm text-red-600">{error}</p>}
    </section>
  );
}
