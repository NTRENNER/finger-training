import React from "react";
import { render } from "@testing-library/react";
import { SessionPlanCard } from "../SessionPlanCard.jsx";
import { buildThreeExpPriors } from "../../../model/threeExp.js";
import { prescription } from "../../../model/prescription.js";
import { nov10, dec7Abandoned, dec7, dec10 } from "../../../testHelpers/typedInLoadSessions.js";

const GOAL_CONFIG = {
  max_strength:       { label: "Max Strength",       emoji: "M", color: "#c83838", refTime: 5 },
  power:              { label: "Power",              emoji: "P", color: "#e05560", refTime: 30 },
  power_strength:     { label: "Power/Strength",     emoji: "PS", color: "#e68a48", refTime: 70 },
  strength:           { label: "Strength",           emoji: "S", color: "#e07a30", refTime: 115 },
  strength_endurance: { label: "Strength/Endurance", emoji: "SE", color: "#7aa0d8", refTime: 160 },
  endurance:          { label: "Endurance",          emoji: "E", color: "#3b82f6", refTime: 220 },
};

// Sessions at other durations, so the grip is past cold start.
const older = [[30, 30, 18], [115, 115, 11], [160, 160, 9], [220, 220, 7.5]].flatMap(([T, t, kg], i) => ["L", "R"].map(hand => ({
  id: `older-${T}-${hand}`, session_id: `older-${T}`, date: ["2026-11-12", "2026-11-14", "2026-11-17", "2026-11-19"][i], grip: "Micro", hand,
  set_num: 1, rep_num: 1, target_duration: T, actual_time_s: t, manual_load_kg: kg, avg_force_kg: null,
  load_provenance: "nominal_setting", failure_valid: true, end_reason: "muscular_failure", rest_s: 20,
})));
const history = [...older, ...nov10, ...dec7Abandoned, ...dec7, ...dec10]; // last session 2026-12-10

afterEach(() => jest.useRealTimers());
const planCardOn = date => {
  jest.useFakeTimers().setSystemTime(date);
  const onApplyPlan = jest.fn();
  render(
    <SessionPlanCard history={history} grip="Micro" hand="Both" freshMap={null}
      threeExpPriors={buildThreeExpPriors(history)} activities={[]} GOAL_CONFIG={GOAL_CONFIG}
      unit="kg" onApplyPlan={onApplyPlan} cooked={0} onCookedChange={jest.fn()} />
  );
  return onApplyPlan.mock.calls.at(-1)[0];
};

test("the first session after 60 days off starts 5% under the curve at 4 reps", () => {
  const plan = planCardOn(new Date(2027, 1, 8, 7, 30));
  expect(document.body).toHaveTextContent("Back after a break");
  expect(document.body).toHaveTextContent("first session in 60 days → 4 reps, 5% under your curve");
  expect(plan.repsPerSet).toBe(4);
  expect(plan.decision.constraints.ladder_decision).toBe("return");
  for (const hand of ["L", "R"]) {
    const curve = prescription(history, hand, "Micro", plan.targetTime, { threeExpPriors: buildThreeExpPriors(history) }).value;
    expect(plan.ladderLoadByHand[hand]).toBeCloseTo(curve * 0.95, 1);
  }
});

test("a week later the ladder continues as before", () => {
  planCardOn(new Date(2026, 11, 17, 7, 30));
  expect(document.body).not.toHaveTextContent("Back after a break");
});
