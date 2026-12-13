import React from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import { CurveImprovementCard } from "../CurveImprovementCard.jsx";

const dots = [];
const axes = [];
jest.mock("recharts", () => ({
  ResponsiveContainer: ({ children }) => <div>{children}</div>,
  LineChart: ({ children }) => <div>{children}</div>,
  Line: () => null,
  ReferenceDot: props => { dots.push(props); return null; },
  XAxis: () => null,
  YAxis: props => { axes.push(props); return null; },
  Tooltip: () => null,
  CartesianGrid: () => null,
}));
const drawn = kind => dots.filter(d => d.className === `curve-dot-${kind}`).map(d => ({ x: d.x, y: d.y }));

const rep = (date, target, time, kg) => ({
  id: date, session_id: date, grip: "Crusher", hand: "L", date, set_num: 1, rep_num: 1,
  target_duration: target, actual_time_s: time, avg_force_kg: kg, peak_force_kg: kg + 2,
  failure_valid: true, load_provenance: "measured_force",
});
// Five reps over three durations form the baseline window; one rep falls
// inside the slider range and one after its last date.
const history = [
  rep("2026-06-01", 45, 40, 40), rep("2026-06-02", 115, 120, 18), rep("2026-06-03", 220, 230, 12),
  rep("2026-06-04", 45, 42, 41), rep("2026-06-05", 70, 75, 30),
  rep("2026-06-20", 45, 47, 43), rep("2026-08-01", 45, 50, 45),
];
const amps = [0, 0, 50];
const overlay = {
  baselineAmps: amps, baselineDate: "2026-06-01", baselineMaxHoldS: 240,
  dates: ["2026-06-01", "2026-07-01"],
  ampsByDate: new Map([["2026-06-01", amps], ["2026-07-01", [0, 0, 60]]]),
  maxHoldByDate: new Map([["2026-06-01", 240], ["2026-07-01", 240]]),
};
const props = {
  improvement: {}, gripImprovement: { Crusher: {} }, grip3xEstimates: { Crusher: [0, 0, 60] },
  gripBaselines: { Crusher: { amps, date: "2026-06-01", maxHoldS: 240 } }, selGrip: "Crusher",
  history, historyOverlay: { Crusher: overlay }, unit: "kg", maxDur: 260,
};

beforeEach(() => { dots.length = 0; axes.length = 0; });

test("the curve chart draws the baseline window's reps and the reps since, up to the Now date", () => {
  render(<CurveImprovementCard {...props} />);
  expect(drawn("baseline").map(d => d.x)).toEqual([40, 120, 230, 42, 75]);
  // The 06-20 rep is before the last slider date; the 08-01 rep is after it.
  expect(drawn("since")).toEqual([{ x: 47, y: 43 }]);
});

test("pounds convert the dots like the curves", () => {
  render(<CurveImprovementCard {...props} unit="lbs" />);
  expect(drawn("since")[0].y).toBeCloseTo(43 * 2.20462, 1);
});

test("a bodyweight overlay never converts relative force to pounds or kilograms", () => {
  const scaled = {
    ...props, normalizeOn: true, bodyWeight: 60,
    bwLog: [{ date: "2026-06-01", kg: 50 }, { date: "2026-07-01", kg: 60 }],
  };
  const view = render(<CurveImprovementCard {...scaled} unit="lbs" />);
  // 50 kg at 50 kg BW and 60 kg at 60 kg BW both give exp(-115/480) BW.
  const tile = screen.getByRole("button", { name: "Strength measured opening history" });
  expect(tile).toHaveTextContent("Estimated · fixed 115s");
  expect(tile).toHaveTextContent("Baseline 0.79 × BW");
  expect(tile).toHaveTextContent("Now 0.79 × BW");
  expect(screen.getByText("First 92.6 lbs")).toBeInTheDocument();
  expect(screen.getByText(/bodyweight at baseline start/)).toHaveTextContent("recorded force in lbs");
  expect(drawn("since")[0].y).toBeCloseTo(43 / 50);
  view.rerender(<CurveImprovementCard {...scaled} unit="kg" />);
  expect(tile).toHaveTextContent("Now 0.79 × BW");
  expect(screen.getByText("First 42.0 kg")).toBeInTheDocument();
});

test("bodyweight axis ticks fit short decimal labels at the floating-point domain edge", () => {
  render(<CurveImprovementCard {...props} normalizeOn bodyWeight={60} />);
  expect(axes[0].tickFormatter(1.0500000000000002)).toBe("1.05");
  expect(axes[0].tickFormatter(0.35000000000000003)).toBe("0.35");
  expect(axes[0].unit).toContain("× BW");
});

test("shows the time span of the baseline and distinguishes later zone references", () => {
  const branch = {
    ...overlay, baselineEndDate: "2026-06-05", baselineMaxHoldS: 120,
    dates: ["2026-06-05", "2026-06-20", "2026-07-01"],
    ampsByDate: new Map([["2026-06-05", amps], ["2026-06-20", [0, 0, 55]], ["2026-07-01", [0, 0, 60]]]),
    maxHoldByDate: new Map([["2026-06-05", 120], ["2026-06-20", 140], ["2026-07-01", 240]]),
  };
  render(<CurveImprovementCard {...props} historyOverlay={{ Crusher: branch }} />);
  expect(screen.getByText(/Jun 1.*Jun 5(, 2026)? baseline/)).toBeInTheDocument();
  expect(screen.getByText(/Through Jul 1/)).toBeInTheDocument();
  expect(screen.getByText("Cumulative change")).toBeInTheDocument();
  expect(screen.getByText(/3 of 3 eligible days/)).toBeInTheDocument();
  const endurance = screen.getByRole("button", { name: "Endurance session history" });
  expect(endurance).toHaveTextContent(/vs Jun 20.*excluded from total/);
  fireEvent.change(screen.getByRole("slider"), { target: { value: "0" } });
  expect(screen.getByText(/Through Jun 5/)).toBeInTheDocument();
  expect(screen.getByText(/1 of 3 eligible days/)).toBeInTheDocument();
  expect(endurance).not.toHaveTextContent("Jun 20");
});
