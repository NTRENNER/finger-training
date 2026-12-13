import React from "react";
import { render, screen } from "@testing-library/react";
import { RepResultDetails } from "../RepResultDetails.jsx";

// 2026-10-19 Crusher Peak Test: five complete pulls and one aborted pull
// (0.4 s, 4.5 kg). History labeled all six "Interrupted" because a peak
// pull is stored with failure_valid false by design.
const protocol = { id: "peak_test", source: "warmup", version: 2, position: 1, duration_reference: "brief_maximum_not_failure" };
const pull = over => ({ failure_valid: false, peak_force_kg: 69.9, actual_time_s: 3.0, end_reason: "peak_test_complete",
  force_recording: { session_protocol: protocol, peak_valid: true, capacity_eligible: false }, ...over });

test("a complete Peak Test pull carries no interruption label", () => {
  render(<RepResultDetails rep={pull()} />);
  expect(screen.queryByText("Interrupted")).not.toBeInTheDocument();
  expect(screen.queryByText("Details")).not.toBeInTheDocument();
});

test("an aborted Peak Test pull still reads as interrupted", () => {
  render(<RepResultDetails rep={pull({ peak_force_kg: 4.5, actual_time_s: 0.4, end_reason: "interrupted",
    force_recording: { session_protocol: protocol, peak_valid: false, capacity_eligible: false } })} />);
  expect(screen.getByText("Interrupted")).toBeInTheDocument();
});

test("an invalid training hold still reads as interrupted", () => {
  render(<RepResultDetails rep={{ failure_valid: false, end_reason: "equipment_interruption", actual_time_s: 38.8 }} />);
  expect(screen.getByText("Interrupted")).toBeInTheDocument();
});

test("a brief target crossing explains the missing continuous hold and retains the activity", () => {
  const rep = { failure_valid: false, end_reason: "target_not_reached", force_recording: {
    ramp_duration_s: 0.5, sustained_acquisition_s: null, failure_policy: { version: 13, acquisition_ms: 300 },
  } };
  render(<RepResultDetails rep={rep} />);
  expect(screen.getByText("Target reached briefly · Less than 0.3 s in range at a time · Activity only")).toBeInTheDocument();
  expect(screen.queryByText("Target not reached")).not.toBeInTheDocument();
});

test("an attempt with no target crossing has a separate activity label", () => {
  render(<RepResultDetails rep={{ failure_valid: false, end_reason: "target_not_reached",
    force_recording: { sustained_acquisition_s: null, failure_policy: { version: 13, acquisition_ms: 300 } } }} />);
  expect(screen.getByText("Target not reached · Activity only")).toBeInTheDocument();
});
