// GET  /api/availability — my unavailability entries + completion status.
// POST /api/availability — add an entry (RECURRING or SPECIFIC). Both take a
//      batch form so one gesture in the form is one request: RECURRING a
//      `blocks` array of weekday/window blocks, SPECIFIC a `windows` array of
//      time windows over the same date (or date range).
import { NextRequest, NextResponse } from "next/server";
import { recurringCovers } from "@/lib/availability";
import { getSessionUser, loadForSessionUser } from "@/lib/auth";
import { targetsUser } from "@/lib/availabilityTargets";
import { prisma } from "@/lib/prisma";
import { toYmd } from "@/lib/dates";
import { isGoogleCalendarAppConfigured } from "@/lib/googleCalendar";

// Parse "YYYY-MM-DD" (from <input type=date>) as LOCAL midnight.
// `new Date("2026-08-05")` would be UTC midnight, which displays as the
// previous day in timezones west of UTC.
function parseLocalDate(value: string): Date {
  const [y, m, d] = String(value).split("-").map(Number);
  return new Date(y, m - 1, d);
}

// One weekly recurring block as it arrives from the client. `startDate` is the
// first day it applies and `endDate` the last (both "YYYY-MM-DD"); absent/null
// on either end = open-ended that way, so neither set = repeats forever.
interface RecurringInput {
  dayOfWeek: number;
  startMinute: number;
  endMinute: number;
  startDate?: string | null;
  endDate?: string | null;
}

// A "YYYY-MM-DD" bound is optional, but if present it has to parse.
function isValidBound(value: string | null | undefined): boolean {
  return (
    value == null ||
    (typeof value === "string" && !isNaN(parseLocalDate(value).getTime()))
  );
}

function isValidRecurring(block: RecurringInput): boolean {
  return (
    !!block &&
    typeof block.dayOfWeek === "number" &&
    block.dayOfWeek >= 0 &&
    block.dayOfWeek <= 6 &&
    typeof block.startMinute === "number" &&
    typeof block.endMinute === "number" &&
    block.startMinute < block.endMinute &&
    isValidBound(block.startDate) &&
    isValidBound(block.endDate) &&
    // A span that ends before it begins would never fire at all.
    !(block.startDate && block.endDate && block.startDate > block.endDate)
  );
}

// Identity of a recurring block, for duplicate detection.
function recurringKey(block: {
  dayOfWeek: number | null;
  startMinute: number | null;
  endMinute: number | null;
  startDate?: Date | string | null;
  endDate?: Date | string | null;
}): string {
  // A block that repeats over a different span is a different block.
  const day = (value: Date | string | null | undefined, fallback: string) =>
    value
      ? toYmd(value instanceof Date ? value : parseLocalDate(value))
      : fallback;
  const start = day(block.startDate, "always");
  const end = day(block.endDate, "forever");
  return `${block.dayOfWeek}-${block.startMinute}-${block.endMinute}-${start}-${end}`;
}

// The db row for one recurring block (its stop date as a local-midnight Date).
function toRecurringRow(block: RecurringInput) {
  return {
    dayOfWeek: block.dayOfWeek,
    startMinute: block.startMinute,
    endMinute: block.endMinute,
    startDate: block.startDate ? parseLocalDate(block.startDate) : null,
    endDate: block.endDate ? parseLocalDate(block.endDate) : null,
  };
}

export async function GET() {
  // All my blocks + my orgs' requests (for the TimeRange dropdown, labeled
  // with the org they came from) + which requests I've marked complete.
  // Busy blocks themselves are global to the person — they apply everywhere.
  const found = await loadForSessionUser((user) =>
    Promise.all([
      prisma.unavailability.findMany({
        where: { userId: user.id },
        orderBy: { createdAt: "asc" },
      }),
      prisma.availabilityRequest.findMany({
        where: {
          org: { memberships: { some: { userId: user.id } } },
          // Only requests aimed at a team I'm on (lib/availabilityTargets).
          ...targetsUser(user.id),
        },
        include: { org: { select: { id: true, name: true } } },
        orderBy: { createdAt: "desc" },
      }),
      prisma.availabilityResponse.findMany({
        where: { userId: user.id },
        // `note` rides along so re-opening the submit modal shows what you wrote
        // last time rather than an empty box.
        select: { requestId: true, completedAt: true, edited: true, note: true },
      }),
    ])
  );
  if (!found) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  const [entries, requests, responses] = found.data;

  // `googleImport`: whether this deployment can offer "Import from Google
  // Calendar" (the OAuth client is set) — lib/googleAvailability.ts.
  return NextResponse.json({
    entries,
    requests,
    responses,
    googleImport: isGoogleCalendarAppConfigured(),
  });
}

