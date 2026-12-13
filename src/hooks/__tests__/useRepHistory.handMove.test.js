// Regression: editing a rep's HAND in History must actually move it and
// not leave the old-hand copy behind. hand is part of the cloud identity
// (session_id,set_num,rep_num,hand), so an in-place update orphaned the
// old slot and reconcile resurrected it — the "R reps revert to L" bug.
// updateRep now models a hand change as delete-old + insert-new.
import { renderHook, act } from "@testing-library/react";
import { useRepHistory } from "../useRepHistory.js";
import { saveLS, loadLS, LS_HISTORY_KEY, LS_REP_DELETED_KEY } from "../../lib/storage.js";

const L = (id, rep_num, hand = "L") => ({
  id, session_id: "s1", date: "2026-07-04", grip: "Crusher", hand,
  set_num: 1, rep_num, target_duration: 45, actual_time_s: 141,
  avg_force_kg: null, manual_load_kg: 23.4, prescribed_load_kg: 23.4, weight_kg: 23.4,
});

beforeEach(() => { try { window.localStorage.clear(); } catch {} });

test("editing hand L→R moves the rep (no leftover L, new id, R slot)", async () => {
  const rep = L("rep-L-5", 5);
  saveLS(LS_HISTORY_KEY, [rep]);

  const { result } = renderHook(() => useRepHistory({ user: null }));
  expect(result.current.history).toHaveLength(1);

  await act(async () => { await result.current.updateRep(rep, { hand: "R" }); });

  const h = result.current.history;
  expect(h).toHaveLength(1);                      // moved, not duplicated
  expect(h.some(r => r.id === "rep-L-5")).toBe(false);  // old id gone
  expect(h[0].hand).toBe("R");                    // now right hand
  expect(h[0].id).not.toBe("rep-L-5");            // fresh id
  expect(h[0].rep_num).toBe(1);                   // first free rep_num on R
  expect(h[0].actual_time_s).toBe(141);           // data preserved
  // old id tombstoned so a reconcile can't resurrect the L copy
  expect(loadLS(LS_REP_DELETED_KEY) || []).toContain("rep-L-5");
});

test("non-hand edit (time) keeps the same rep id (cheap in-place path)", async () => {
  const rep = L("rep-L-9", 9);
  saveLS(LS_HISTORY_KEY, [rep]);
  const { result } = renderHook(() => useRepHistory({ user: null }));
  await act(async () => { await result.current.updateRep(rep, { actual_time_s: 99 }); });
  const h = result.current.history;
  expect(h).toHaveLength(1);
  expect(h[0].id).toBe("rep-L-9");   // same row, in place
  expect(h[0].actual_time_s).toBe(99);
});

// Regression: moving a rep to the other hand tombstones the slot it left.
// Moving it back used "highest rep number + 1" on the original hand, which
// is that same tombstoned slot, so the next sync dropped the rep.
test("moving a rep to the other hand and back does not reuse its tombstoned slot", async () => {
  const reps = [1, 2, 3, 4, 5].map(n => L(`rep-L-${n}`, n));
  saveLS(LS_HISTORY_KEY, reps);
  const { result } = renderHook(() => useRepHistory({ user: null }));

  await act(async () => { await result.current.updateRep(reps[4], { hand: "R" }); });
  const onRight = result.current.history.find(r => r.hand === "R");
  expect(onRight.rep_num).toBe(1);

  await act(async () => { await result.current.updateRep(onRight, { hand: "L" }); });
  const left = result.current.history.filter(r => r.hand === "L");
  expect(left).toHaveLength(5);
  expect(result.current.history.some(r => r.hand === "R")).toBe(false);
  const back = left.find(r => r.actual_time_s === 141 && !/^rep-L-[1-4]$/.test(r.id));
  expect(back.rep_num).toBe(6);   // slot 5 on L is tombstoned
});

