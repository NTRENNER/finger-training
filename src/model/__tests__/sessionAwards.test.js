import { sessionAwards, sessionAwardMetrics, AWARD_THRESHOLDS } from "../sessionAwards.js";

const rep = (over = {}) => ({
  id: `${over.hand ?? "L"}-${over.rep_num ?? 1}`, date: "2026-11-10", session_id: "s", grip: "Crusher", hand: "L",
  set_num: 1, rep_num: 1, target_duration: 220, prescribed_load_kg: 12.9, avg_force_kg: 13.7, peak_force_kg: 14.7,
  actual_time_s: 288.6, failure_valid: true, end_reason: "target_force_failure", load_provenance: "measured_force",
  force_recording: { capacity_eligible: true, signal_quality: "complete", decision: { overridden: false } },
  ...over,
});
const types = awards => awards.map(a => `${a.type}:${a.hand}`);
const run = (reps, before = []) => sessionAwards({ before, reps, grip: reps[0].grip,
  targetTime: reps[0].target_duration, hands: [...new Set(reps.map(r => r.hand))], restSeconds: 20 });

// Replays the 2026-11-10 Crusher session: lighter than the old best in the
// zone, so no level-up, but well past the recommended weight and time.
test("a hold past the recommended weight and time earns the recommendation award without a level-up", () => {
  const before = [
    rep({ id: "old1", date: "2026-05-11", session_id: "may", avg_force_kg: 16.3, actual_time_s: 221.8, load_provenance: null, force_recording: null }),
    rep({ id: "old2", date: "2026-07-24", session_id: "jul", avg_force_kg: 16.4, actual_time_s: 241.2, load_provenance: null, force_recording: null }),
  ];
  const awards = run([rep(), rep({ hand: "R", prescribed_load_kg: 13.4, avg_force_kg: 14.1, actual_time_s: 302.6 })], before);
  expect(types(awards)).toEqual(["recommendation:L", "recommendation:R"]);
  expect(awards[0].timeRatio).toBeCloseTo(288.6 / 220);
});

test("the recommendation award needs the plan followed, the weight met and the time clearly beaten", () => {
  expect(run([rep({ actual_time_s: 240 })])).toEqual([]);
  expect(run([rep({ avg_force_kg: 12.0 })])).toEqual([]);
  expect(run([rep({ manual_load_kg: 14 })])).toEqual([]);
  expect(run([rep({ force_recording: { capacity_eligible: true, decision: { overridden: true } } })])).toEqual([]);
  expect(run([rep({ session_adjustment: { load_choice: "lighter" } })])).toEqual([]);
  expect(run([rep({ failure_valid: false })])).toEqual([]);
});

test("only the opening hold of set one can earn the recommendation award", () => {
  const opener = rep({ actual_time_s: 200 });
  expect(run([opener, rep({ rep_num: 2 })])).toEqual([]);
  expect(run([opener, rep({ set_num: 2 })])).toEqual([]);
});

const frozenCurve = days => ({ current: { status: "ready", source_days: days } });

test("the curve award reads the prediction frozen before the session", () => {
  const withCheck = (actual, current, extra = {}) => rep({ actual_time_s: 100, force_recording: { capacity_eligible: true,
    prediction_check: { kind: "capacity", models: frozenCurve(12), comparison: { status: "recorded", actual, current }, ...extra } } });
  expect(types(run([withCheck(13.7, 11)]))).toEqual(["curve:L"]);
  expect(run([withCheck(13.7, 11 * 1.2)])).toEqual([]);
  expect(run([withCheck(13.7, 13.7 / (AWARD_THRESHOLDS.curveRatio - 0.01))])).toEqual([]);
  expect(run([rep({ actual_time_s: 100, force_recording: { capacity_eligible: true,
    prediction_check: { kind: "capacity", comparison: { status: "unavailable" } } } })])).toEqual([]);
});

