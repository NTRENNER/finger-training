import React from "react";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { HistoryView } from "../HistoryView.jsx";
import { useRepHistory } from "../../hooks/useRepHistory.js";
import { __setNsUidForTests, LS_HISTORY_KEY, saveLS } from "../../lib/storage.js";
import { pendingRepSlotDeletions } from "../../lib/repSlotDeletionQueue.js";
import * as sync from "../../lib/sync.js";
import { curveFitReps } from "../../model/load.js";

jest.mock("../../lib/supabase.js", () => ({
  supabase: { from: () => ({ delete: () => ({ eq: async () => ({ error: null }) }) }) },
}));
jest.mock("../../lib/workoutSync.js", () => ({ syncWorkoutSessions: async () => {} }));
jest.mock("../../lib/sync.js", () => ({
  ...jest.requireActual("../../lib/sync.js"),
  fetchReps: jest.fn(), pushRep: jest.fn(), fetchRepSlotTombstoneKeys: jest.fn(),
  flushQueue: async () => 0, flushUpdateQueue: async () => 0,
  fetchRepTombstoneIds: async () => [], fetchSessionTombstoneIds: async () => [],
  pushRepTombstones: async () => true, pushRepSlotTombstones: jest.fn(),
}));

const user = { id: "test-owner" };
const rep = (hand, n = 1) => ({
  id: hand + n, session_id: "s1", date: "2026-12-10", grip: "Micro", hand,
  set_num: 1, rep_num: n, target_duration: 70, actual_time_s: 70,
  avg_force_kg: 16, load_provenance: "measured_force", failure_valid: true,
});
let log;
function History({ online = false, syncSignal = 0 }) {
  log = useRepHistory({ user: online ? user : null, syncSignal });
  return <HistoryView history={log.history} onAddRep={row => log.addReps([row])}
    onDeleteRep={log.deleteRep} gripPresets={["Micro"]} unit="kg" />;
}
function edit() { fireEvent.click(screen.getAllByTitle("Edit session & reps")[0]); }
function enter(hand) {
  fireEvent.click(screen.getByRole("button", { name: "+ Add rep" }));
  fireEvent.click(screen.getAllByRole("button", { name: hand }).at(-1));
  const [load, time] = screen.getAllByRole("spinbutton");
  fireEvent.change(load, { target: { value: "13" } });
  fireEvent.change(time, { target: { value: "63" } });
}
function save() { fireEvent.click(screen.getByRole("button", { name: "Save" })); }
beforeAll(() => { global.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} }; });
afterAll(() => { delete global.ResizeObserver; });
beforeEach(() => {
  localStorage.clear();
  __setNsUidForTests(user.id);
  sync.fetchRepSlotTombstoneKeys.mockResolvedValue([]);
  sync.pushRepSlotTombstones.mockResolvedValue(true);
  sync.pushRep.mockResolvedValue("ok");
});
afterEach(() => __setNsUidForTests(null));

test("deleting R1 and adding another right rep keeps the later rep through sync", async () => {
  const left = rep("L"), right = rep("R");
  saveLS(LS_HISTORY_KEY, [left, right]);
  const view = render(<History />);
  edit();
  fireEvent.click(screen.getAllByTitle("Delete this rep")[1]);
  expect(pendingRepSlotDeletions().map(sync.repSlotKey)).toEqual([sync.repSlotKey(right)]);
  enter("R");
  expect(screen.getByText(/Right · Set 1 · Rep 2 · Opener deleted/)).toBeVisible();
  save();
  const added = log.history.find(r => r.hand === "R");
  expect(added).toMatchObject({ hand: "R", rep_num: 2, set_num: 1, manual_load_kg: 13 });
  expect(curveFitReps(log.history)).toEqual([left]);
  sync.fetchReps.mockResolvedValueOnce([left]).mockResolvedValue([left, added]);
  view.rerender(<History online />);
  await waitFor(() => expect(sync.pushRep).toHaveBeenCalledWith(added));
  await waitFor(() => expect(log.historySynced).toBe(true));
  expect(log.history).toEqual([left, added]);
  expect(sync.pushRepSlotTombstones).toHaveBeenCalledWith([expect.objectContaining({ hand: "R", rep_num: 1 })]);
});

test("an acknowledged deletion still reserves the slot after reopening offline", async () => {
  const rows = [rep("L"), rep("L", 2)];
  sync.fetchReps.mockResolvedValue(rows);
  const view = render(<History online />);
  await waitFor(() => expect(log.historySynced).toBe(true));
  edit();
  fireEvent.click(screen.getAllByTitle("Delete this rep")[1]);
  await waitFor(() => expect(sync.pushRepSlotTombstones).toHaveBeenCalled());
  expect(pendingRepSlotDeletions()).toEqual([]);
  view.unmount();
  render(<History />);
  edit();
  enter("L");
  save();
  expect(log.history[0]).toMatchObject({ hand: "L", rep_num: 3 });
  expect(curveFitReps(log.history)).toEqual([rows[0]]);
});

test("remote-only deletions are skipped even when a later fetch returns no slots", async () => {
  sync.fetchReps.mockResolvedValue([rep("L")]);
  sync.fetchRepSlotTombstoneKeys.mockResolvedValue([sync.repSlotKey(rep("R")), sync.repSlotKey(rep("R", 2))]);
  const view = render(<History online />);
  await waitFor(() => expect(log.historySynced).toBe(true));
  sync.fetchRepSlotTombstoneKeys.mockResolvedValue(null);
  view.rerender(<History online syncSignal={1} />);
  await waitFor(() => expect(log.historySynced).toBe(true));
  edit();
  enter("R");
  save();
  expect(sync.pushRep).toHaveBeenCalledWith(expect.objectContaining({ hand: "R", rep_num: 3 }));
});

test("an unused right slot still records the first right opener", () => {
  saveLS(LS_HISTORY_KEY, [rep("L"), rep("L", 2)]);
  render(<History />);
  edit();
  enter("R");
  save();
  expect(log.history[0]).toMatchObject({ hand: "R", rep_num: 1 });
  expect(curveFitReps(log.history).map(r => r.hand).sort()).toEqual(["L", "R"]);
});

test("a deleted opener on another account cannot block this account's opener", async () => {
  sync.fetchReps.mockResolvedValue([rep("L")]);
  sync.fetchRepSlotTombstoneKeys.mockResolvedValue([sync.repSlotKey(rep("R"))]);
  const view = render(<History online />);
  await waitFor(() => expect(log.historySynced).toBe(true));
  view.unmount();
  __setNsUidForTests("other-owner");
  saveLS(LS_HISTORY_KEY, [rep("L")]);
  render(<History />);
  edit();
  enter("R");
  save();
  expect(log.history[0]).toMatchObject({ hand: "R", rep_num: 1 });
});

test("one session spanning two calendar cards reserves slots across both", () => {
  saveLS(LS_HISTORY_KEY, [rep("L"), { ...rep("R"), date: "2026-12-09" }]);
  render(<History />);
  edit();
  enter("R");
  save();
  expect(log.history[0]).toMatchObject({ date: "2026-12-10", hand: "R", rep_num: 2 });
});

test("deleting an older id-less R1 cannot remove the matching L1", () => {
  const left = { ...rep("L"), id: null };
  saveLS(LS_HISTORY_KEY, [left, { ...rep("R"), id: null }]);
  render(<History />);
  edit();
  fireEvent.click(screen.getAllByTitle("Delete this rep")[1]);
  expect(log.history).toEqual([left]);
});