export async function POST(req: NextRequest) {
  const user = await getSessionUser();
  if (!user) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const body = await req.json();

  if (body.type === "RECURRING") {
    // Two shapes: one block ({dayOfWeek, startMinute, endMinute}), or a batch
    // ({ blocks: [...] }) from the multi-select form — "Mon–Fri mornings" is
    // one gesture that lands as several rows.
    const isBatch = Array.isArray(body.blocks);
    const raw = (isBatch ? body.blocks : [body]) as RecurringInput[];
    if (raw.length === 0 || !raw.every(isValidRecurring)) {
      return NextResponse.json(
        { error: "Invalid recurring entry" },
        { status: 400 }
      );
    }
    // Keep only the fields we store — the single-block shape arrives as the
    // whole request body.
    const incoming: RecurringInput[] = raw.map(
      ({ dayOfWeek, startMinute, endMinute, startDate, endDate }) => ({
        dayOfWeek,
        startMinute,
        endMinute,
        startDate: startDate ?? null,
        endDate: endDate ?? null,
      })
    );

    // Overlap handling, in one pass. Exact repeats are dropped, and so is a
    // block ALREADY SAID by a wider rule ("Tuesday mornings" under "Tuesdays,
    // all day"); a block that says everything an existing row does absorbs it.
    // And saying a block again un-does the days freed out of it: the rows it
    // covers give up their exceptions, so "block every Tuesday" always means
    // every Tuesday — the one thing a plain "already exists" could never do.
    const existing = await prisma.unavailability.findMany({
      where: { userId: user.id, type: "RECURRING" },
      select: {
        id: true,
        dayOfWeek: true,
        startMinute: true,
        endMinute: true,
        startDate: true,
        endDate: true,
        exceptDates: true, // the days freed out of this rule, if any
      },
    });
    // The same rows as plain YYYY-MM-DD bounds, which is what overlap compares.
    const asRange = (row: {
      dayOfWeek: number | null;
      startMinute: number | null;
      endMinute: number | null;
      startDate?: Date | string | null;
      endDate?: Date | string | null;
    }) => ({
      dayOfWeek: row.dayOfWeek,
      startMinute: row.startMinute,
      endMinute: row.endMinute,
      startDate: row.startDate
        ? toYmd(row.startDate instanceof Date ? row.startDate : parseLocalDate(row.startDate))
        : null,
      endDate: row.endDate
        ? toYmd(row.endDate instanceof Date ? row.endDate : parseLocalDate(row.endDate))
        : null,
    });
    const seen = new Set(existing.map(recurringKey));
    const fresh: RecurringInput[] = [];
    const absorbed = new Set<string>(); // rows a new block replaces outright
    const restored = new Set<string>(); // rows that stay, minus their holes
    const rebooked = new Set<string>(); // the dates those holes had freed
    const todayYmd = toYmd(new Date());
    for (const block of incoming) {
      const key = recurringKey(block);
      const range = asRange(block);
      // Saying it again RE-BOOKS what was cleared out of it: every row this
      // block covers gives up its exceptions — an identical row keeps its
      // place and loses the holes, a narrower one is swallowed whole. This is
      // why re-adding a block you've freed days out of isn't a no-op.
      for (const row of existing) {
        if (!recurringCovers(range, asRange(row))) continue;
        for (const date of row.exceptDates) {
          if (date >= todayYmd) rebooked.add(date); // spent ones say nothing
        }
        if (recurringKey(row) === key) restored.add(row.id);
        else absorbed.add(row.id);
      }
      if (seen.has(key)) continue; // the row above already says it
      // Already covered by a row that stays? Then it says nothing new.
      if (
        existing.some(
          (row) => !absorbed.has(row.id) && recurringCovers(asRange(row), range)
        )
      ) {
        continue;
      }
      seen.add(key);
      fresh.push(block);
    }
    // Retire the rows the new blocks swallowed, and un-hole the ones that stay.
    const settleOverlaps = async () => {
      if (absorbed.size > 0) {
        await prisma.unavailability.deleteMany({
          where: { userId: user.id, id: { in: [...absorbed] } },
        });
      }
      if (restored.size > 0) {
        await prisma.unavailability.updateMany({
          where: { userId: user.id, id: { in: [...restored] } },
          data: { exceptDates: [] },
        });
      }
    };

    if (!isBatch) {
      if (fresh.length === 0) {
        // Nothing to create — but if the block had days cleared out of it,
        // putting it back IS the edit, so that's a success, not a conflict.
        if (rebooked.size === 0) {
          return NextResponse.json(
            { error: "That block already exists" },
            { status: 409 }
          );
        }
        await settleOverlaps();
        return NextResponse.json({ created: 0, rebooked: rebooked.size });
      }
      const entry = await prisma.unavailability.create({
        data: { userId: user.id, type: "RECURRING", ...toRecurringRow(fresh[0]) },
      });
      await settleOverlaps();
      return NextResponse.json(entry, { status: 201 });
    }

    if (fresh.length > 0) {
      await prisma.unavailability.createMany({
        data: fresh.map((block) => ({
          userId: user.id,
          type: "RECURRING" as const,
          ...toRecurringRow(block),
        })),
      });
    }
    await settleOverlaps();
    return NextResponse.json(
      {
        created: fresh.length,
        skipped: incoming.length - fresh.length,
        absorbed: absorbed.size,
        // The freed days this put back — what makes re-adding worth doing.
        rebooked: [...rebooked].sort(),
      },
      { status: fresh.length > 0 ? 201 : 200 }
    );
  }

  if (body.type === "SPECIFIC") {
    // A specific block: a date (or date range via optional `endDate`) plus a
    // time window. It MAY be tied to a request (requestId) — a standalone block
    // (e.g. drag-to-block on the calendar) has no requestId, in which case we
    // skip the request-window check.
    const { requestId } = body;
    const date = parseLocalDate(body.date);
    // endDate is optional — omit it for a single-day block.
    const endDate = body.endDate ? parseLocalDate(body.endDate) : null;
    // Two shapes, like RECURRING above: one window ({startMinute, endMinute}) or
    // a batch ({ windows: [...] }). The form asks for a date and the times of
    // day to block on it, so "Friday morning AND evening" is one gesture — and
    // now one request, rather than one per window.
    const isBatch = Array.isArray(body.windows);
    const windows: { startMinute: unknown; endMinute: unknown }[] = isBatch
      ? body.windows
      : [{ startMinute: body.startMinute, endMinute: body.endMinute }];
    const validWindow = (w: { startMinute: unknown; endMinute: unknown }) =>
      !!w &&
      typeof w.startMinute === "number" &&
      typeof w.endMinute === "number" &&
      w.startMinute < w.endMinute;
    if (
      isNaN(date.getTime()) ||
      (endDate && (isNaN(endDate.getTime()) || endDate < date)) ||
      windows.length === 0 ||
      !windows.every(validWindow)
    ) {
      return NextResponse.json(
        { error: "Invalid specific block" },
        { status: 400 }
      );
    }
    // When tied to a request, the whole range must fall inside its window.
    if (requestId != null) {
      if (typeof requestId !== "string") {
        return NextResponse.json(
          { error: "Invalid specific block" },
          { status: 400 }
        );
      }
      const request = await prisma.availabilityRequest.findUnique({
        where: { id: requestId },
        select: { startDate: true, endDate: true },
      });
      if (
        !request ||
        date < request.startDate ||
        date > request.endDate ||
        (endDate && endDate > request.endDate)
      ) {
        return NextResponse.json(
          { error: "Date is outside the requested range" },
          { status: 400 }
        );
      }
    }
    const rows = (windows as { startMinute: number; endMinute: number }[]).map(
      (w) => ({
        userId: user.id,
        type: "SPECIFIC" as const,
        startDate: date,
        endDate,
        startMinute: w.startMinute,
        endMinute: w.endMinute,
        requestId: typeof requestId === "string" ? requestId : null,
      })
    );

    // The single-window form still answers with the row it created — callers
    // that post one window read it back.
    if (!isBatch) {
      const entry = await prisma.unavailability.create({ data: rows[0] });
      return NextResponse.json(entry, { status: 201 });
    }
    await prisma.unavailability.createMany({ data: rows });
    return NextResponse.json({ created: rows.length }, { status: 201 });
  }

  if (body.type === "DATE_RANGE") {
    const startDate = parseLocalDate(body.startDate);
    const endDate = parseLocalDate(body.endDate);
    if (isNaN(startDate.getTime()) || isNaN(endDate.getTime()) || startDate > endDate) {
      return NextResponse.json(
        { error: "Invalid date range" },
        { status: 400 }
      );
    }
    const entry = await prisma.unavailability.create({
      data: {
        userId: user.id,
        type: "DATE_RANGE",
        startDate,
        endDate,
        note: body.note ?? null,
      },
    });
    return NextResponse.json(entry, { status: 201 });
  }

  return NextResponse.json({ error: "Unknown type" }, { status: 400 });
}
