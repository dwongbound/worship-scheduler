// Laying agreed changes over the schedule being reviewed. The one place that
// calls applyPlanActions, whose rules decide what still fits: a seat that has
// moved on since the suggestion is left alone.
import { applyPlanActions, type PlanAction } from "../assistant";
import type { StagedSet } from "../types";
import type { PlanChange } from "./protocol";

/** The plan with these on it, and which of them took. */
export function stagePlan(
  sets: StagedSet[],
  changes: PlanChange[],
  keyOf: (set: StagedSet) => string
): { sets: StagedSet[]; applied: boolean[] } {
  let after = sets;
  const applied = changes.map((change) => {
    const action = { ...change, do: change.do.slice("plan.".length) } as PlanAction;
    const result = applyPlanActions(after, [action], keyOf);
    if (result.skipped > 0) return false;
    after = result.sets;
    return true;
  });
  return { sets: after, applied };
}
