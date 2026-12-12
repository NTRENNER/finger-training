// History entry and editing (audit 2026-12-11). Sessions typed in through
// History are numbered within each hand, as the runner numbers them, and are
// marked as typed-in loads. Edit and delete act on the whole session, even
// while a hand filter hides one hand's reps.
import React from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import { HistoryView } from "../HistoryView.jsx";
import { curveFitReps, trendForceKg } from "../../model/load.js";

jest.mock("../../lib/sync.js", () => ({ deleteBW: jest.fn() }));
beforeAll(() => {
  global.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} };
});
afterAll(() => { delete global.ResizeObserver; });
beforeEach(() => localStorage.clear());

const rep = (hand, n, t) => ({
  id: `s1-${hand}${n}`, date: "2026-12-05", grip: "Micro", hand, session_id: "s1",
  session_started_at: "2026-12-05T10:00:00Z", set_num: 1, rep_num: n, target_duration: 70,
  actual_time_s: t, rest_s: 20, avg_force_kg: 13, prescribed_load_kg: 13, load_provenance: "measured_force",
  failure_valid: true,
});
const twoHands = [rep("L", 1, 70), rep("R", 1, 68)];
const showFingers = () => {}; // Fingers is the default History tab
const filterLeft = () => fireEvent.click(screen.getByRole("button", { name: "Left", pressed: false }));

test("a typed-in session numbers each hand from rep 1 and is marked as typed in", () => {
  const onAddRep = jest.fn();
  render(<HistoryView history={[]} onAddRep={onAddRep} gripPresets={["Micro"]} unit="kg" />);
  showFingers();
  fireEvent.click(screen.getByRole("button", { name: "＋ Session" }));
  fireEvent.click(screen.getByRole("button", { name: "Micro" }));
  fireEvent.click(screen.getAllByRole("button", { name: "Power/Strength" })[0]); // 70 s, in the form (the filter has one too)
  for (const t of [70, 70, 45, 45, 30, 30, 25, 25]) {
    fireEvent.change(screen.getByPlaceholderText("Load (kg)"), { target: { value: "13" } });
    fireEvent.change(screen.getByPlaceholderText("Time (s)"), { target: { value: String(t) } });
    fireEvent.click(screen.getByRole("button", { name: "＋ Rep" }));
  }
  fireEvent.click(screen.getByRole("button", { name: "Save session" }));

  const saved = onAddRep.mock.calls[0][0];
  expect(saved.map(r => `${r.hand}${r.rep_num}`)).toEqual(["L1", "R1", "L2", "R2", "L3", "R3", "L4", "R4"]);
  expect(new Set(saved.map(r => r.load_provenance))).toEqual(new Set(["nominal_setting"]));
  // Both openers reach the fresh curve, and the typed load reaches trends.
  expect(curveFitReps(saved).map(r => r.hand).sort()).toEqual(["L", "R"]);
  expect(saved.map(trendForceKg)).toEqual(Array(8).fill(13));
});

test("Add rep numbers the new rep within its hand, even under a hand filter", () => {
  const onAddRep = jest.fn();
  render(<HistoryView history={twoHands} onAddRep={onAddRep} unit="kg" />);
  showFingers();
  filterLeft();
  fireEvent.click(screen.getByTitle("Edit session & reps"));
  fireEvent.click(screen.getByRole("button", { name: "+ Add rep" }));
  fireEvent.click(screen.getByRole("button", { name: "R" }));
  const [load, time] = screen.getAllByRole("spinbutton");
  fireEvent.change(load, { target: { value: "13" } });
  fireEvent.change(time, { target: { value: "40" } });
  fireEvent.click(screen.getByRole("button", { name: "Save" }));

  expect(onAddRep).toHaveBeenCalledWith(expect.objectContaining({
    hand: "R", set_num: 1, rep_num: 2, manual_load_kg: 13, load_provenance: "nominal_setting",
    force_recording: { entry_source: "manual_history" },
  }));
});

test("Edit → Done under a Left filter leaves the right hand's reps alone", () => {
  const onUpdateSession = jest.fn();
  render(<HistoryView history={twoHands} onUpdateSession={onUpdateSession} unit="kg" />);
  showFingers();
  filterLeft();
  fireEvent.click(screen.getByTitle("Edit session & reps"));
  // A two-hand session has no session-level hand picker.
  expect(screen.getAllByRole("button", { name: "Left" })).toHaveLength(1); // the filter's own button
  fireEvent.click(screen.getAllByRole("button", { name: "Done" })[0]);
  expect(onUpdateSession).not.toHaveBeenCalled();
});

test("a session-level edit writes only the fields that changed", () => {
  const onUpdateSession = jest.fn();
  render(<HistoryView history={twoHands} onUpdateSession={onUpdateSession} gripPresets={["Micro", "Crusher"]} unit="kg" />);
  showFingers();
  fireEvent.click(screen.getByTitle("Edit session & reps"));
  fireEvent.click(screen.getAllByRole("button", { name: "Crusher" }).at(-1));
  fireEvent.click(screen.getAllByRole("button", { name: "Done" })[0]);
  expect(onUpdateSession).toHaveBeenCalledWith("s1", { grip: "Crusher" });
});

test("Delete under a Left filter counts both hands' reps and says so", () => {
  const onDeleteSession = jest.fn();
  const confirm = jest.spyOn(window, "confirm").mockReturnValue(true);
  render(<HistoryView history={twoHands} onDeleteSession={onDeleteSession} unit="kg" />);
  showFingers();
  filterLeft();
  fireEvent.click(screen.getByTitle("Delete session"));
  expect(confirm.mock.calls[0][0]).toContain("2 reps · both hands · Micro · 2026-12-05");
  expect(onDeleteSession).toHaveBeenCalledWith("s1");
  confirm.mockRestore();
});