test("the curve award waits until the curve rests on 10 earlier days on that grip and hand", () => {
  const opener = (days, hand = "L") => rep({ id: hand, hand, actual_time_s: 100, force_recording: { capacity_eligible: true,
    prediction_check: { kind: "capacity", models: days == null ? {} : frozenCurve(days),
      comparison: { status: "recorded", actual: 13.7, current: 10 } } } });
  expect(AWARD_THRESHOLDS.curveMinDays).toBe(10);
  expect(run([opener(9)])).toEqual([]);
  expect(types(run([opener(10)]))).toEqual(["curve:L"]);
  expect(run([opener(null)])).toEqual([]);
  // Each hand is judged on its own curve.
  expect(types(run([opener(25), opener(6, "R")]))).toEqual(["curve:L"]);
  const [m] = sessionAwardMetrics({ reps: [opener(9)], grip: "Crusher", targetTime: 220, hands: ["L"] });
  expect(m.curveRatio).toBeCloseTo(1.37);
  expect(m.curveDays).toBe(9);
});

test("the recovery award needs a first hold that reached its target and a measured rest", () => {
  const set = (t1, t2, rest = { rest_before_s: 20 }) => [
    rep({ target_duration: 20, prescribed_load_kg: 20, avg_force_kg: 20, actual_time_s: t1 }),
    rep({ rep_num: 2, target_duration: 20, prescribed_load_kg: 20, avg_force_kg: 20, actual_time_s: t2, rep_timing: rest }),
  ];
  const strong = sessionAwardMetrics({ reps: set(21, 21), grip: "Crusher", targetTime: 20, hands: ["L"] })[0];
  expect(strong.recoveryGap).toBeGreaterThan(AWARD_THRESHOLDS.recoveryGap);
  expect(types(run(set(21, 21)))).toEqual(["recovery:L"]);
  expect(run(set(21, 8))).toEqual([]);
  expect(run(set(15, 15))).toEqual([]);
  expect(run(set(21, 21, null))).toEqual([]);
});

test("a level-up is reported as the heaviest award, ahead of the others", () => {
  const before = [
    rep({ id: "a", date: "2026-10-01", session_id: "a", avg_force_kg: 10, actual_time_s: 200 }),
    rep({ id: "b", date: "2026-10-08", session_id: "b", avg_force_kg: 10.2, actual_time_s: 200 }),
  ];
  const awards = run([rep()], before);
  // 13.7 kg for 288.6 s also beats Oct 8's 10.2 kg for 200 s.
  expect(types(awards)).toEqual(["heaviest:L", "recommendation:L", "last_time:L"]);
  expect(awards[0].level).toBeGreaterThan(1);
});

// Replays Micro 2026-11-04 → 2026-11-16 (160 s, 6.4 kg prescribed): the same
// times with about 9% more force. No other award fired that day.
const micro = (over = {}) => rep({ grip: "Micro", target_duration: 160, prescribed_load_kg: 6.4, ...over });
// Nov 2's 120 s session (8.2 kg for 146.7 s) set the strength/endurance level,
// so neither day levels up; it is another zone's session, not "last time".
const nov4 = [micro({ id: "n2L", date: "2026-11-02", session_id: "nov2", target_duration: 120, avg_force_kg: 8.2, actual_time_s: 146.7 }),
  micro({ id: "n4L", date: "2026-11-04", session_id: "nov4", avg_force_kg: 6.4, actual_time_s: 161.7 }),
  micro({ id: "n4R", date: "2026-11-04", session_id: "nov4", hand: "R", avg_force_kg: 6.4, actual_time_s: 190.2 })];
const nov16 = [micro({ date: "2026-11-16", session_id: "nov16", avg_force_kg: 7.0, actual_time_s: 165.2 }),
  micro({ date: "2026-11-16", session_id: "nov16", hand: "R", avg_force_kg: 7.0, actual_time_s: 191.3 })];

test("more force for at least as long as the previous day's opener beats last time", () => {
  const awards = run(nov16, nov4);
  expect(types(awards)).toEqual(["last_time:L", "last_time:R"]);
  expect(awards[0]).toMatchObject({ previousDate: "2026-11-04" });
  expect(awards[0].forceRatio).toBeCloseTo(7.0 / 6.4);
});

test("beat last time also counts clearly longer holds at the same force, and nothing less", () => {
  const today = over => run([micro({ date: "2026-11-16", session_id: "nov16", avg_force_kg: 6.4, actual_time_s: 190, ...over })], nov4);
  expect(types(today())).toEqual(["last_time:L"]);                          // 18% longer, same force
  expect(today({ actual_time_s: 180 })).toEqual([]);                        // 11% longer only
  expect(today({ avg_force_kg: 7.0, actual_time_s: 160 })).toEqual([]);     // more force, but shorter
  expect(today({ avg_force_kg: 6.0 })).toEqual([]);                         // longer at a lighter weight
});

