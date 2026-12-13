// Every config field a session plan sets (SessionPlanCard's onApplyPlan).
// A plan belongs to one grip: changing grip resets these, so a grip with no
// plan of its own never starts from the last grip's target, reps or loads.
export const PLAN_DEFAULTS = Object.freeze({
  goal:       "",  // zone key (e.g., "power") set when the plan card applies its plan
  repsPerSet: 5,
  targetTime: 45,
  restTime:   20,
  // Density-ladder pinned loads ({ L?, R? } fresh-equivalent kg, or
  // null when the ladder isn't active). startSession prefers these over
  // re-prescribing so "same weight, more reps" holds between ladder rungs.
  ladderLoadByHand: null,
  // Fresh-equivalent loads from the selected recommendation or tile.
  // An absent hand stays unassigned, including during boundary probes.
  plannedLoadByHand: null,
  mixedDomainPlan: null,
  volumePlan: null,
  plannedSets: 1,
  peakTest: false,
  decision: null,
});
export const configForGrip = (config, grip) =>
  config.grip === grip ? config : { ...config, ...PLAN_DEFAULTS, grip };

// Pending plans live only in Setup. History is immutable, so its identity
// also detects an edit with the same dates, IDs and number of records.
// Check every selected field, allowing separate rating and adjustment choices.
export function isCurrentPlan(pending, config, history, day) {
  return !!pending && pending.day === day && pending.history === history
    && pending.grip === config.grip && pending.hand === config.hand
    && Object.keys(pending.plan).every(key => pending.plan[key] === config[key]);
}
