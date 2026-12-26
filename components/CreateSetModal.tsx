"use client";
// Admin-only "create a one-off set" form, opened from the calendar's inline
// "+" button on a day cell. Pre-fills the clicked date; the admin types the
// set's name over the modal heading and picks a time, duration, and
// (optionally) a custom team shape.
// The set is created empty — to staff it, open it and use "Auto schedule"
// (or assign people by hand) in the set detail modal.
// Shares its body with the Create tab's TemplateModal via SetFormFields.
import { FormEvent, useEffect, useState, useId } from "react";
import Modal from "./common/Modal";
import Button from "./common/Button";
import SetFormFields, { SetFormState, emptySetForm } from "./SetFormFields";
import { useOrgs } from "./OrgProvider";
import { formatDay, timeStringToMinutes } from "@/lib/dates";
import { fetchJsonArray } from "@/lib/api";
import type { ApiTeam } from "@/lib/types";

export default function CreateSetModal({
  date,
  onClose,
  onCreated,
}: {
  date: Date | null; // null = closed
  onClose: () => void;
  onCreated: () => void | Promise<void>;
}) {
  const { orgs, isAdminOf, viewOrgId } = useOrgs();
  const [form, setForm] = useState<SetFormState>(emptySetForm);
  // The footer's submit button sits outside the <form>, so the two need a
  // shared id to find each other.
  const formId = useId();
  const [busy, setBusy] = useState(false);
  const [teams, setTeams] = useState<ApiTeam[]>([]);

  // Reset the form each time a new day is opened. Teams are fetched only on
  // the first open (they rarely change) and the picker defaults to the first.
  // Only teams from orgs I ADMIN are offered (the server rejects the rest);
  // when I admin several orgs, team names are suffixed with the org name.
  // Deps are [date] on purpose: adding `teams` would re-run this after the
  // fetch lands and wipe whatever the admin already typed.
  useEffect(() => {
    if (!date) return;
    // The first team of the org on screen (see shownTeams below).
    const first = (ts: ApiTeam[]) =>
      (viewOrgId !== "all" && isAdminOf(viewOrgId) ? ts.find((t) => t.orgId === viewOrgId) : ts[0])?.id ?? "";
    setForm({ ...emptySetForm(), teamId: first(teams) });
    if (teams.length === 0) {
      fetchJsonArray<ApiTeam>("/api/teams").then((all) => {
        const mine = all.filter((t) => isAdminOf(t.orgId));
        const multiOrg = new Set(mine.map((t) => t.orgId)).size > 1;
        const ts = multiOrg
          ? mine.map((t) => ({
              ...t,
              name: `${t.name} (${orgs?.find((o) => o.id === t.orgId)?.name ?? "?"})`,
            }))
          : mine;
        setTeams(ts);
        setForm((f) => (f.teamId ? f : { ...f, teamId: first(ts) }));
      });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [date]);

  if (!date) return null;

  // With one org picked in the chip row (and mine to admin), only its teams:
  // the set lands in the org on screen. Under "All" every org I admin is
  // offered, each team named with its org, so picking the team picks the org.
  const shownTeams = viewOrgId !== "all" && isAdminOf(viewOrgId)
    ? teams.filter((t) => t.orgId === viewOrgId)
    : teams;

  // Combine the clicked day with the chosen time into a local Date, then
  // return it as the ISO instant the server stores directly.
  function startsAtISO(): string {
    const minutes = timeStringToMinutes(form.startTime);
    return new Date(
      date!.getFullYear(),
      date!.getMonth(),
      date!.getDate(),
      Math.floor(minutes / 60),
      minutes % 60
    ).toISOString();
  }

  // Create the set immediately, with no team.
  async function createSet() {
    setBusy(true);
    try {
      await fetch("/api/sets", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          label: form.label,
          startsAt: startsAtISO(),
          durationMinutes: form.duration,
          requiresMD: form.requiresMD,
          isPrivate: form.isPrivate,
          groupChatLeadDays: form.groupChatLeadDays,
          // null capacities → the set uses the global default team shape.
          slotCapacities: form.capacities ?? undefined,
          teamId: form.teamId,
        }),
      });
      await onCreated();
      onClose();
    } finally {
      setBusy(false);
    }
  }

  const submit = (e: FormEvent) => {
    e.preventDefault();
    createSet();
  };

  return (
    <Modal
      open
      onClose={onClose}
      // The heading IS the name field. A separate "Label" input below read as a
      // second, mysterious name for the set — here you just type over the
      // title. Left blank, the placeholder is what the set is actually called.
      title={
        <input
          value={form.label}
          onChange={(e) => setForm({ ...form, label: e.target.value })}
          placeholder="New set"
          aria-label="Set name"
          disabled={busy}
          autoComplete="off"
          className="w-64 rounded-md border border-transparent bg-transparent px-1.5 py-0.5 text-lg
            font-semibold placeholder:text-gray-400 hover:border-gray-300 focus:border-indigo-500
            focus:outline-none focus:ring-1 focus:ring-indigo-500 disabled:opacity-60
            dark:placeholder:text-gray-500 dark:hover:border-gray-600 sm:w-80"
        />
      }
      // Pinned by Modal so it never scrolls away, and given the phone's
      // full-width 44px row by globals.css. That puts the submit button
      // outside the <form>, so it names the form it submits.
      footer={
        <>
          <Button
            type="button"
            variant="secondary"
            onClick={onClose}
            disabled={busy}
          >
            Close
          </Button>
          {/* Blocked until the teams list loads — every set needs a team. */}
          <Button
            form={formId}
            type="submit"
            loading={busy}
            disabled={!form.teamId}
          >
            Create set
          </Button>
        </>
      }
    >
      <p className="mb-4 text-sm text-gray-600 dark:text-gray-400">
        {formatDay(date)}
      </p>

      <form id={formId} onSubmit={submit} className="space-y-3">
        <SetFormFields
          state={form}
          onChange={setForm}
          teams={shownTeams}
          disabled={busy}
          allowPrivate
          showLabel={false}
        />

      </form>
    </Modal>
  );
}