test("beat last time compares only a measured opener from an earlier day, in set one", () => {
  const sameDay = nov4.map(r => ({ ...r, date: "2026-11-16" }));
  expect(run(nov16, sameDay)).toEqual([]);
  expect(run(nov16, nov4.map(r => ({ ...r, load_provenance: "manual", manual_load_kg: 6.4 })))).toEqual([]);
  expect(run(nov16.map(r => ({ ...r, set_num: 2 })), nov4)).toEqual([]);
  expect(run(nov16, nov4.map(r => ({ ...r, end_reason: "interrupted" })))).toEqual([]);
});

// Typed-in loads are real loads (2026-12-10): an athlete without a Tindeq
// earns opening-hold awards at the load entered, or the planned load when
// nothing was typed.
describe("typed-in loads", () => {
  const typed = (over = {}) => rep({ grip: "Micro", target_duration: 70, prescribed_load_kg: 12.9, avg_force_kg: null,
    peak_force_kg: null, manual_load_kg: 12.701, load_provenance: "nominal_setting", end_reason: "muscular_failure",
    force_recording: { decision: { overridden: false } }, ...over });
  const before = [typed({ id: "prev", date: "2026-11-10", session_id: "prev", actual_time_s: 70.7 })];

  test("a typed-in opener past the plan and last time earns both awards", () => {
    const awards = run([typed({ date: "2026-12-07", session_id: "now", actual_time_s: 89.4 })], before);
    expect(types(awards)).toEqual(expect.arrayContaining(["recommendation:L", "last_time:L"]));
    expect(awards.find(a => a.type === "recommendation").loadRatio).toBeCloseTo(12.701 / 12.9);
  });

  test("a planned-load opener counts at the planned load", () => {
    const awards = run([typed({ date: "2026-12-07", session_id: "now", actual_time_s: 89.4,
      manual_load_kg: null, load_provenance: "prescription_only" })], before);
    expect(awards.find(a => a.type === "last_time")).toMatchObject({ forceRatio: 12.9 / 12.701 });
  });

  test("the curve award reads the stored pre-session curve when no comparison was recorded", () => {
    const model = { status: "ready", amps: [0, 2.834, 14.639], taus: [10, 30, 480], scale: 0.8, source_days: 40 };
    const check = { kind: "capacity", models: { current: model },
      comparison: { status: "unavailable", reason: "unmeasured_or_interrupted" } };
    const opener = typed({ date: "2026-12-07", session_id: "now", actual_time_s: 89.4,
      force_recording: { decision: { overridden: false }, prediction_check: check } });
    const [m] = sessionAwardMetrics({ before, reps: [opener], grip: "Micro", targetTime: 70, hands: ["L"] });
    const expected = 0.8 * (2.834 * Math.exp(-89.4 / 30) + 14.639 * Math.exp(-89.4 / 480));
    expect(m.curveRatio).toBeCloseTo(12.701 / expected);
    expect(types(run([opener], before))).toContain("curve:L");
  });
});

test("a switch to elapsed timing cannot earn a last-time award from ramp time alone", () => {
  const current = micro({ date: "2026-12-01", session_id: "now", target_duration: 70, actual_time_s: 81,
    load_provenance: "nominal_setting", manual_load_kg: 12, prescribed_load_kg: 15, avg_force_kg: null });
  const previous = micro({ date: "2026-11-28", session_id: "old", target_duration: 70,
    avg_force_kg: 12, actual_time_s: 70, force_recording: { basis: "target_acquired", acquisition_s: 10 } });
  const metrics = earlier => sessionAwardMetrics({
    before: [earlier], reps: [current], grip: "Micro", targetTime: 70, hands: ["L"],
  })[0];
  expect(metrics(previous).lastTime.timeRatio).toBeCloseTo(81 / 80);
  expect(types(run([current], [previous]))).not.toContain("last_time:L");
  expect(metrics({ ...previous, force_recording: { basis: "target_acquired" } }).lastTime).toBeNull();
});
