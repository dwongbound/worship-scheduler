// Unit tests for the review workspace's guided tour (lib/scheduleTour.ts) and
// the per-browser "already seen" flags behind both tours (lib/tourSeen.ts).
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { tourSteps } from "@/lib/scheduleTour";
import {
  APP_TOUR_KEY,
  hasSeenTour,
  markTourSeen,
  scheduleTourKey,
} from "@/lib/tourSeen";

describe("tourSteps", () => {
  const generate = tourSteps({ preview: false });
  const preview = tourSteps({ preview: true });

  it("gives every step an id, a title and something to say", () => {
    for (const steps of [generate, preview]) {
      expect(steps.length).toBeGreaterThan(0);
      for (const step of steps) {
        expect(step.id).toBeTruthy();
        expect(step.title).toBeTruthy();
        expect(step.body.length).toBeGreaterThan(0);
        expect(step.body.every((p) => p.trim().length > 0)).toBe(true);
      }
    }
  });

  it("has unique step ids, so the dots and any test can key off them", () => {
    for (const steps of [generate, preview]) {
      expect(new Set(steps.map((s) => s.id)).size).toBe(steps.length);
    }
  });

  it("covers every quirk the screen has, in both modes", () => {
    // The tour is now the ONLY explanation of this workspace, so a step going
    // missing is a feature becoming undiscoverable.
    const expected = [
      "overview",
      "views",
      "load",
      "filter",
      "hover",
      "actions",
      "lock",
      "card",
      "clipboard",
      "warnings",
      "commit",
    ];
    expect(generate.map((s) => s.id)).toEqual(expected);
    expect(preview.map((s) => s.id)).toEqual(expected);
  });

  it("names all three groupings, in both modes", () => {
    // The header toggle has three buttons; a view the tour never mentions is
    // one nobody finds.
    for (const steps of [generate, preview]) {
      const views = steps.find((s) => s.id === "views")!.body.join(" ");
      expect(views).toMatch(/By set type/);
      expect(views).toMatch(/Chronological \(week\)/);
      expect(views).toMatch(/Chronological \(linear\)/);
    }
  });

  it("explains the Team load person filter, in both modes", () => {
    for (const steps of [generate, preview]) {
      const filter = steps.find((s) => s.id === "filter")!.body.join(" ");
      expect(filter).toMatch(/Team load/);
      expect(filter).toMatch(/Clear filter/);
      // Several names at once is the half nobody would guess at, so the step
      // has to say it — and say that they add up rather than narrow down.
      expect(filter).toMatch(/more names/);
      expect(filter).toMatch(/at least one of them/);
    }
  });

  it("talks about drafts in both modes, since both can park a plan", () => {
    const text = (steps: ReturnType<typeof tourSteps>) =>
      steps.flatMap((s) => s.body).join(" ");
    expect(text(generate)).toMatch(/Save Draft/);
    expect(text(preview)).toMatch(/Save Draft/);
    // Preview drafts are the one kind that can go stale — the sets they name
    // keep living — so the tour has to say what reopening one does about that.
    expect(text(preview)).toMatch(/as it stands/);
  });

  it("names every plan-wide button above the cards, in both modes", () => {
    // These act on the WHOLE plan, which is exactly why they need explaining:
    // "Clear all people" on a season of rosters is not a button to discover by
    // pressing it.
    for (const steps of [generate, preview]) {
      const actions = steps.find((s) => s.id === "actions")!.body.join(" ");
      expect(actions).toMatch(/Auto schedule/);
      expect(actions).toMatch(/Clear all people/);
      expect(actions).toMatch(/Lock all/);
      expect(actions).toMatch(/Unlock all/);
      expect(actions).toMatch(/Scheduling rules/);
    }
  });

  it("says what the AI may and may not do, and where its reasons are", () => {
    for (const preview of [true, false]) {
      const ai = tourSteps({ preview, ai: true }).find((s) => s.id === "ai")!.body.join(" ");
      expect(ai).toMatch(/What AI considered/);
      expect(ai).toMatch(/required rule/);
      expect(ai).toMatch(/Skip/);
      // And not a word of it where no key is set.
      expect(JSON.stringify(tourSteps({ preview }))).not.toMatch(/\bAI\b/);
    }
  });

  it("warns that the person highlight waits before it fires", () => {
    // The delay is deliberate (HOVER_HIGHLIGHT_DELAY_MS), so a hover that
    // seems to do nothing for a moment is the feature working. Unsaid, it
    // reads as broken.
    for (const steps of [generate, preview]) {
      const hover = steps.find((s) => s.id === "hover")!.body.join(" ");
      expect(hover).toMatch(/two seconds/);
    }
  });

  it("covers all four warning colours, in both modes", () => {
    for (const steps of [generate, preview]) {
      const warnings = steps.find((s) => s.id === "warnings")!.body.join(" ");
      expect(warnings).toMatch(/red/);
      expect(warnings).toMatch(/amber/);
      expect(warnings).toMatch(/indigo/);
      // The yellow rule-BREAK box is the one you can save straight through,
      // which is the part worth saying out loud.
      expect(warnings).toMatch(/yellow/);
      expect(warnings).toMatch(/Nothing here is refused/);
    }
  });

  it("tells Preview Mode where its drafts live and who can open one", () => {
    const text = preview.flatMap((s) => s.body).join(" ");
    expect(text).toMatch(/Drafts button/);
    // The shareable link and the one screen it will not open on.
    expect(text).toMatch(/address bar/);
    expect(text).toMatch(/phone/);
    expect(text).toMatch(/tablet/);
  });

  it("names the commit button each mode actually shows", () => {
    const last = (steps: ReturnType<typeof tourSteps>) =>
      steps[steps.length - 1].body.join(" ");
    expect(last(generate)).toMatch(/Apply schedule/);
    expect(last(preview)).toMatch(/Save Changes/);
    expect(last(preview)).not.toMatch(/Apply schedule/);
  });
});