test('session hand moves keep rep order per set, avoid occupied slots, and preserve simultaneous edits', async () => {
  const a = { ...L('a', 1), actual_time_s: 35 };
  const b = { ...L('b', 2), actual_time_s: 25 };
  const c = { ...L('c', 1), set_num: 2 };
  saveLS(LS_HISTORY_KEY, [c, b, a, L('taken', 1, 'R')]);
  const { result } = renderHook(() => useRepHistory({ user: null }));
  await act(async () => { await result.current.updateSession('s1', { hand: 'R', grip: 'Micro' }); });
  expect(result.current.history).toHaveLength(4);
  expect(result.current.history.every(r => r.hand === 'R' && r.grip === 'Micro')).toBe(true);
  expect(result.current.history.find(r => r.actual_time_s === 35).rep_num).toBe(2);
  expect(result.current.history.find(r => r.actual_time_s === 25).rep_num).toBe(3);
  expect(result.current.history.find(r => r.set_num === 2).rep_num).toBe(1);
  expect(result.current.history.some(r => r.id === 'taken')).toBe(true);
});

test('future efforts stay editable and backed up and become eligible at local midnight', () => {
  jest.useFakeTimers().setSystemTime(new Date(2026, 11, 12, 23, 59, 59));
  try {
    const today = { ...L('today', 1), date: '2026-12-12' };
    const tomorrow = { ...L('tomorrow', 2), date: '2026-12-13' };
    saveLS(LS_HISTORY_KEY, [tomorrow, today]);
    const view = renderHook(() => useRepHistory({ user: null }));
    expect(view.result.current.history).toEqual([today]);
    expect(view.result.current.editableHistory).toEqual([tomorrow, today]);
    expect(view.result.current.allHistory).toEqual([tomorrow, today]);
    expect(view.result.current.freshMapFp).not.toContain('tomorrow');
    act(() => jest.advanceTimersByTime(1001));
    expect(view.result.current.history).toEqual([tomorrow, today]);
    expect(view.result.current.freshMapFp).toContain('tomorrow');
    view.unmount();
    expect(jest.getTimerCount()).toBe(0);
  } finally {
    jest.useRealTimers();
  }
});

test("resolving session start times alone refreshes the same-day opener fit", async () => {
  const am = { ...L("am", 1), session_id: "am", load_provenance: "nominal_setting", actual_time_s: 45 };
  const pm = { ...am, id: "pm", session_id: "pm", manual_load_kg: 10, actual_time_s: 90 };
  const prior = { ...am, date: "2026-07-03", actual_time_s: 75, id: "prior", session_id: "prior" };
  saveLS(LS_HISTORY_KEY, [prior, am, pm]);
  const { result } = renderHook(() => useRepHistory({ user: null }));
  const before = result.current.threeExpPriors;
  expect(before.has("Crusher")).toBe(false);
  await act(async () => {
    await result.current.updateSession("am", { session_started_at: am.date + "T08:00:00Z" });
    await result.current.updateSession("pm", { session_started_at: am.date + "T18:00:00Z" });
  });
  expect(result.current.threeExpPriors).not.toBe(before);
  expect(result.current.threeExpPriors.has("Crusher")).toBe(true);
});

test("an earlier session with only set two left blocks a repeat from the prior as it does in Setup", () => {
  const am = { ...L("am", 1), session_id: "am", set_num: 2, session_started_at: "2026-07-04T08:00:00Z" };
  const pm = { ...am, id: "pm", session_id: "pm", set_num: 1, session_started_at: "2026-07-04T18:00:00Z" };
  const prior = { ...L("prior", 1), session_id: "prior", date: "2026-07-03", actual_time_s: 75 };
  saveLS(LS_HISTORY_KEY, [prior, am, pm]);
  const { result } = renderHook(() => useRepHistory({ user: null }));
  expect(result.current.threeExpPriors.has("Crusher")).toBe(false);
});
