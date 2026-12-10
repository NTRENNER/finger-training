import React from "react";
import { render } from "@testing-library/react";
import { SessionPlanCard } from "../SessionPlanCard.jsx";
import { buildThreeExpPriors } from "../../../model/threeExp.js";
import { nov10, dec7Abandoned, dec7 } from "../../../testHelpers/typedInLoadSessions.js";

const GOAL_CONFIG = {
  max_strength:       { label: "Max Strength",       emoji: "M", color: "#c83838", refTime: 5 },
  power:              { label: "Power",              emoji: "P", color: "#e05560", refTime: 30 },
  power_strength:     { label: "Power/Strength",     emoji: "PS", color: "#e68a48", refTime: 70 },
  strength:           { label: "Strength",           emoji: "S", color: "#e07a30", refTime: 115 },
  strength_endurance: { label: "Strength/Endurance", emoji: "SE", color: "#7aa0d8", refTime: 160 },
  endurance:          { label: "Endurance",          emoji: "E", color: "#3b82f6", refTime: 220 },
};

beforeEach(() => jest.useFakeTimers().setSystemTime(new Date(2026, 11, 14, 7, 30)));
afterEach(() => jest.useRealTimers());

// Single-rep sessions at other durations after Dec 7, so the grip is past
// cold start and the 70 s zone is the one due.
const older = [[30, 30, 18], [115, 115, 11], [160, 160, 9], [220, 220, 7.5]].flatMap(([T, t, kg], i) => ["L", "R"].map(hand => ({
  id: `older-${T}-${hand}`, session_id: `older-${T}`, date: ["2026-12-08", "2026-12-09", "2026-12-11", "2026-12-12"][i], grip: "Micro", hand,
  set_num: 1, rep_num: 1, target_duration: T, actual_time_s: t, manual_load_kg: kg, avg_force_kg: null,
  load_provenance: "nominal_setting", failure_valid: true, end_reason: "muscular_failure", rest_s: 20,
})));

// The replayed case: an abandoned first session took the left hand's fresh
// slot that day, so its later full set could not count. Say so rather than
// "missing L" when every left rep was done.
test("a hand with an earlier session that day is named as such, not as missing", () => {
  const history = [...older, ...nov10, ...dec7Abandoned, ...dec7];
  render(
    <SessionPlanCard history={history} grip="Micro" hand="Both" freshMap={null}
      threeExpPriors={buildThreeExpPriors(history)} activities={[]} GOAL_CONFIG={GOAL_CONFIG}
      unit="kg" onApplyPlan={jest.fn()} cooked={0} onCookedChange={jest.fn()} />
  );
  expect(document.body).toHaveTextContent("last workout incomplete (L had an earlier session that day)");
  expect(document.body).not.toHaveTextContent("missing L");
});