describe("tour seen flags", () => {
  // A tiny in-memory localStorage; vitest runs in node, where there is none.
  let store: Record<string, string>;
  beforeEach(() => {
    store = {};
    vi.stubGlobal("localStorage", {
      getItem: (k: string) => (k in store ? store[k] : null),
      setItem: (k: string, v: string) => {
        store[k] = v;
      },
    });
  });
  afterEach(() => vi.unstubAllGlobals());

  it("is false until marked, and true after", () => {
    expect(hasSeenTour(APP_TOUR_KEY)).toBe(false);
    markTourSeen(APP_TOUR_KEY);
    expect(hasSeenTour(APP_TOUR_KEY)).toBe(true);
  });

  it("keys the two review tours separately", () => {
    // The Create tab's proposal and the calendar's Preview Mode are different
    // screens; being shown one must not silence the other.
    expect(scheduleTourKey("generate")).not.toBe(scheduleTourKey("preview"));
    markTourSeen(scheduleTourKey("generate"));
    expect(hasSeenTour(scheduleTourKey("generate"))).toBe(true);
    expect(hasSeenTour(scheduleTourKey("preview"))).toBe(false);
  });

  it("keeps the app tour separate from the review ones", () => {
    markTourSeen(scheduleTourKey("generate"));
    expect(hasSeenTour(APP_TOUR_KEY)).toBe(false);
  });

  it("reports 'seen' when storage throws, rather than nagging every visit", () => {
    // Private-browsing modes throw on access. A browser that can never record
    // the flag would otherwise reopen the tour on every single page load.
    vi.stubGlobal("localStorage", {
      getItem: () => {
        throw new Error("denied");
      },
      setItem: () => {
        throw new Error("denied");
      },
    });
    expect(hasSeenTour(APP_TOUR_KEY)).toBe(true);
    // And marking it must not throw out into the caller's render.
    expect(() => markTourSeen(APP_TOUR_KEY)).not.toThrow();
  });
});
