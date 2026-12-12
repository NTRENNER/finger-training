import React from "react";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { HistoryView } from "../HistoryView.jsx";
import { useRepHistory } from "../../hooks/useRepHistory.js";
import { LS_HISTORY_KEY, loadLS, saveLS } from "../../lib/storage.js";
import { pendingRepSlotDeletions } from "../../lib/repSlotDeletionQueue.js";
import { repSlotKey } from "../../lib/sync.js";

jest.mock("../../lib/supabase.js", () => ({ supabase: null }));
beforeAll(() => {
  global.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} };
});
afterAll(() => { delete global.ResizeObserver; });
beforeEach(() => localStorage.clear());

const rep = (hand, n = 1) => ({
  id: hand + n, session_id: "s1", date: "2026-12-10", grip: "Micro", hand,
  set_num: 1, rep_num: n, target_duration: 70, actual_time_s: 70, rest_s: 20,
  avg_force_kg: 13.487, load_provenance: "measured_force", failure_valid: true,
});

function History() {
  const { history, updateSession, updateRep } = useRepHistory({ user: null });
  return <HistoryView history={history} onUpdateRep={updateRep} onUpdateSession={updateSession}
    gripPresets={["Micro", "Crusher"]} unit="kg" />;
}

const saved = () => loadLS(LS_HISTORY_KEY);
const click = name => fireEvent.click(screen.getByRole("button", { name }));
function edit(rows, filter) {
  saveLS(LS_HISTORY_KEY, rows);
  render(<History />);
  if (filter) click(filter);
  fireEvent.click(screen.getByTitle("Edit session & reps"));
}

test.each([["L", "R"], ["R", "L"]])("Done respects the saved %s to %s correction", async (from, to) => {
  edit([rep(from)]);
  fireEvent.click(screen.getByText(from));
  click(to);
  click("Save");
  await waitFor(() => expect(saved()[0]?.hand).toBe(to));
  click("Done");
  expect(saved().map(r => r.hand)).toEqual([to]);
  expect(pendingRepSlotDeletions().map(repSlotKey)).not.toContain(repSlotKey(saved()[0]));
});

test("a hand correction preserves exact measured values, even with a separate grip edit", async () => {
  const original = { ...rep("L"), actual_time_s: 69.875, rest_s: 20.5 };
  edit([original]);
  click("Crusher");
  fireEvent.click(screen.getByText("L"));
  click("R");
  click("Save");
  await waitFor(() => expect(saved()[0]?.hand).toBe("R"));
  click("Done");
  expect(saved()[0]).toEqual({ ...original, id: expect.any(String), hand: "R", grip: "Crusher" });
});

test("explicit manual weight, time and rest edits still apply alongside a hand correction", async () => {
  const original = { ...rep("L"), avg_force_kg: null, manual_load_kg: 12.5,
    prescribed_load_kg: 12, load_provenance: "nominal_setting" };
  edit([original]);
  fireEvent.click(screen.getByText("L"));
  click("R");
  const [load, time, rest] = screen.getAllByRole("spinbutton");
  fireEvent.change(load, { target: { value: "15" } });
  fireEvent.change(time, { target: { value: "25" } });
  fireEvent.change(rest, { target: { value: "35" } });
  click("Save");
  await waitFor(() => expect(saved()[0]?.hand).toBe("R"));
  click("Done");
  expect(saved()[0]).toMatchObject({ hand: "R", avg_force_kg: null, manual_load_kg: 15,
    prescribed_load_kg: 12, actual_time_s: 25, failed: true, rest_s: 35 });
});

test("editing a filtered mixed session keeps the hidden hand and the moved rep in distinct slots", async () => {
  const hidden = rep("R");
  edit([rep("L"), rep("L", 2), hidden], "Left");
  fireEvent.click(screen.getAllByText("L")[0]);
  click("R");
  click("Save");
  await waitFor(() => expect(saved().filter(r => r.hand === "R")).toHaveLength(2));
  click("Done");
  expect(saved()).toContainEqual(hidden);
  expect(saved().map(repSlotKey).sort()).toEqual(["s1|1|1|R", "s1|1|2|L", "s1|1|2|R"]);
});

test("the explicit session hand picker still changes a one-hand session", () => {
  edit([rep("L"), rep("L", 2)]);
  fireEvent.click(screen.getAllByRole("button", { name: "Right" }).at(-1));
  click("Done");
  expect(saved().map(r => r.hand)).toEqual(["R", "R"]);
});
